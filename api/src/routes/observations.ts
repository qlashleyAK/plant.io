import { randomUUID } from 'crypto';
import { Router, Request, Response } from 'express';
import { getDb } from '../database';
import { normalizeSqliteTimestamp, nowSqlite } from '../utils/time';
import { parseLimit } from '../utils/validation';

const router = Router();

const STRICT_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_METADATA_BYTES = 32 * 1024;
const MAX_OBSERVATION_CHILDREN = 500;

function asRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return false;
  }
  const proto = Object.getPrototypeOf(raw);
  return proto === Object.prototype || proto === null;
}

router.get('/', (req: Request, res: Response) => {
  const db = getDb();
  const { grow_id, from, to, limit } = req.query;

  let query = `
    SELECT o.*,
      (SELECT COUNT(*) FROM media m WHERE m.observation_id = o.id) AS media_count,
      (SELECT COUNT(*) FROM telemetry t WHERE t.observation_id = o.id) AS telemetry_count
    FROM observations o WHERE 1=1
  `;
  const params: (string | number)[] = [];

  if (grow_id !== undefined && grow_id !== '') {
    if (typeof grow_id !== 'string') {
      res.status(400).json({ error: 'Invalid grow_id parameter' });
      return;
    }
    query += ' AND o.grow_id = ?';
    params.push(grow_id);
  }

  if (from !== undefined && from !== '') {
    const normFrom = normalizeSqliteTimestamp(from);
    if (!normFrom) {
      res.status(400).json({ error: 'Invalid "from" timestamp' });
      return;
    }
    query += ' AND o.observed_at >= ?';
    params.push(normFrom);
  }

  if (to !== undefined && to !== '') {
    const normTo = normalizeSqliteTimestamp(to);
    if (!normTo) {
      res.status(400).json({ error: 'Invalid "to" timestamp' });
      return;
    }
    query += ' AND o.observed_at <= ?';
    params.push(normTo);
  }

  const parsedLimit = parseLimit(limit, 100, 500);
  query += ' ORDER BY o.observed_at DESC LIMIT ?';
  params.push(parsedLimit);

  res.json(db.prepare(query).all(...params));
});

router.post('/', (req: Request, res: Response) => {
  const db = getDb();
  const body = asRecord(req.body);

  let id: string;
  if (body.id === undefined) {
    id = randomUUID();
  } else {
    if (typeof body.id !== 'string' || !STRICT_UUID_RE.test(body.id.trim())) {
      res.status(400).json({ error: 'id must be a valid UUID' });
      return;
    }
    id = body.id.trim();
  }

  let observedAt: string;
  if (body.observed_at === undefined) {
    observedAt = nowSqlite();
  } else {
    const normalized = normalizeSqliteTimestamp(body.observed_at);
    if (!normalized) {
      res.status(400).json({ error: 'observed_at must be a valid timestamp' });
      return;
    }
    observedAt = normalized;
  }

  let growId: string | null = null;
  if (body.grow_id !== undefined && body.grow_id !== null && body.grow_id !== '') {
    if (typeof body.grow_id !== 'string') {
      res.status(400).json({ error: 'grow_id must be a string' });
      return;
    }
    const trimmed = body.grow_id.trim();
    const grow = db.prepare('SELECT id FROM grows WHERE id = ?').get(trimmed);
    if (!grow) {
      res.status(400).json({ error: 'Referenced grow_id does not exist' });
      return;
    }
    growId = trimmed;
  }

  let timepointId: string | null = null;
  if (body.timepoint_id !== undefined && body.timepoint_id !== null && body.timepoint_id !== '') {
    if (typeof body.timepoint_id !== 'string') {
      res.status(400).json({ error: 'timepoint_id must be a string' });
      return;
    }
    const trimmed = body.timepoint_id.trim();
    const tp = db.prepare('SELECT id FROM timepoints WHERE id = ?').get(trimmed);
    if (!tp) {
      res.status(400).json({ error: 'Referenced timepoint_id does not exist' });
      return;
    }
    timepointId = trimmed;
  }

  let source = 'manual';
  if (body.source !== undefined) {
    if (typeof body.source !== 'string' || body.source.trim().length === 0) {
      res.status(400).json({ error: 'source must be a non-empty string' });
      return;
    }
    source = body.source.trim().slice(0, 100);
  }

  let metadataJson = '{}';
  if (body.metadata !== undefined && body.metadata !== null) {
    if (!isPlainObject(body.metadata)) {
      res.status(400).json({ error: 'metadata must be a plain JSON object' });
      return;
    }
    metadataJson = JSON.stringify(body.metadata);
    if (Buffer.byteLength(metadataJson, 'utf8') > MAX_METADATA_BYTES) {
      res.status(400).json({ error: 'metadata exceeds maximum size of 32 KB' });
      return;
    }
  }

  try {
    db.prepare(`
      INSERT INTO observations (
        id, grow_id, timepoint_id, observed_at, source, schema_version, metadata
      ) VALUES (?, ?, ?, ?, ?, 1, ?)
    `).run(id, growId, timepointId, observedAt, source, metadataJson);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || code === 'SQLITE_CONSTRAINT_UNIQUE') {
      res.status(409).json({ error: 'Observation with this id already exists' });
      return;
    }
    throw err;
  }

  res.status(201).json(db.prepare('SELECT * FROM observations WHERE id = ?').get(id));
});

router.get('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const observation = db.prepare('SELECT * FROM observations WHERE id = ?').get(req.params.id);
  if (!observation) {
    res.status(404).json({ error: 'Observation not found' });
    return;
  }
  const media = db
    .prepare(`
      SELECT * FROM media WHERE observation_id = ? ORDER BY captured_at ASC LIMIT ?
    `)
    .all(req.params.id, MAX_OBSERVATION_CHILDREN);
  const telemetry = db
    .prepare(`
      SELECT * FROM telemetry WHERE observation_id = ? ORDER BY event_time ASC LIMIT ?
    `)
    .all(req.params.id, MAX_OBSERVATION_CHILDREN);
  res.json({ observation, media, telemetry });
});

export default router;
