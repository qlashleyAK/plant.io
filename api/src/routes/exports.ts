import { Router, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import { getDb } from '../database';
import { uploadToS3, getPresignedUrl, getS3Object, hasPublicS3Endpoint } from '../s3';
import { asyncHandler } from '../utils/asyncHandler';
import { normalizeSqliteTimestamp } from '../utils/time';
import { escapeCsvCell } from '../utils/validation';

const router = Router();

const VALID_EXPORT_TYPES = new Set(['telemetry_csv', 'full_dataset', 'media_manifest']);
const MAX_EXPORT_ROWS = 500_000;
const CHUNK_BATCH_LINES = 500;
const YIELD_EVERY_ROWS = 2_000;

interface ExportJobRow {
  id: string;
  type: string;
  grow_id: string | null;
  status: string;
  params: string | null;
  s3_key: string | null;
  row_count: number | null;
  error: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

interface TelemetryCsvRow {
  id?: number;
  sensor_id: string;
  sensor_name: string;
  unit: string | null;
  value: number | null;
  value_text: string | null;
  event_time: string | null;
  ingest_time: string | null;
  grow_id: string | null;
  observation_id: string | null;
  device_id: string | null;
  quality_flags: string | null;
  schema_version: number | null;
  sequence?: number | null;
}

interface TimepointExportRow {
  id: string;
  timepoint_id: string;
  field_name: string;
  field_type: string;
  value_text: string | null;
  value_number: number | null;
  unit: string | null;
  grow_id: string | null;
  scheduled_at: string;
}

interface MediaManifestRow {
  id: string;
  grow_id: string | null;
  timepoint_id: string | null;
  observation_id: string | null;
  camera_id: string | null;
  source: string;
  s3_key: string;
  s3_bucket: string;
  original_name: string;
  mime_type: string;
  width: number | null;
  height: number | null;
  captured_at: string;
  checksum_sha256: string | null;
  capture_settings: string | null;
  trigger_type: string | null;
  trigger_id: string | null;
  schema_version: number | null;
}

function formatNumericCell(val: number | null | undefined): string {
  return typeof val === 'number' && Number.isFinite(val) ? String(val) : '';
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

router.get('/', (_req: Request, res: Response) => {
  const db = getDb();
  const jobs = db.prepare('SELECT * FROM export_jobs ORDER BY created_at DESC LIMIT 50').all();
  res.json(jobs);
});

router.post(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const db = getDb();
    const body = isPlainObject(req.body) ? req.body : {};
    const { type, grow_id: rawGrowId, params: rawExportParams } = body;

    if (typeof type !== 'string' || !VALID_EXPORT_TYPES.has(type)) {
      res.status(400).json({
        error: 'Invalid export type; expected telemetry_csv, full_dataset, or media_manifest',
      });
      return;
    }

    let growId: string | null = null;
    if (rawGrowId !== undefined && rawGrowId !== null && rawGrowId !== '') {
      if (typeof rawGrowId !== 'string') {
        res.status(400).json({ error: 'grow_id must be a string' });
        return;
      }
      const trimmedGrowId = rawGrowId.trim();
      if (trimmedGrowId.length > 0) {
        const growExists = db
          .prepare('SELECT 1 FROM grows WHERE id = ? LIMIT 1')
          .get(trimmedGrowId);
        if (!growExists) {
          res.status(400).json({ error: 'Referenced grow_id does not exist' });
          return;
        }
        growId = trimmedGrowId;
      }
    }

    let exportParams: Record<string, unknown> = {};
    if (rawExportParams !== undefined && rawExportParams !== null) {
      if (!isPlainObject(rawExportParams)) {
        res.status(400).json({ error: 'params must be a JSON object' });
        return;
      }
      exportParams = rawExportParams;
    }

    let normFrom: string | null = null;
    if (exportParams.from !== undefined && exportParams.from !== null && exportParams.from !== '') {
      normFrom = normalizeSqliteTimestamp(exportParams.from);
      if (!normFrom) {
        res.status(400).json({ error: 'Invalid params.from timestamp' });
        return;
      }
    }

    let normTo: string | null = null;
    if (exportParams.to !== undefined && exportParams.to !== null && exportParams.to !== '') {
      normTo = normalizeSqliteTimestamp(exportParams.to);
      if (!normTo) {
        res.status(400).json({ error: 'Invalid params.to timestamp' });
        return;
      }
    }

    let explicitSensorIds: string[] | null = null;
    if (type === 'telemetry_csv' && exportParams.sensor_ids !== undefined) {
      if (!Array.isArray(exportParams.sensor_ids)) {
        res.status(400).json({ error: 'params.sensor_ids must be an array of sensor IDs' });
        return;
      }
      const cleaned: string[] = [];
      for (const item of exportParams.sensor_ids) {
        if (typeof item !== 'string' || item.trim().length === 0) {
          res.status(400).json({ error: 'params.sensor_ids must contain non-empty strings' });
          return;
        }
        cleaned.push(item.trim());
      }
      explicitSensorIds = Array.from(new Set(cleaned));
    }

    const id = randomUUID();
    db.prepare(`
      INSERT INTO export_jobs (id, type, grow_id, params, status, started_at)
      VALUES (?, ?, ?, ?, 'running', datetime('now'))
    `).run(id, type, growId, JSON.stringify(exportParams));

    try {
      const chunks: string[] = [];
      let lineBatch: string[] = [];
      let rowCount = 0;

      const pushLine = (line: string): void => {
        lineBatch.push(line);
        if (lineBatch.length >= CHUNK_BATCH_LINES) {
          chunks.push(lineBatch.join(''));
          lineBatch = [];
        }
      };

      if (type === 'telemetry_csv') {
        pushLine(
          'sensor_id,sensor_name,unit,value,value_text,event_time,ingest_time,grow_id,observation_id,device_id,quality_flags,schema_version,sequence\n',
        );

        const sensorIds =
          explicitSensorIds !== null
            ? explicitSensorIds
            : (db.prepare('SELECT id FROM sensors').all() as Array<{ id: string }>).map(
                (s) => s.id,
              );

        if (sensorIds.length > 0) {
          const placeholders = sensorIds.map(() => '?').join(',');
          let query = `
            SELECT t.sensor_id, s.name as sensor_name, COALESCE(t.unit, s.unit) as unit,
              t.value, t.value_text,
              COALESCE(t.event_time, t.timestamp) as event_time,
              COALESCE(t.ingest_time, t.timestamp) as ingest_time,
              t.grow_id, t.observation_id, t.device_id, t.quality_flags,
              t.schema_version, t.sequence
            FROM telemetry t
            JOIN sensors s ON t.sensor_id = s.id
            WHERE t.sensor_id IN (${placeholders})
          `;
          const queryParams: Array<string | number> = [...sensorIds];

          if (normFrom) {
            query += ' AND COALESCE(t.event_time, t.timestamp) >= ?';
            queryParams.push(normFrom);
          }
          if (normTo) {
            query += ' AND COALESCE(t.event_time, t.timestamp) <= ?';
            queryParams.push(normTo);
          }
          if (growId) {
            query += ' AND t.grow_id = ?';
            queryParams.push(growId);
          }

          query += ' ORDER BY COALESCE(t.event_time, t.timestamp) ASC';
          const stmt = db.prepare(query);

          for (const rawRow of stmt.iterate(...queryParams)) {
            if (rowCount >= MAX_EXPORT_ROWS) break;
            const r = rawRow as TelemetryCsvRow;
            pushLine(
              [
                escapeCsvCell(r.sensor_id),
                escapeCsvCell(r.sensor_name),
                escapeCsvCell(r.unit),
                formatNumericCell(r.value),
                escapeCsvCell(r.value_text),
                escapeCsvCell(r.event_time),
                escapeCsvCell(r.ingest_time),
                escapeCsvCell(r.grow_id),
                escapeCsvCell(r.observation_id),
                escapeCsvCell(r.device_id),
                escapeCsvCell(r.quality_flags || '[]'),
                formatNumericCell(r.schema_version),
                formatNumericCell(r.sequence),
              ].join(',') + '\n',
            );
            rowCount += 1;
            if (rowCount % YIELD_EVERY_ROWS === 0) {
              await yieldToEventLoop();
            }
          }
        }
      } else if (type === 'full_dataset') {
        pushLine(
          'record_type,id,sensor_id,sensor_name,unit,value,value_text,field_name,field_type,timestamp,grow_id,observation_id,device_id,ingest_time,quality_flags,schema_version\n',
        );

        let query = `
          SELECT t.id, t.sensor_id, s.name as sensor_name, COALESCE(t.unit, s.unit) as unit,
            t.value, t.value_text,
            COALESCE(t.event_time, t.timestamp) as event_time,
            COALESCE(t.ingest_time, t.timestamp) as ingest_time,
            t.grow_id, t.observation_id, t.device_id, t.quality_flags, t.schema_version
          FROM telemetry t
          JOIN sensors s ON t.sensor_id = s.id
          WHERE 1=1
        `;
        const queryParams: Array<string | number> = [];

        if (growId) {
          query += ' AND t.grow_id = ?';
          queryParams.push(growId);
        }
        if (normFrom) {
          query += ' AND COALESCE(t.event_time, t.timestamp) >= ?';
          queryParams.push(normFrom);
        }
        if (normTo) {
          query += ' AND COALESCE(t.event_time, t.timestamp) <= ?';
          queryParams.push(normTo);
        }
        query += ' ORDER BY COALESCE(t.event_time, t.timestamp) ASC';

        const telemetryStmt = db.prepare(query);
        for (const rawRow of telemetryStmt.iterate(...queryParams)) {
          if (rowCount >= MAX_EXPORT_ROWS) break;
          const r = rawRow as TelemetryCsvRow;
          pushLine(
            [
              'telemetry',
              formatNumericCell(r.id),
              escapeCsvCell(r.sensor_id),
              escapeCsvCell(r.sensor_name),
              escapeCsvCell(r.unit),
              formatNumericCell(r.value),
              escapeCsvCell(r.value_text),
              '',
              '',
              escapeCsvCell(r.event_time),
              escapeCsvCell(r.grow_id),
              escapeCsvCell(r.observation_id),
              escapeCsvCell(r.device_id),
              escapeCsvCell(r.ingest_time),
              escapeCsvCell(r.quality_flags || '[]'),
              formatNumericCell(r.schema_version),
            ].join(',') + '\n',
          );
          rowCount += 1;
          if (rowCount % YIELD_EVERY_ROWS === 0) {
            await yieldToEventLoop();
          }
        }

        if (rowCount < MAX_EXPORT_ROWS) {
          let tpQuery = `
            SELECT td.id, td.timepoint_id, td.field_name, td.field_type,
              td.value_text, td.value_number, td.unit,
              tp.grow_id, tp.scheduled_at
            FROM timepoint_data td
            JOIN timepoints tp ON td.timepoint_id = tp.id
            WHERE 1=1
          `;
          const tpParams: Array<string | number> = [];
          if (growId) {
            tpQuery += ' AND tp.grow_id = ?';
            tpParams.push(growId);
          }
          if (normFrom) {
            tpQuery += ' AND tp.scheduled_at >= ?';
            tpParams.push(normFrom);
          }
          if (normTo) {
            tpQuery += ' AND tp.scheduled_at <= ?';
            tpParams.push(normTo);
          }
          tpQuery += ' ORDER BY tp.scheduled_at ASC';

          const tpStmt = db.prepare(tpQuery);
          for (const rawRow of tpStmt.iterate(...tpParams)) {
            if (rowCount >= MAX_EXPORT_ROWS) break;
            const r = rawRow as TimepointExportRow;
            pushLine(
              [
                'timepoint',
                escapeCsvCell(r.timepoint_id),
                '',
                '',
                escapeCsvCell(r.unit),
                formatNumericCell(r.value_number),
                escapeCsvCell(r.value_text),
                escapeCsvCell(r.field_name),
                escapeCsvCell(r.field_type),
                escapeCsvCell(r.scheduled_at),
                escapeCsvCell(r.grow_id),
                '',
                '',
                '',
                '',
                '1',
              ].join(',') + '\n',
            );
            rowCount += 1;
            if (rowCount % YIELD_EVERY_ROWS === 0) {
              await yieldToEventLoop();
            }
          }
        }
      } else if (type === 'media_manifest') {
        pushLine(
          'media_id,grow_id,timepoint_id,observation_id,camera_id,source,s3_key,s3_bucket,original_name,mime_type,width,height,captured_at,checksum_sha256,capture_settings,trigger_type,trigger_id,schema_version\n',
        );

        let mQuery = 'SELECT * FROM media WHERE 1=1';
        const mParams: Array<string | number> = [];
        if (growId) {
          mQuery += ' AND grow_id = ?';
          mParams.push(growId);
        }
        if (normFrom) {
          mQuery += ' AND captured_at >= ?';
          mParams.push(normFrom);
        }
        if (normTo) {
          mQuery += ' AND captured_at <= ?';
          mParams.push(normTo);
        }
        mQuery += ' ORDER BY captured_at ASC';

        const mediaStmt = db.prepare(mQuery);
        for (const rawRow of mediaStmt.iterate(...mParams)) {
          if (rowCount >= MAX_EXPORT_ROWS) break;
          const r = rawRow as MediaManifestRow;
          pushLine(
            [
              escapeCsvCell(r.id),
              escapeCsvCell(r.grow_id),
              escapeCsvCell(r.timepoint_id),
              escapeCsvCell(r.observation_id),
              escapeCsvCell(r.camera_id),
              escapeCsvCell(r.source),
              escapeCsvCell(r.s3_key),
              escapeCsvCell(r.s3_bucket),
              escapeCsvCell(r.original_name),
              escapeCsvCell(r.mime_type),
              formatNumericCell(r.width),
              formatNumericCell(r.height),
              escapeCsvCell(r.captured_at),
              escapeCsvCell(r.checksum_sha256),
              escapeCsvCell(r.capture_settings),
              escapeCsvCell(r.trigger_type),
              escapeCsvCell(r.trigger_id),
              formatNumericCell(r.schema_version),
            ].join(',') + '\n',
          );
          rowCount += 1;
          if (rowCount % YIELD_EVERY_ROWS === 0) {
            await yieldToEventLoop();
          }
        }
      }

      if (lineBatch.length > 0) {
        chunks.push(lineBatch.join(''));
        lineBatch = [];
      }

      const s3Key = `exports/${id}.csv`;
      const csvBuffer = Buffer.from(chunks.join(''), 'utf-8');
      await uploadToS3(s3Key, csvBuffer, 'text/csv; charset=utf-8');

      db.prepare(`
        UPDATE export_jobs
        SET status = 'completed', s3_key = ?, row_count = ?, completed_at = datetime('now')
        WHERE id = ?
      `).run(s3Key, rowCount, id);

      const job = db.prepare('SELECT * FROM export_jobs WHERE id = ?').get(id);
      res.status(201).json(job);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      db.prepare(`
        UPDATE export_jobs
        SET status = 'failed', error = ?, completed_at = datetime('now')
        WHERE id = ?
      `).run(message, id);
      res.status(500).json({ error: message });
    }
  }),
);

router.get(
  '/:id/download',
  asyncHandler(async (req: Request, res: Response) => {
    const db = getDb();
    const job = db
      .prepare('SELECT * FROM export_jobs WHERE id = ?')
      .get(req.params.id) as ExportJobRow | undefined;

    if (!job || job.status !== 'completed' || !job.s3_key) {
      res.status(404).json({ error: 'Export not found' });
      return;
    }

    if (hasPublicS3Endpoint()) {
      const url = await getPresignedUrl(job.s3_key, 3600);
      res.json({ url, expires_in: 3600 });
      return;
    }

    res.json({
      url: `/api/exports/${encodeURIComponent(job.id)}/file`,
      expires_in: 3600,
    });
  }),
);

router.get(
  '/:id/file',
  asyncHandler(async (req: Request, res: Response) => {
    const db = getDb();
    const job = db
      .prepare('SELECT * FROM export_jobs WHERE id = ?')
      .get(req.params.id) as ExportJobRow | undefined;

    if (!job || job.status !== 'completed' || !job.s3_key) {
      res.status(404).json({ error: 'Export not found' });
      return;
    }

    let s3Response;
    try {
      s3Response = await getS3Object(job.s3_key);
    } catch (err) {
      console.error(
        '[Exports] Failed to fetch export from S3:',
        err instanceof Error ? err.message : String(err),
      );
      res.status(502).json({ error: 'Failed to retrieve export file' });
      return;
    }

    if (!s3Response.Body) {
      res.status(502).json({ error: 'Empty export object from storage' });
      return;
    }

    const safeId = job.id.replace(/[^a-zA-Z0-9_-]/g, '') || 'export';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="plantio-export-${safeId}.csv"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    if (typeof s3Response.ContentLength === 'number') {
      res.setHeader('Content-Length', String(s3Response.ContentLength));
    }

    const stream = s3Response.Body as Readable;
    stream.on('error', (err) => {
      console.error('[Exports] Stream error:', err instanceof Error ? err.message : String(err));
      if (!res.headersSent) {
        res.status(502).json({ error: 'Failed to stream export file' });
      } else {
        res.destroy();
      }
    });

    const cleanupStream = (): void => {
      if (!res.writableEnded) {
        stream.destroy();
      }
    };
    res.on('close', cleanupStream);
    req.on('aborted', cleanupStream);

    stream.pipe(res);
  }),
);

export default router;
