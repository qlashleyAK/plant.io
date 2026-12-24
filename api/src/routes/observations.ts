import { Router, Request, Response } from 'express';
import { v4 as uuid } from 'uuid';
import { getDb } from '../database';

const router = Router();

router.get('/', (req: Request, res: Response) => {
  const db = getDb();
  const { grow_id, from, to, limit = '200' } = req.query;
  let query = `
    SELECT o.*,
      (SELECT COUNT(*) FROM media m WHERE m.observation_id = o.id) AS media_count,
      (SELECT COUNT(*) FROM telemetry t WHERE t.observation_id = o.id) AS telemetry_count
    FROM observations o WHERE 1=1
  `;
  const params: unknown[] = [];
  if (grow_id) { query += ' AND o.grow_id = ?'; params.push(grow_id); }
  if (from) { query += ' AND o.observed_at >= ?'; params.push(from); }
  if (to) { query += ' AND o.observed_at <= ?'; params.push(to); }
  query += ' ORDER BY o.observed_at DESC LIMIT ?';
  params.push(Math.min(Math.max(parseInt(String(limit), 10) || 200, 1), 2000));
  res.json(db.prepare(query).all(...params));
});

router.post('/', (req: Request, res: Response) => {
  const db = getDb();
  const {
    id = uuid(),
    grow_id,
    timepoint_id,
    observed_at = new Date().toISOString(),
    source = 'manual',
    metadata = {},
  } = req.body || {};
  const parsedTime = new Date(observed_at);
  if (Number.isNaN(parsedTime.getTime())) {
    res.status(400).json({ error: 'observed_at must be a valid timestamp' });
    return;
  }
  const normalizedTime = parsedTime.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, '');
  db.prepare(`
    INSERT INTO observations (
      id, grow_id, timepoint_id, observed_at, source, schema_version, metadata
    ) VALUES (?, ?, ?, ?, ?, 1, ?)
  `).run(
    id,
    grow_id || null,
    timepoint_id || null,
    normalizedTime,
    String(source).slice(0, 100),
    JSON.stringify(metadata),
  );
  res.status(201).json(db.prepare('SELECT * FROM observations WHERE id = ?').get(id));
});

router.get('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const observation = db.prepare('SELECT * FROM observations WHERE id = ?').get(req.params.id);
  if (!observation) {
    res.status(404).json({ error: 'Observation not found' });
    return;
  }
  const media = db.prepare(`
    SELECT * FROM media WHERE observation_id = ? ORDER BY captured_at ASC
  `).all(req.params.id);
  const telemetry = db.prepare(`
    SELECT * FROM telemetry WHERE observation_id = ? ORDER BY event_time ASC
  `).all(req.params.id);
  res.json({ observation, media, telemetry });
});

export default router;
