import { randomUUID } from 'crypto';
import { Router, Request, Response } from 'express';
import { getDb } from '../database';
import { reloadSchedules } from '../scheduler';
import { toSqliteBool } from '../utils/validation';

const router = Router();

const VALID_MODES = new Set(['duty_cycle', 'continuous']);
const MAX_INTERVAL_SECONDS = 86400 * 7;

interface ScheduleRow {
  id: string;
  actuator_id: string;
  name: string;
  enabled: number;
  mode: 'duty_cycle' | 'continuous';
  interval_seconds: number;
  on_seconds: number;
  grow_id: string | null;
  phase_id: string | null;
  priority: number;
  created_at: string;
  updated_at: string;
}

const JOINED_SCHEDULE_SELECT = `
  SELECT s.*, sen.name as actuator_name, g.name as grow_name, p.name as phase_name
  FROM actuator_schedules s
  JOIN sensors sen ON sen.id = s.actuator_id
  LEFT JOIN grows g ON g.id = s.grow_id
  LEFT JOIN protocol_phases p ON p.id = s.phase_id
`;

function asRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function normalizeOptionalId(raw: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Identifier must be a string or null' };
  }
  const trimmed = raw.trim();
  return { ok: true, value: trimmed.length > 0 ? trimmed : null };
}

function verifyActuatorExists(db: ReturnType<typeof getDb>, actuatorId: string): boolean {
  const row = db
    .prepare(`
      SELECT id FROM sensors
      WHERE id = ? AND type = 'actuator'
        AND command_topic IS NOT NULL AND trim(command_topic) != ''
    `)
    .get(actuatorId);
  return Boolean(row);
}

router.get('/', (req: Request, res: Response) => {
  const db = getDb();
  const { actuator_id } = req.query;

  let sql = JOINED_SCHEDULE_SELECT;
  const params: string[] = [];

  if (actuator_id !== undefined && actuator_id !== '') {
    if (typeof actuator_id !== 'string') {
      res.status(400).json({ error: 'Invalid actuator_id parameter' });
      return;
    }
    sql += ' WHERE s.actuator_id = ?';
    params.push(actuator_id);
  }

  sql += ' ORDER BY s.actuator_id, s.priority DESC, s.created_at';
  res.json(db.prepare(sql).all(...params));
});

router.get('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const row = db.prepare(`${JOINED_SCHEDULE_SELECT} WHERE s.id = ?`).get(req.params.id);
  if (!row) {
    res.status(404).json({ error: 'Schedule not found' });
    return;
  }
  res.json(row);
});

router.post('/', (req: Request, res: Response) => {
  const db = getDb();
  const body = asRecord(req.body);

  if (typeof body.actuator_id !== 'string' || body.actuator_id.trim().length === 0) {
    res.status(400).json({ error: 'actuator_id and name are required' });
    return;
  }
  if (typeof body.name !== 'string' || body.name.trim().length === 0) {
    res.status(400).json({ error: 'actuator_id and name are required' });
    return;
  }

  const actuatorId = body.actuator_id.trim();
  const name = body.name.trim();
  if (name.length > 200) {
    res.status(400).json({ error: 'name cannot exceed 200 characters' });
    return;
  }

  if (!verifyActuatorExists(db, actuatorId)) {
    res.status(400).json({
      error: 'actuator_id must reference an existing actuator with a configured command_topic',
    });
    return;
  }

  const mode = body.mode === undefined ? 'duty_cycle' : body.mode;
  if (typeof mode !== 'string' || !VALID_MODES.has(mode)) {
    res.status(400).json({ error: 'mode must be duty_cycle or continuous' });
    return;
  }

  const intervalSeconds = body.interval_seconds === undefined ? 30 : body.interval_seconds;
  if (
    typeof intervalSeconds !== 'number' ||
    !Number.isInteger(intervalSeconds) ||
    intervalSeconds < 1 ||
    intervalSeconds > MAX_INTERVAL_SECONDS
  ) {
    res.status(400).json({
      error: `interval_seconds must be an integer between 1 and ${MAX_INTERVAL_SECONDS}`,
    });
    return;
  }

  const onSeconds = body.on_seconds === undefined ? 5 : body.on_seconds;
  if (
    typeof onSeconds !== 'number' ||
    !Number.isInteger(onSeconds) ||
    onSeconds < 0 ||
    onSeconds > intervalSeconds
  ) {
    res.status(400).json({
      error: 'on_seconds must be an integer between 0 and interval_seconds',
    });
    return;
  }

  const priority = body.priority === undefined ? 0 : body.priority;
  if (
    typeof priority !== 'number' ||
    !Number.isInteger(priority) ||
    priority < -1000 ||
    priority > 1000
  ) {
    res.status(400).json({ error: 'priority must be an integer between -1000 and 1000' });
    return;
  }

  const growIdParsed = normalizeOptionalId(body.grow_id);
  if (!growIdParsed.ok) {
    res.status(400).json({ error: 'grow_id must be a string or null' });
    return;
  }
  const phaseIdParsed = normalizeOptionalId(body.phase_id);
  if (!phaseIdParsed.ok) {
    res.status(400).json({ error: 'phase_id must be a string or null' });
    return;
  }

  const growId = growIdParsed.value;
  const phaseId = phaseIdParsed.value;

  if (growId !== null) {
    const grow = db.prepare('SELECT id FROM grows WHERE id = ?').get(growId);
    if (!grow) {
      res.status(400).json({ error: 'Referenced grow_id does not exist' });
      return;
    }
  }
  if (phaseId !== null) {
    const phase = db
      .prepare('SELECT id, grow_id FROM protocol_phases WHERE id = ?')
      .get(phaseId) as { id: string; grow_id: string } | undefined;
    if (!phase) {
      res.status(400).json({ error: 'Referenced phase_id does not exist' });
      return;
    }
    if (growId !== null && phase.grow_id !== growId) {
      res.status(400).json({ error: 'phase_id does not belong to the specified grow_id' });
      return;
    }
  }

  const enabled = toSqliteBool(body.enabled, 1);
  const id = randomUUID();

  db.prepare(`
    INSERT INTO actuator_schedules (id, actuator_id, name, enabled, mode, interval_seconds, on_seconds, grow_id, phase_id, priority)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, actuatorId, name, enabled, mode, intervalSeconds, onSeconds, growId, phaseId, priority);

  reloadSchedules();

  const created = db.prepare(`${JOINED_SCHEDULE_SELECT} WHERE s.id = ?`).get(id);
  res.status(201).json(created);
});

router.put('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM actuator_schedules WHERE id = ?')
    .get(req.params.id) as ScheduleRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Schedule not found' });
    return;
  }

  const body = asRecord(req.body);

  let nextActuatorId = existing.actuator_id;
  if (body.actuator_id !== undefined) {
    if (typeof body.actuator_id !== 'string' || body.actuator_id.trim().length === 0) {
      res.status(400).json({ error: 'actuator_id must be a non-empty string' });
      return;
    }
    nextActuatorId = body.actuator_id.trim();
  }
  if (!verifyActuatorExists(db, nextActuatorId)) {
    res.status(400).json({
      error: 'actuator_id must reference an existing actuator with a configured command_topic',
    });
    return;
  }

  let nextName = existing.name;
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || body.name.trim().length === 0) {
      res.status(400).json({ error: 'name must be a non-empty string' });
      return;
    }
    if (body.name.trim().length > 200) {
      res.status(400).json({ error: 'name cannot exceed 200 characters' });
      return;
    }
    nextName = body.name.trim();
  }

  const nextEnabled: 0 | 1 =
    body.enabled !== undefined
      ? toSqliteBool(body.enabled, existing.enabled ? 1 : 0)
      : existing.enabled
        ? 1
        : 0;

  let nextMode: string = existing.mode;
  if (body.mode !== undefined) {
    if (typeof body.mode !== 'string' || !VALID_MODES.has(body.mode)) {
      res.status(400).json({ error: 'mode must be duty_cycle or continuous' });
      return;
    }
    nextMode = body.mode;
  }

  let nextInterval = existing.interval_seconds;
  if (body.interval_seconds !== undefined) {
    if (
      typeof body.interval_seconds !== 'number' ||
      !Number.isInteger(body.interval_seconds) ||
      body.interval_seconds < 1 ||
      body.interval_seconds > MAX_INTERVAL_SECONDS
    ) {
      res.status(400).json({
        error: `interval_seconds must be an integer between 1 and ${MAX_INTERVAL_SECONDS}`,
      });
      return;
    }
    nextInterval = body.interval_seconds;
  }

  let nextOnSeconds = existing.on_seconds;
  if (body.on_seconds !== undefined) {
    if (
      typeof body.on_seconds !== 'number' ||
      !Number.isInteger(body.on_seconds) ||
      body.on_seconds < 0
    ) {
      res.status(400).json({
        error: 'on_seconds must be an integer between 0 and interval_seconds',
      });
      return;
    }
    nextOnSeconds = body.on_seconds;
  }

  if (nextOnSeconds > nextInterval) {
    res.status(400).json({
      error: 'on_seconds must be an integer between 0 and interval_seconds',
    });
    return;
  }

  let nextPriority = existing.priority;
  if (body.priority !== undefined) {
    if (
      typeof body.priority !== 'number' ||
      !Number.isInteger(body.priority) ||
      body.priority < -1000 ||
      body.priority > 1000
    ) {
      res.status(400).json({ error: 'priority must be an integer between -1000 and 1000' });
      return;
    }
    nextPriority = body.priority;
  }

  let nextGrowId = existing.grow_id;
  if (body.grow_id !== undefined) {
    const parsed = normalizeOptionalId(body.grow_id);
    if (!parsed.ok) {
      res.status(400).json({ error: 'grow_id must be a string or null' });
      return;
    }
    nextGrowId = parsed.value;
  }

  let nextPhaseId = existing.phase_id;
  if (body.phase_id !== undefined) {
    const parsed = normalizeOptionalId(body.phase_id);
    if (!parsed.ok) {
      res.status(400).json({ error: 'phase_id must be a string or null' });
      return;
    }
    nextPhaseId = parsed.value;
  }

  if (nextGrowId !== null) {
    const grow = db.prepare('SELECT id FROM grows WHERE id = ?').get(nextGrowId);
    if (!grow) {
      res.status(400).json({ error: 'Referenced grow_id does not exist' });
      return;
    }
  }

  if (nextPhaseId !== null) {
    const phase = db
      .prepare('SELECT id, grow_id FROM protocol_phases WHERE id = ?')
      .get(nextPhaseId) as { id: string; grow_id: string } | undefined;
    if (!phase) {
      res.status(400).json({ error: 'Referenced phase_id does not exist' });
      return;
    }
    if (nextGrowId !== null && phase.grow_id !== nextGrowId) {
      res.status(400).json({ error: 'phase_id does not belong to the specified grow_id' });
      return;
    }
  }

  db.prepare(`
    UPDATE actuator_schedules SET
      actuator_id = ?,
      name = ?,
      enabled = ?,
      mode = ?,
      interval_seconds = ?,
      on_seconds = ?,
      grow_id = ?,
      phase_id = ?,
      priority = ?,
      updated_at = datetime('now')
    WHERE id = ?
  `).run(
    nextActuatorId,
    nextName,
    nextEnabled,
    nextMode,
    nextInterval,
    nextOnSeconds,
    nextGrowId,
    nextPhaseId,
    nextPriority,
    req.params.id,
  );

  reloadSchedules();

  const updated = db.prepare(`${JOINED_SCHEDULE_SELECT} WHERE s.id = ?`).get(req.params.id);
  res.json(updated);
});

router.delete('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const result = db.prepare('DELETE FROM actuator_schedules WHERE id = ?').run(req.params.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Schedule not found' });
    return;
  }
  reloadSchedules();
  res.status(204).send();
});

router.post('/:id/toggle', (req: Request, res: Response) => {
  const db = getDb();
  const row = db
    .prepare('SELECT enabled FROM actuator_schedules WHERE id = ?')
    .get(req.params.id) as { enabled: number } | undefined;
  if (!row) {
    res.status(404).json({ error: 'Schedule not found' });
    return;
  }

  const newEnabled = row.enabled ? 0 : 1;
  db.prepare(
    "UPDATE actuator_schedules SET enabled = ?, updated_at = datetime('now') WHERE id = ?",
  ).run(newEnabled, req.params.id);

  reloadSchedules();
  res.json({ id: req.params.id, enabled: newEnabled });
});

export default router;
