import { randomUUID } from 'crypto';
import { Router, Request, Response } from 'express';
import { getDb } from '../database';
import { normalizeSqliteTimestamp, nowSqlite } from '../utils/time';
import { parseLimit, validateTelemetryHours } from '../utils/validation';

const router = Router();

const VALID_TIMEPOINT_TYPES = new Set([
  'observation',
  'measurement',
  'task',
  'photo',
  'feeding',
  'harvest',
]);
const VALID_TIMEPOINT_STATUSES = new Set(['pending', 'completed', 'skipped', 'overdue']);
const VALID_FIELD_TYPES = new Set(['text', 'number', 'boolean', 'photo']);
const MAX_DATA_BATCH_SIZE = 100;
const MAX_JSON_BYTES = 64 * 1024;
const MAX_REQUIRED_CHECKS = 100;
const MAX_TIMEPOINT_MEDIA = 200;

interface TimepointRow {
  id: string;
  grow_id: string;
  phase_id: string | null;
  template_id: string | null;
  scheduled_at: string;
  completed_at: string | null;
  title: string;
  description: string | null;
  type: string;
  required_checks: string;
  status: string;
  camera_id: string | null;
  ai_config: string | null;
  created_at: string;
}

interface SanitizedAiConfig {
  enabled: boolean;
  prompt?: string;
  temperature?: number;
  include_visual?: boolean;
  telemetry_hours?: number[];
  notify?: boolean;
}

interface ValidatedDataEntry {
  field_name: string;
  field_type: string;
  value_text: string | null;
  value_number: number | null;
  unit: string | null;
}

type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function asRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function parseRequiredChecksInput(raw: unknown): ParseResult<string> {
  if (raw === null) {
    return { ok: true, value: '[]' };
  }
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'required_checks must be a valid JSON array' };
    }
  }
  if (!Array.isArray(candidate)) {
    return { ok: false, error: 'required_checks must be an array' };
  }
  if (candidate.length > MAX_REQUIRED_CHECKS) {
    return { ok: false, error: `required_checks cannot exceed ${MAX_REQUIRED_CHECKS} items` };
  }
  const serialized = JSON.stringify(candidate);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_JSON_BYTES) {
    return { ok: false, error: 'required_checks exceeds maximum allowed size' };
  }
  return { ok: true, value: serialized };
}

function parseAiConfigInput(raw: unknown): ParseResult<string | null> {
  if (raw === null || raw === '') {
    return { ok: true, value: null };
  }
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'ai_config must be a valid JSON object' };
    }
  }
  if (candidate === null) {
    return { ok: true, value: null };
  }
  if (typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { ok: false, error: 'ai_config must be a JSON object' };
  }

  const obj = candidate as Record<string, unknown>;
  if (obj.enabled !== undefined && typeof obj.enabled !== 'boolean') {
    return { ok: false, error: 'ai_config.enabled must be a boolean' };
  }
  if (obj.prompt !== undefined && obj.prompt !== null) {
    if (typeof obj.prompt !== 'string' || obj.prompt.length > 4000) {
      return { ok: false, error: 'ai_config.prompt must be a string up to 4000 characters' };
    }
  }
  if (obj.temperature !== undefined && obj.temperature !== null) {
    if (
      typeof obj.temperature !== 'number' ||
      !Number.isFinite(obj.temperature) ||
      obj.temperature < 0 ||
      obj.temperature > 2
    ) {
      return { ok: false, error: 'ai_config.temperature must be a number between 0 and 2' };
    }
  }
  if (obj.include_visual !== undefined && typeof obj.include_visual !== 'boolean') {
    return { ok: false, error: 'ai_config.include_visual must be a boolean' };
  }
  if (obj.notify !== undefined && typeof obj.notify !== 'boolean') {
    return { ok: false, error: 'ai_config.notify must be a boolean' };
  }

  const sanitized: SanitizedAiConfig = {
    enabled: obj.enabled !== undefined ? obj.enabled : true,
  };
  if (typeof obj.prompt === 'string') {
    sanitized.prompt = obj.prompt;
  }
  if (typeof obj.temperature === 'number') {
    sanitized.temperature = obj.temperature;
  }
  if (typeof obj.include_visual === 'boolean') {
    sanitized.include_visual = obj.include_visual;
  }
  if (typeof obj.notify === 'boolean') {
    sanitized.notify = obj.notify;
  }
  if (obj.telemetry_hours !== undefined) {
    sanitized.telemetry_hours = validateTelemetryHours(obj.telemetry_hours);
  }

  const serialized = JSON.stringify(sanitized);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_JSON_BYTES) {
    return { ok: false, error: 'ai_config exceeds maximum allowed size' };
  }
  return { ok: true, value: serialized };
}

router.get('/', (req: Request, res: Response) => {
  const db = getDb();
  const { grow_id, phase_id, status, from, to, limit } = req.query;

  let query =
    'SELECT t.*, g.name as grow_name FROM timepoints t LEFT JOIN grows g ON g.id = t.grow_id WHERE 1=1';
  const params: (string | number)[] = [];

  if (grow_id !== undefined && grow_id !== '') {
    if (typeof grow_id !== 'string') {
      res.status(400).json({ error: 'Invalid grow_id parameter' });
      return;
    }
    query += ' AND t.grow_id = ?';
    params.push(grow_id);
  }

  if (phase_id !== undefined && phase_id !== '') {
    if (typeof phase_id !== 'string') {
      res.status(400).json({ error: 'Invalid phase_id parameter' });
      return;
    }
    query += ' AND t.phase_id = ?';
    params.push(phase_id);
  }

  if (status !== undefined && status !== '') {
    if (typeof status !== 'string') {
      res.status(400).json({ error: 'Invalid status parameter' });
      return;
    }
    query += ' AND t.status = ?';
    params.push(status);
  }

  if (from !== undefined && from !== '') {
    const normFrom = normalizeSqliteTimestamp(from);
    if (!normFrom) {
      res.status(400).json({ error: 'Invalid "from" timestamp' });
      return;
    }
    query += ' AND t.scheduled_at >= ?';
    params.push(normFrom);
  }

  if (to !== undefined && to !== '') {
    const normTo = normalizeSqliteTimestamp(to);
    if (!normTo) {
      res.status(400).json({ error: 'Invalid "to" timestamp' });
      return;
    }
    query += ' AND t.scheduled_at <= ?';
    params.push(normTo);
  }

  const parsedLimit = parseLimit(limit, 500, 2000);
  query += ' ORDER BY t.scheduled_at ASC LIMIT ?';
  params.push(parsedLimit);

  const rows = db.prepare(query).all(...params);
  res.json(rows);
});

router.post('/', (req: Request, res: Response) => {
  const db = getDb();
  const body = asRecord(req.body);

  if (typeof body.grow_id !== 'string' || body.grow_id.trim().length === 0) {
    res.status(400).json({ error: 'grow_id is required' });
    return;
  }
  const growId = body.grow_id.trim();
  const growExists = db.prepare('SELECT id FROM grows WHERE id = ?').get(growId);
  if (!growExists) {
    res.status(400).json({ error: 'Referenced grow_id does not exist' });
    return;
  }

  if (typeof body.title !== 'string' || body.title.trim().length === 0) {
    res.status(400).json({ error: 'title is required' });
    return;
  }

  const scheduledAt = normalizeSqliteTimestamp(body.scheduled_at);
  if (!scheduledAt) {
    res.status(400).json({ error: 'scheduled_at must be a valid timestamp' });
    return;
  }

  const type = body.type === undefined ? 'observation' : body.type;
  if (typeof type !== 'string' || !VALID_TIMEPOINT_TYPES.has(type)) {
    res.status(400).json({
      error: 'type must be one of observation, measurement, task, photo, feeding, or harvest',
    });
    return;
  }

  let description: string | null = null;
  if (body.description !== undefined && body.description !== null && body.description !== '') {
    if (typeof body.description !== 'string' || body.description.length > 4000) {
      res.status(400).json({ error: 'description must be a string up to 4000 characters' });
      return;
    }
    description = body.description;
  }

  let phaseId: string | null = null;
  if (body.phase_id !== undefined && body.phase_id !== null && body.phase_id !== '') {
    if (typeof body.phase_id !== 'string') {
      res.status(400).json({ error: 'phase_id must be a string' });
      return;
    }
    const phase = db
      .prepare('SELECT id FROM protocol_phases WHERE id = ? AND grow_id = ?')
      .get(body.phase_id.trim(), growId);
    if (!phase) {
      res.status(400).json({ error: 'Referenced phase_id does not exist for this grow' });
      return;
    }
    phaseId = body.phase_id.trim();
  }

  let templateId: string | null = null;
  if (body.template_id !== undefined && body.template_id !== null && body.template_id !== '') {
    if (typeof body.template_id !== 'string') {
      res.status(400).json({ error: 'template_id must be a string' });
      return;
    }
    const tpl = db
      .prepare('SELECT id FROM timepoint_templates WHERE id = ?')
      .get(body.template_id.trim());
    if (!tpl) {
      res.status(400).json({ error: 'Referenced template_id does not exist' });
      return;
    }
    templateId = body.template_id.trim();
  }

  let cameraId: string | null = null;
  if (body.camera_id !== undefined && body.camera_id !== null && body.camera_id !== '') {
    if (typeof body.camera_id !== 'string') {
      res.status(400).json({ error: 'camera_id must be a string' });
      return;
    }
    const cam = db.prepare('SELECT id FROM cameras WHERE id = ?').get(body.camera_id.trim());
    if (!cam) {
      res.status(400).json({ error: 'Referenced camera_id does not exist' });
      return;
    }
    cameraId = body.camera_id.trim();
  }

  const checksResult =
    body.required_checks === undefined
      ? ({ ok: true, value: '[]' } as ParseResult<string>)
      : parseRequiredChecksInput(body.required_checks);
  if (!checksResult.ok) {
    res.status(400).json({ error: checksResult.error });
    return;
  }

  const aiConfigResult =
    body.ai_config === undefined
      ? ({ ok: true, value: null } as ParseResult<string | null>)
      : parseAiConfigInput(body.ai_config);
  if (!aiConfigResult.ok) {
    res.status(400).json({ error: aiConfigResult.error });
    return;
  }

  const id = randomUUID();
  db.prepare(`
    INSERT INTO timepoints (
      id, grow_id, phase_id, template_id, scheduled_at, title, description,
      type, required_checks, camera_id, ai_config
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    growId,
    phaseId,
    templateId,
    scheduledAt,
    body.title.trim(),
    description,
    type,
    checksResult.value,
    cameraId,
    aiConfigResult.value,
  );

  const tp = db.prepare('SELECT * FROM timepoints WHERE id = ?').get(id);
  res.status(201).json(tp);
});

router.get('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const tp = db.prepare('SELECT * FROM timepoints WHERE id = ?').get(req.params.id) as
    | TimepointRow
    | undefined;
  if (!tp) {
    res.status(404).json({ error: 'Timepoint not found' });
    return;
  }

  const data = db
    .prepare('SELECT * FROM timepoint_data WHERE timepoint_id = ? ORDER BY created_at ASC')
    .all(req.params.id);
  const media = db
    .prepare('SELECT * FROM media WHERE timepoint_id = ? ORDER BY captured_at DESC LIMIT ?')
    .all(req.params.id, MAX_TIMEPOINT_MEDIA);

  res.json({ ...tp, data, media });
});

router.put('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM timepoints WHERE id = ?').get(req.params.id) as
    | TimepointRow
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Timepoint not found' });
    return;
  }

  const body = asRecord(req.body);

  let nextScheduledAt = existing.scheduled_at;
  if (body.scheduled_at !== undefined) {
    const normalized = normalizeSqliteTimestamp(body.scheduled_at);
    if (!normalized) {
      res.status(400).json({ error: 'scheduled_at must be a valid timestamp' });
      return;
    }
    nextScheduledAt = normalized;
  }

  let nextTitle = existing.title;
  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || body.title.trim().length === 0) {
      res.status(400).json({ error: 'title must be a non-empty string' });
      return;
    }
    nextTitle = body.title.trim();
  }

  let nextDescription = existing.description;
  if (body.description !== undefined) {
    if (body.description === null || body.description === '') {
      nextDescription = null;
    } else if (typeof body.description !== 'string' || body.description.length > 4000) {
      res.status(400).json({ error: 'description must be a string up to 4000 characters' });
      return;
    } else {
      nextDescription = body.description;
    }
  }

  let nextType = existing.type;
  if (body.type !== undefined) {
    if (typeof body.type !== 'string' || !VALID_TIMEPOINT_TYPES.has(body.type)) {
      res.status(400).json({
        error: 'type must be one of observation, measurement, task, photo, feeding, or harvest',
      });
      return;
    }
    nextType = body.type;
  }

  let nextStatus = existing.status;
  if (body.status !== undefined) {
    if (typeof body.status !== 'string' || !VALID_TIMEPOINT_STATUSES.has(body.status)) {
      res.status(400).json({
        error: 'status must be one of pending, completed, skipped, or overdue',
      });
      return;
    }
    nextStatus = body.status;
  }

  let nextCameraId = existing.camera_id;
  if (body.camera_id !== undefined) {
    if (body.camera_id === null || body.camera_id === '') {
      nextCameraId = null;
    } else if (typeof body.camera_id !== 'string') {
      res.status(400).json({ error: 'camera_id must be a string' });
      return;
    } else {
      const cam = db.prepare('SELECT id FROM cameras WHERE id = ?').get(body.camera_id.trim());
      if (!cam) {
        res.status(400).json({ error: 'Referenced camera_id does not exist' });
        return;
      }
      nextCameraId = body.camera_id.trim();
    }
  }

  let nextRequiredChecks = existing.required_checks;
  if (body.required_checks !== undefined) {
    const parsed = parseRequiredChecksInput(body.required_checks);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    nextRequiredChecks = parsed.value;
  }

  let nextAiConfig = existing.ai_config;
  if (body.ai_config !== undefined) {
    const parsed = parseAiConfigInput(body.ai_config);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    nextAiConfig = parsed.value;
  }

  const nextCompletedAt =
    nextStatus === 'completed' ? existing.completed_at ?? nowSqlite() : null;

  db.prepare(`
    UPDATE timepoints
    SET scheduled_at = ?, title = ?, description = ?, type = ?, status = ?,
      camera_id = ?, ai_config = ?, required_checks = ?, completed_at = ?
    WHERE id = ?
  `).run(
    nextScheduledAt,
    nextTitle,
    nextDescription,
    nextType,
    nextStatus,
    nextCameraId,
    nextAiConfig,
    nextRequiredChecks,
    nextCompletedAt,
    req.params.id,
  );

  const tp = db.prepare('SELECT * FROM timepoints WHERE id = ?').get(req.params.id);
  res.json(tp);
});

router.delete('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const result = db.prepare('DELETE FROM timepoints WHERE id = ?').run(req.params.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Timepoint not found' });
    return;
  }
  res.status(204).send();
});

router.post('/:id/data', (req: Request, res: Response) => {
  const db = getDb();
  const exists = db.prepare('SELECT id FROM timepoints WHERE id = ?').get(req.params.id);
  if (!exists) {
    res.status(404).json({ error: 'Timepoint not found' });
    return;
  }

  let rawEntries: unknown[];
  if (Array.isArray(req.body)) {
    rawEntries = req.body;
  } else if (req.body && typeof req.body === 'object') {
    const obj = req.body as Record<string, unknown>;
    if (Array.isArray(obj.entries)) {
      rawEntries = obj.entries;
    } else {
      rawEntries = [obj];
    }
  } else {
    res.status(400).json({
      error: 'Request body must be an entry object, an array of entries, or { entries: [...] }',
    });
    return;
  }

  if (rawEntries.length === 0) {
    res.status(400).json({ error: 'At least one data entry is required' });
    return;
  }

  if (rawEntries.length > MAX_DATA_BATCH_SIZE) {
    res.status(400).json({ error: `Batch size cannot exceed ${MAX_DATA_BATCH_SIZE} entries` });
    return;
  }

  const validated: ValidatedDataEntry[] = [];
  for (let i = 0; i < rawEntries.length; i++) {
    const raw = rawEntries[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      res.status(400).json({ error: `Entry at index ${i} must be an object` });
      return;
    }
    const entry = raw as Record<string, unknown>;

    if (typeof entry.field_name !== 'string' || entry.field_name.trim().length === 0) {
      res.status(400).json({ error: `Entry at index ${i} requires a non-empty field_name` });
      return;
    }
    const fieldName = entry.field_name.trim();
    if (fieldName.length > 200) {
      res.status(400).json({ error: `Entry at index ${i} field_name exceeds 200 characters` });
      return;
    }

    const fieldType = entry.field_type === undefined ? 'text' : entry.field_type;
    if (typeof fieldType !== 'string' || !VALID_FIELD_TYPES.has(fieldType)) {
      res.status(400).json({
        error: `Entry at index ${i} field_type must be one of text, number, boolean, or photo`,
      });
      return;
    }

    let valueText: string | null = null;
    if (entry.value_text !== undefined && entry.value_text !== null) {
      if (typeof entry.value_text === 'string') {
        valueText = entry.value_text === '' ? null : entry.value_text;
      } else if (typeof entry.value_text === 'boolean' || typeof entry.value_text === 'number') {
        valueText = String(entry.value_text);
      } else {
        res.status(400).json({ error: `Entry at index ${i} has invalid value_text` });
        return;
      }
    }

    let valueNumber: number | null = null;
    if (
      entry.value_number !== undefined &&
      entry.value_number !== null &&
      entry.value_number !== ''
    ) {
      if (typeof entry.value_number !== 'number' || !Number.isFinite(entry.value_number)) {
        res.status(400).json({ error: `Entry at index ${i} value_number must be a finite number` });
        return;
      }
      valueNumber = entry.value_number;
    }

    let unit: string | null = null;
    if (entry.unit !== undefined && entry.unit !== null && entry.unit !== '') {
      if (typeof entry.unit !== 'string' || entry.unit.length > 64) {
        res.status(400).json({ error: `Entry at index ${i} unit must be a string up to 64 characters` });
        return;
      }
      unit = entry.unit.trim() || null;
    }

    validated.push({
      field_name: fieldName,
      field_type: fieldType,
      value_text: valueText,
      value_number: valueNumber,
      unit,
    });
  }

  const insert = db.prepare(`
    INSERT INTO timepoint_data (id, timepoint_id, field_name, field_type, value_text, value_number, unit)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const selectById = db.prepare('SELECT * FROM timepoint_data WHERE id = ?');

  const results = db.transaction(() => {
    const inserted: unknown[] = [];
    for (const entry of validated) {
      const id = randomUUID();
      insert.run(
        id,
        req.params.id,
        entry.field_name,
        entry.field_type,
        entry.value_text,
        entry.value_number,
        entry.unit,
      );
      inserted.push(selectById.get(id));
    }
    return inserted;
  })();

  res.status(201).json(results);
});

export default router;
