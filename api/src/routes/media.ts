import { Router, Request, Response } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto, { randomUUID } from 'crypto';
import { Readable } from 'stream';
import multer from 'multer';
import { getDb } from '../database';
import {
  uploadToS3,
  getPresignedUrl,
  deleteFromS3,
  getS3Object,
  hasPublicS3Endpoint,
  S3_BUCKET,
} from '../s3';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../middleware/errorHandler';
import { nowSqlite, normalizeSqliteTimestamp } from '../utils/time';
import { isSafeFilename, parseLimit } from '../utils/validation';

const ALLOWED_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
};

const VALID_SOURCES = new Set(['manual', 'auto_capture', 'upload']);
const SAFE_MIME_PREFIX_RE = /^[a-zA-Z0-9.+/-]{1,64}$/;
const MAX_UPLOAD_FILES = 10;
const MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024; // 100 MB per file
const MAX_OFFSET = 1_000_000;

const UPLOAD_TMP_DIR = path.join(os.tmpdir(), 'plantio-uploads');
fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdir(UPLOAD_TMP_DIR, { recursive: true }, (err) => {
        cb(err, UPLOAD_TMP_DIR);
      });
    },
    filename: (_req, _file, cb) => {
      cb(null, `upload-${randomUUID()}`);
    },
  }),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: MAX_UPLOAD_FILES,
  },
  fileFilter: (_req, file, cb) => {
    const mime = (file.mimetype || '').toLowerCase().trim();
    if (Object.hasOwn(ALLOWED_MIME_TO_EXT, mime)) {
      cb(null, true);
    } else {
      cb(new HttpError(400, `Unsupported file type: ${file.mimetype || 'unknown'}`));
    }
  },
});

interface MediaRow {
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
  size: number;
  width: number | null;
  height: number | null;
  caption: string | null;
  tags: string | null;
  checksum_sha256: string | null;
  capture_settings: string | null;
  trigger_type: string | null;
  trigger_id: string | null;
  schema_version: number;
  captured_at: string;
  created_at: string;
}

interface AwsErrorLike {
  name?: string;
  Code?: string;
  $metadata?: { httpStatusCode?: number };
}

const router = Router();

function buildS3Key(filename: string): string {
  const ymd = new Date().toISOString().slice(0, 10);
  return `media/${ymd}/${filename}`;
}

function getQueryString(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(raw) && typeof raw[0] === 'string') {
    const trimmed = raw[0].trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function detectMimeFromMagicBytes(buf: Buffer, bytesRead: number): string | null {
  // JPEG: FF D8 FF
  if (bytesRead >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytesRead >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF: GIF87a or GIF89a
  if (bytesRead >= 6) {
    const header6 = buf.subarray(0, 6).toString('ascii');
    if (header6 === 'GIF87a' || header6 === 'GIF89a') {
      return 'image/gif';
    }
  }
  // WebP: RIFF....WEBP
  if (
    bytesRead >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  // WebM / EBML: 1A 45 DF A3
  if (
    bytesRead >= 4 &&
    buf[0] === 0x1a &&
    buf[1] === 0x45 &&
    buf[2] === 0xdf &&
    buf[3] === 0xa3
  ) {
    return 'video/webm';
  }
  // MP4 / QuickTime ISO BMFF: 'ftyp' at byte offset 4
  if (bytesRead >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    if (bytesRead >= 12 && buf.subarray(8, 12).toString('ascii') === 'qt  ') {
      return 'video/quicktime';
    }
    return 'video/mp4';
  }
  return null;
}

async function verifyUploadedFileMagic(
  filePath: string,
  declaredMime: string,
): Promise<{ ok: true; mime: string; ext: string } | { ok: false; error: string }> {
  const normalizedDeclared = declaredMime.toLowerCase().trim();
  if (!Object.hasOwn(ALLOWED_MIME_TO_EXT, normalizedDeclared)) {
    return { ok: false, error: `Unsupported file type: ${declaredMime || 'unknown'}` };
  }

  const headerBuf = Buffer.alloc(16);
  let bytesRead = 0;
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const res = await fh.read(headerBuf, 0, 16, 0);
    bytesRead = res.bytesRead;
  } finally {
    await fh.close();
  }

  const detectedMime = detectMimeFromMagicBytes(headerBuf, bytesRead);
  if (!detectedMime) {
    return {
      ok: false,
      error: 'File content does not match a supported raster image or video signature',
    };
  }

  const isIsoBmffVideo =
    (detectedMime === 'video/mp4' || detectedMime === 'video/quicktime') &&
    (normalizedDeclared === 'video/mp4' || normalizedDeclared === 'video/quicktime');

  if (detectedMime !== normalizedDeclared && !isIsoBmffVideo) {
    return {
      ok: false,
      error: `File signature (${detectedMime}) does not match declared MIME type (${normalizedDeclared})`,
    };
  }

  const verifiedMime = isIsoBmffVideo ? normalizedDeclared : detectedMime;
  const ext = ALLOWED_MIME_TO_EXT[verifiedMime];
  return { ok: true, mime: verifiedMime, ext };
}

function getS3StatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const candidate = err as AwsErrorLike;
  return candidate.$metadata?.httpStatusCode;
}

router.get('/', (req: Request, res: Response) => {
  const db = getDb();
  const growId = getQueryString(req.query.grow_id);
  const timepointId = getQueryString(req.query.timepoint_id);
  const cameraId = getQueryString(req.query.camera_id);
  const source = getQueryString(req.query.source);
  const rawFrom = getQueryString(req.query.from);
  const rawTo = getQueryString(req.query.to);
  const mimePrefix = getQueryString(req.query.mime_prefix);
  const rawOffset = getQueryString(req.query.offset);

  let normFrom: string | null = null;
  if (rawFrom) {
    normFrom = normalizeSqliteTimestamp(rawFrom);
    if (!normFrom) {
      res.status(400).json({ error: 'Invalid "from" timestamp' });
      return;
    }
  }

  let normTo: string | null = null;
  if (rawTo) {
    normTo = normalizeSqliteTimestamp(rawTo);
    if (!normTo) {
      res.status(400).json({ error: 'Invalid "to" timestamp' });
      return;
    }
  }

  let offset = 0;
  if (rawOffset !== null) {
    const parsedOffset = Number(rawOffset);
    if (!Number.isInteger(parsedOffset) || parsedOffset < 0 || parsedOffset > MAX_OFFSET) {
      res.status(400).json({ error: `offset must be an integer between 0 and ${MAX_OFFSET}` });
      return;
    }
    offset = parsedOffset;
  }

  if (mimePrefix && !SAFE_MIME_PREFIX_RE.test(mimePrefix)) {
    res.status(400).json({ error: 'Invalid mime_prefix filter' });
    return;
  }

  const limit = parseLimit(req.query.limit, 200, 1000);

  let query = 'SELECT * FROM media WHERE 1=1';
  const params: Array<string | number> = [];

  if (growId) {
    query += ' AND grow_id = ?';
    params.push(growId);
  }
  if (timepointId) {
    query += ' AND timepoint_id = ?';
    params.push(timepointId);
  }
  if (cameraId) {
    query += ' AND camera_id = ?';
    params.push(cameraId);
  }
  if (source) {
    query += ' AND source = ?';
    params.push(source);
  }
  if (normFrom) {
    query += ' AND captured_at >= ?';
    params.push(normFrom);
  }
  if (normTo) {
    query += ' AND captured_at <= ?';
    params.push(normTo);
  }
  if (mimePrefix) {
    const escapedPrefix = mimePrefix.replace(/[\\%_]/g, '\\$&');
    query += " AND mime_type LIKE ? ESCAPE '\\'";
    params.push(`${escapedPrefix}%`);
  }

  query += ' ORDER BY captured_at DESC LIMIT ? OFFSET ?';
  params.push(limit, offset);

  const rows = db.prepare(query).all(...params);
  res.json(rows);
});

router.post(
  '/upload',
  upload.array('files', MAX_UPLOAD_FILES),
  asyncHandler(async (req: Request, res: Response) => {
    const files = (Array.isArray(req.files) ? req.files : []) as Express.Multer.File[];

    try {
      if (files.length === 0) {
        res.status(400).json({ error: 'At least one file is required' });
        return;
      }

      const db = getDb();
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const growId =
        typeof body.grow_id === 'string' && body.grow_id.trim() ? body.grow_id.trim() : null;
      const timepointId =
        typeof body.timepoint_id === 'string' && body.timepoint_id.trim()
          ? body.timepoint_id.trim()
          : null;
      const requestedObservationId =
        typeof body.observation_id === 'string' && body.observation_id.trim()
          ? body.observation_id.trim()
          : null;
      const cameraId =
        typeof body.camera_id === 'string' && body.camera_id.trim() ? body.camera_id.trim() : null;
      const source =
        typeof body.source === 'string' && body.source.trim() ? body.source.trim() : 'manual';
      const caption =
        typeof body.caption === 'string' && body.caption.length > 0 ? body.caption : null;
      const tags = typeof body.tags === 'string' && body.tags.length > 0 ? body.tags : null;

      if (!VALID_SOURCES.has(source)) {
        res.status(400).json({ error: 'Invalid source; expected manual, auto_capture, or upload' });
        return;
      }

      if (growId && !db.prepare('SELECT 1 FROM grows WHERE id = ? LIMIT 1').get(growId)) {
        res.status(400).json({ error: 'Referenced grow_id does not exist' });
        return;
      }
      if (
        timepointId &&
        !db.prepare('SELECT 1 FROM timepoints WHERE id = ? LIMIT 1').get(timepointId)
      ) {
        res.status(400).json({ error: 'Referenced timepoint_id does not exist' });
        return;
      }
      if (cameraId && !db.prepare('SELECT 1 FROM cameras WHERE id = ? LIMIT 1').get(cameraId)) {
        res.status(400).json({ error: 'Referenced camera_id does not exist' });
        return;
      }

      // Verify magic bytes for ALL files in the batch before uploading anything to S3.
      const verifiedFiles: Array<{
        file: Express.Multer.File;
        mime: string;
        ext: string;
        safeOriginalName: string;
      }> = [];

      for (const file of files) {
        const check = await verifyUploadedFileMagic(file.path, file.mimetype || '');
        if (!check.ok) {
          res.status(400).json({ error: check.error });
          return;
        }
        verifiedFiles.push({
          file,
          mime: check.mime,
          ext: check.ext,
          safeOriginalName: isSafeFilename(file.originalname || `upload${check.ext}`),
        });
      }

      const uploadedKeys: string[] = [];
      const createdMediaIds: string[] = [];
      const createdObservationIds: string[] = [];
      const results: MediaRow[] = [];

      try {
        for (const item of verifiedFiles) {
          const id = randomUUID();
          const observationId = requestedObservationId || randomUUID();
          const filename = `${id}${item.ext}`;
          const key = buildS3Key(filename);
          const capturedAt = nowSqlite();

          const fileBuffer = await fs.promises.readFile(item.file.path);
          const checksum = crypto.createHash('sha256').update(fileBuffer).digest('hex');
          const captureSettings = JSON.stringify({
            transport: 'upload',
            original_name: item.safeOriginalName,
            mime_type: item.mime,
          });

          await uploadToS3(key, fileBuffer, item.mime, S3_BUCKET);
          uploadedKeys.push(key);

          let insertedObservation = false;
          db.transaction(() => {
            const obsRes = db
              .prepare(`
                INSERT OR IGNORE INTO observations (
                  id, grow_id, timepoint_id, observed_at, source, schema_version, metadata
                ) VALUES (?, ?, ?, ?, 'upload', 1, ?)
              `)
              .run(
                observationId,
                growId,
                timepointId,
                capturedAt,
                JSON.stringify({ camera_id: cameraId }),
              );
            insertedObservation = obsRes.changes > 0;

            db.prepare(`
              INSERT INTO media (
                id, grow_id, timepoint_id, observation_id, camera_id, source,
                s3_key, s3_bucket, original_name, mime_type, size, caption, tags,
                checksum_sha256, capture_settings, trigger_type, schema_version, captured_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'upload', 1, ?)
            `).run(
              id,
              growId,
              timepointId,
              observationId,
              cameraId,
              source,
              key,
              S3_BUCKET,
              item.safeOriginalName,
              item.mime,
              fileBuffer.length,
              caption,
              tags,
              checksum,
              captureSettings,
              capturedAt,
            );
          })();

          createdMediaIds.push(id);
          if (insertedObservation) {
            createdObservationIds.push(observationId);
          }

          const row = db.prepare('SELECT * FROM media WHERE id = ?').get(id) as MediaRow;
          results.push(row);

          // Remove this temp file right away after successful persistence.
          await fs.promises.unlink(item.file.path).catch(() => {});
        }
      } catch (batchErr) {
        // Roll back any DB rows and S3 objects created earlier in this batch.
        if (createdMediaIds.length > 0 || createdObservationIds.length > 0) {
          try {
            db.transaction(() => {
              const delMedia = db.prepare('DELETE FROM media WHERE id = ?');
              for (const mediaId of createdMediaIds) {
                delMedia.run(mediaId);
              }
              const delObs = db.prepare('DELETE FROM observations WHERE id = ?');
              for (const obsId of createdObservationIds) {
                delObs.run(obsId);
              }
            })();
          } catch (rollbackErr) {
            console.error('[Media] Failed to roll back DB rows after upload error:', rollbackErr);
          }
        }

        if (uploadedKeys.length > 0) {
          await Promise.allSettled(uploadedKeys.map((k) => deleteFromS3(k, S3_BUCKET)));
        }

        throw batchErr;
      }

      res.status(201).json(results);
    } finally {
      await Promise.allSettled(
        files.map((f) => (f.path ? fs.promises.unlink(f.path).catch(() => {}) : Promise.resolve())),
      );
    }
  }),
);

router.get(
  '/:id/url',
  asyncHandler(async (req: Request, res: Response) => {
    const db = getDb();
    const media = db
      .prepare('SELECT * FROM media WHERE id = ?')
      .get(req.params.id) as MediaRow | undefined;
    if (!media) {
      res.status(404).json({ error: 'Media not found' });
      return;
    }

    if (!hasPublicS3Endpoint()) {
      res.json({ url: `/api/media/${encodeURIComponent(media.id)}/file` });
      return;
    }

    const url = await getPresignedUrl(media.s3_key, 3600, media.s3_bucket || S3_BUCKET);
    res.json({ url });
  }),
);

router.get(
  '/:id/file',
  asyncHandler(async (req: Request, res: Response) => {
    const db = getDb();
    const media = db
      .prepare('SELECT * FROM media WHERE id = ?')
      .get(req.params.id) as MediaRow | undefined;
    if (!media) {
      res.status(404).json({ error: 'Media not found' });
      return;
    }

    const rangeHeader =
      typeof req.headers.range === 'string' && req.headers.range.trim().length > 0
        ? req.headers.range.trim()
        : undefined;

    let s3Response;
    try {
      s3Response = await getS3Object(media.s3_key, media.s3_bucket || S3_BUCKET, rangeHeader);
    } catch (err) {
      const status = getS3StatusCode(err);
      if (status === 416) {
        res.status(416).json({ error: 'Requested range not satisfiable' });
        return;
      }
      if (status === 404) {
        res.status(404).json({ error: 'Media object not found in storage' });
        return;
      }
      console.error(
        '[Media] Failed to retrieve object from S3:',
        err instanceof Error ? err.message : String(err),
      );
      res.status(502).json({ error: 'Failed to retrieve file' });
      return;
    }

    if (!s3Response.Body) {
      res.status(502).json({ error: 'Empty object response from storage' });
      return;
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=3600');

    const storedMime = (media.mime_type || '').toLowerCase().trim();
    if (Object.hasOwn(ALLOWED_MIME_TO_EXT, storedMime)) {
      res.setHeader('Content-Type', storedMime);
    } else {
      const safeName = isSafeFilename(media.original_name || media.id).replace(/"/g, '');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    }

    if (s3Response.ContentRange) {
      res.status(206);
      res.setHeader('Content-Range', s3Response.ContentRange);
    }

    if (typeof s3Response.ContentLength === 'number') {
      res.setHeader('Content-Length', String(s3Response.ContentLength));
    }

    const stream = s3Response.Body as Readable;
    stream.on('error', (err) => {
      console.error('[Media] Stream error:', err instanceof Error ? err.message : String(err));
      if (!res.headersSent) {
        res.status(502).json({ error: 'Failed to stream file' });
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

router.delete(
  '/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const db = getDb();
    const media = db
      .prepare('SELECT * FROM media WHERE id = ?')
      .get(req.params.id) as MediaRow | undefined;

    if (!media) {
      res.status(404).json({ error: 'Media not found' });
      return;
    }

    try {
      await deleteFromS3(media.s3_key, media.s3_bucket || S3_BUCKET);
    } catch (error) {
      res.status(502).json({
        error: `Object deletion failed; metadata was preserved: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
      return;
    }

    db.prepare('DELETE FROM media WHERE id = ?').run(req.params.id);
    res.status(204).send();
  }),
);

export default router;
