import { Router, Request, Response } from 'express';
import { getDb } from '../database';
import { normalizeSqliteTimestamp } from '../utils/time';
import { parseLimit, safeJsonParse } from '../utils/validation';

const router = Router();

const VALID_RESOLUTIONS = new Set(['raw', 'minute', 'hour', 'day']);

interface SensorRow {
  id: string;
  name: string;
  type: 'sensor' | 'actuator';
  data_type: string;
  unit: string | null;
  icon: string | null;
  topic: string;
  command_topic: string | null;
  gauge_config: string | null;
  discovered_at: string;
  last_seen: string;
}

interface SensorWithLatestRow extends SensorRow {
  last_value: number | null;
  last_value_text: string | null;
  last_reading: string | null;
}

router.get('/', (_req: Request, res: Response) => {
  const db = getDb();
  const sensors = db
    .prepare(`
      SELECT s.*,
        t.value AS last_value,
        t.value_text AS last_value_text,
        t.timestamp AS last_reading
      FROM sensors s
      LEFT JOIN telemetry t ON t.id = (
        SELECT id FROM telemetry
        WHERE sensor_id = s.id
        ORDER BY timestamp DESC, id DESC
        LIMIT 1
      )
      ORDER BY s.type, s.name
    `)
    .all() as SensorWithLatestRow[];

  const parsed = sensors.map((s) => ({
    ...s,
    gauge_config: safeJsonParse<unknown>(s.gauge_config, null),
  }));

  res.json(parsed);
});

router.get('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const sensor = db.prepare('SELECT * FROM sensors WHERE id = ?').get(req.params.id) as
    | SensorRow
    | undefined;
  if (!sensor) {
    res.status(404).json({ error: 'Sensor not found' });
    return;
  }

  res.json({
    ...sensor,
    gauge_config: safeJsonParse<unknown>(sensor.gauge_config, null),
  });
});

router.get('/:id/telemetry', (req: Request, res: Response) => {
  const db = getDb();
  const { from, to, limit, resolution } = req.query;

  let resolvedRes = 'raw';
  if (resolution !== undefined && resolution !== '') {
    if (typeof resolution !== 'string' || !VALID_RESOLUTIONS.has(resolution)) {
      res.status(400).json({ error: 'Invalid resolution; expected raw, minute, hour, or day' });
      return;
    }
    resolvedRes = resolution;
  }

  let normFrom: string | null = null;
  if (from !== undefined && from !== '') {
    normFrom = normalizeSqliteTimestamp(from);
    if (!normFrom) {
      res.status(400).json({ error: 'Invalid "from" timestamp' });
      return;
    }
  }

  let normTo: string | null = null;
  if (to !== undefined && to !== '') {
    normTo = normalizeSqliteTimestamp(to);
    if (!normTo) {
      res.status(400).json({ error: 'Invalid "to" timestamp' });
      return;
    }
  }

  const parsedLimit = parseLimit(limit, 1000, 10000);
  const params: (string | number)[] = [req.params.id];
  if (normFrom) params.push(normFrom);
  if (normTo) params.push(normTo);
  params.push(parsedLimit);

  const whereFrom = normFrom ? ' AND timestamp >= ?' : '';
  const whereTo = normTo ? ' AND timestamp <= ?' : '';

  let query: string;
  if (resolvedRes === 'minute') {
    query = `
      SELECT AVG(value) as value, MIN(value) as value_min, MAX(value) as value_max,
        strftime('%Y-%m-%dT%H:%M:00Z', timestamp) as timestamp
      FROM telemetry WHERE sensor_id = ?${whereFrom}${whereTo}
      GROUP BY strftime('%Y-%m-%dT%H:%M', timestamp)
      ORDER BY timestamp DESC LIMIT ?
    `;
  } else if (resolvedRes === 'hour') {
    query = `
      SELECT AVG(value) as value, MIN(value) as value_min, MAX(value) as value_max,
        strftime('%Y-%m-%dT%H:00:00Z', timestamp) as timestamp
      FROM telemetry WHERE sensor_id = ?${whereFrom}${whereTo}
      GROUP BY strftime('%Y-%m-%dT%H', timestamp)
      ORDER BY timestamp DESC LIMIT ?
    `;
  } else if (resolvedRes === 'day') {
    query = `
      SELECT AVG(value) as value, MIN(value) as value_min, MAX(value) as value_max,
        strftime('%Y-%m-%dT00:00:00Z', timestamp) as timestamp
      FROM telemetry WHERE sensor_id = ?${whereFrom}${whereTo}
      GROUP BY strftime('%Y-%m-%d', timestamp)
      ORDER BY timestamp DESC LIMIT ?
    `;
  } else {
    query = `
      SELECT value, value_text, timestamp
      FROM telemetry WHERE sensor_id = ?${whereFrom}${whereTo}
      ORDER BY timestamp DESC, id DESC LIMIT ?
    `;
  }

  const rows = db.prepare(query).all(...params);
  rows.reverse();
  res.json(rows);
});

export default router;
