import { randomUUID } from 'crypto';
import { Router, Request, Response } from 'express';
import { getDb } from '../database';
import { invalidateActiveGrowCache } from '../mqtt';
import { reloadSchedules } from '../scheduler';
import { formatSqliteUtc, parseUtcTimestamp } from '../utils/time';
import { safeJsonParse, validateCheckTimes, validateTelemetryHours } from '../utils/validation';

const router = Router();

const VALID_GROW_STATUSES = new Set(['planning', 'active', 'completed', 'archived']);
const VALID_TIMEPOINT_TYPES = new Set([
  'observation',
  'measurement',
  'task',
  'photo',
  'feeding',
  'harvest',
]);
const MAX_PHASE_SPAN_DAYS = 365;
const MAX_GENERATED_TIMEPOINTS = 2000;
const MAX_GROW_MEDIA = 200;
const MAX_JSON_BYTES = 64 * 1024;
const MAX_REQUIRED_CHECKS = 100;

interface GrowRow {
  id: string;
  name: string;
  description: string | null;
  strain: string | null;
  grow_medium: string | null;
  start_date: string;
  end_date: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

interface PhaseRow {
  id: string;
  grow_id: string;
  name: string;
  description: string | null;
  order_index: number;
  start_day: number;
  end_day: number | null;
  target_values: string | null;
  check_cadence_hours: number;
  check_times: string;
  created_at: string;
}

interface TemplateRow {
  id: string;
  phase_id: string;
  title: string;
  type: string;
  description: string | null;
  required_checks: string;
  order_index: number;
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

type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function asRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function parseOptionalString(raw: unknown, field: string, maxLen = 2000): ParseResult<string | null> {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: `${field} must be a string` };
  }
  if (raw.length > maxLen) {
    return { ok: false, error: `${field} exceeds maximum length of ${maxLen}` };
  }
  return { ok: true, value: raw };
}

function parseCheckTimesInput(raw: unknown): ParseResult<string> {
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'check_times must be a valid JSON array of HH:MM strings' };
    }
  }
  const valid = validateCheckTimes(candidate);
  if (!valid) {
    return {
      ok: false,
      error: 'check_times must be a non-empty array of valid HH:MM strings (max 48)',
    };
  }
  return { ok: true, value: JSON.stringify(valid) };
}

function parseTargetValuesInput(raw: unknown): ParseResult<string | null> {
  if (raw === null || raw === '') {
    return { ok: true, value: null };
  }
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'target_values must be valid JSON' };
    }
  }
  if (candidate === null) {
    return { ok: true, value: null };
  }
  if (typeof candidate !== 'object') {
    return { ok: false, error: 'target_values must be a JSON object or array' };
  }
  const serialized = JSON.stringify(candidate);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_JSON_BYTES) {
    return { ok: false, error: 'target_values exceeds maximum allowed size' };
  }
  return { ok: true, value: serialized };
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

router.get('/', (_req: Request, res: Response) => {
  const db = getDb();
  const grows = db
    .prepare(`
      SELECT g.*,
        (SELECT COUNT(*) FROM timepoints WHERE grow_id = g.id) as timepoint_count,
        (SELECT COUNT(*) FROM timepoints WHERE grow_id = g.id AND status = 'completed') as completed_timepoints,
        (SELECT COUNT(*) FROM protocol_phases WHERE grow_id = g.id) as phase_count
      FROM grows g ORDER BY g.created_at DESC
    `)
    .all();
  res.json(grows);
});

router.post('/', (req: Request, res: Response) => {
  const db = getDb();
  const body = asRecord(req.body);

  if (typeof body.name !== 'string' || body.name.trim().length === 0) {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  if (typeof body.start_date !== 'string' || !Number.isFinite(parseUtcTimestamp(body.start_date))) {
    res.status(400).json({ error: 'start_date must be a valid date or timestamp' });
    return;
  }

  const status = body.status === undefined ? 'active' : body.status;
  if (typeof status !== 'string' || !VALID_GROW_STATUSES.has(status)) {
    res.status(400).json({
      error: 'status must be one of planning, active, completed, or archived',
    });
    return;
  }

  const desc = parseOptionalString(body.description, 'description', 4000);
  if (!desc.ok) {
    res.status(400).json({ error: desc.error });
    return;
  }
  const strain = parseOptionalString(body.strain, 'strain', 200);
  if (!strain.ok) {
    res.status(400).json({ error: strain.error });
    return;
  }
  const medium = parseOptionalString(body.grow_medium, 'grow_medium', 100);
  if (!medium.ok) {
    res.status(400).json({ error: medium.error });
    return;
  }

  const id = randomUUID();
  db.prepare(`
    INSERT INTO grows (id, name, description, strain, grow_medium, start_date, status)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    body.name.trim(),
    desc.value,
    strain.value,
    medium.value || 'aeroponic',
    body.start_date.trim(),
    status,
  );

  invalidateActiveGrowCache();
  reloadSchedules();

  const grow = db.prepare('SELECT * FROM grows WHERE id = ?').get(id);
  res.status(201).json(grow);
});

router.get('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const grow = db.prepare('SELECT * FROM grows WHERE id = ?').get(req.params.id) as
    | GrowRow
    | undefined;
  if (!grow) {
    res.status(404).json({ error: 'Grow not found' });
    return;
  }

  const phases = db
    .prepare('SELECT * FROM protocol_phases WHERE grow_id = ? ORDER BY order_index')
    .all(req.params.id);

  const templates = db
    .prepare(`
      SELECT tt.* FROM timepoint_templates tt
      JOIN protocol_phases pp ON tt.phase_id = pp.id
      WHERE pp.grow_id = ? ORDER BY pp.order_index, tt.order_index
    `)
    .all(req.params.id);

  const timepoints = db
    .prepare('SELECT * FROM timepoints WHERE grow_id = ? ORDER BY scheduled_at')
    .all(req.params.id);

  const media = db
    .prepare('SELECT * FROM media WHERE grow_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(req.params.id, MAX_GROW_MEDIA);

  res.json({ ...grow, phases, templates, timepoints, media });
});

router.put('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM grows WHERE id = ?').get(req.params.id) as
    | GrowRow
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Grow not found' });
    return;
  }

  const body = asRecord(req.body);

  let nextName = existing.name;
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || body.name.trim().length === 0) {
      res.status(400).json({ error: 'name must be a non-empty string' });
      return;
    }
    nextName = body.name.trim();
  }

  let nextDescription = existing.description;
  if (body.description !== undefined) {
    const parsed = parseOptionalString(body.description, 'description', 4000);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    nextDescription = parsed.value;
  }

  let nextStrain = existing.strain;
  if (body.strain !== undefined) {
    const parsed = parseOptionalString(body.strain, 'strain', 200);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    nextStrain = parsed.value;
  }

  let nextMedium = existing.grow_medium;
  if (body.grow_medium !== undefined) {
    const parsed = parseOptionalString(body.grow_medium, 'grow_medium', 100);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    nextMedium = parsed.value;
  }

  let nextStartDate = existing.start_date;
  if (body.start_date !== undefined) {
    if (
      typeof body.start_date !== 'string' ||
      !Number.isFinite(parseUtcTimestamp(body.start_date))
    ) {
      res.status(400).json({ error: 'start_date must be a valid date or timestamp' });
      return;
    }
    nextStartDate = body.start_date.trim();
  }

  let nextEndDate = existing.end_date;
  if (body.end_date !== undefined) {
    if (body.end_date === null || body.end_date === '') {
      nextEndDate = null;
    } else if (
      typeof body.end_date !== 'string' ||
      !Number.isFinite(parseUtcTimestamp(body.end_date))
    ) {
      res.status(400).json({ error: 'end_date must be a valid date or timestamp' });
      return;
    } else {
      nextEndDate = body.end_date.trim();
    }
  }

  let nextStatus = existing.status;
  if (body.status !== undefined) {
    if (typeof body.status !== 'string' || !VALID_GROW_STATUSES.has(body.status)) {
      res.status(400).json({
        error: 'status must be one of planning, active, completed, or archived',
      });
      return;
    }
    nextStatus = body.status;
  }

  const result = db
    .prepare(`
      UPDATE grows SET name = ?, description = ?, strain = ?, grow_medium = ?,
        start_date = ?, end_date = ?, status = ?, updated_at = datetime('now')
      WHERE id = ?
    `)
    .run(
      nextName,
      nextDescription,
      nextStrain,
      nextMedium,
      nextStartDate,
      nextEndDate,
      nextStatus,
      req.params.id,
    );

  if (result.changes === 0) {
    res.status(404).json({ error: 'Grow not found' });
    return;
  }

  invalidateActiveGrowCache();
  reloadSchedules();

  const grow = db.prepare('SELECT * FROM grows WHERE id = ?').get(req.params.id);
  res.json(grow);
});

router.delete('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const result = db.prepare('DELETE FROM grows WHERE id = ?').run(req.params.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Grow not found' });
    return;
  }
  invalidateActiveGrowCache();
  reloadSchedules();
  res.status(204).send();
});

// --- Protocol Phases ---

router.post('/:id/phases', (req: Request, res: Response) => {
  const db = getDb();
  const grow = db.prepare('SELECT id FROM grows WHERE id = ?').get(req.params.id);
  if (!grow) {
    res.status(404).json({ error: 'Grow not found' });
    return;
  }

  const body = asRecord(req.body);
  if (typeof body.name !== 'string' || body.name.trim().length === 0) {
    res.status(400).json({ error: 'name is required' });
    return;
  }

  const startDay = body.start_day;
  if (typeof startDay !== 'number' || !Number.isInteger(startDay) || startDay < 0) {
    res.status(400).json({ error: 'start_day must be an integer >= 0' });
    return;
  }

  let endDay: number | null = null;
  if (body.end_day !== undefined && body.end_day !== null && body.end_day !== '') {
    if (
      typeof body.end_day !== 'number' ||
      !Number.isInteger(body.end_day) ||
      body.end_day < startDay
    ) {
      res.status(400).json({ error: 'end_day must be null or an integer >= start_day' });
      return;
    }
    endDay = body.end_day;
  }

  let orderIndex = 0;
  if (body.order_index !== undefined && body.order_index !== null) {
    if (
      typeof body.order_index !== 'number' ||
      !Number.isInteger(body.order_index) ||
      body.order_index < 0
    ) {
      res.status(400).json({ error: 'order_index must be an integer >= 0' });
      return;
    }
    orderIndex = body.order_index;
  }

  let cadenceHours = 24;
  if (body.check_cadence_hours !== undefined && body.check_cadence_hours !== null) {
    if (
      typeof body.check_cadence_hours !== 'number' ||
      !Number.isFinite(body.check_cadence_hours) ||
      body.check_cadence_hours <= 0 ||
      body.check_cadence_hours > 8760
    ) {
      res.status(400).json({ error: 'check_cadence_hours must be a positive number <= 8760' });
      return;
    }
    cadenceHours = body.check_cadence_hours;
  }

  const desc = parseOptionalString(body.description, 'description', 4000);
  if (!desc.ok) {
    res.status(400).json({ error: desc.error });
    return;
  }

  const checkTimesResult =
    body.check_times === undefined
      ? ({ ok: true, value: JSON.stringify(['09:00']) } as ParseResult<string>)
      : parseCheckTimesInput(body.check_times);
  if (!checkTimesResult.ok) {
    res.status(400).json({ error: checkTimesResult.error });
    return;
  }

  const targetValuesResult =
    body.target_values === undefined
      ? ({ ok: true, value: null } as ParseResult<string | null>)
      : parseTargetValuesInput(body.target_values);
  if (!targetValuesResult.ok) {
    res.status(400).json({ error: targetValuesResult.error });
    return;
  }

  const id = randomUUID();
  db.prepare(`
    INSERT INTO protocol_phases (id, grow_id, name, description, order_index, start_day, end_day, target_values, check_cadence_hours, check_times)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    req.params.id,
    body.name.trim(),
    desc.value,
    orderIndex,
    startDay,
    endDay,
    targetValuesResult.value,
    cadenceHours,
    checkTimesResult.value,
  );

  reloadSchedules();

  const phase = db
    .prepare('SELECT * FROM protocol_phases WHERE id = ? AND grow_id = ?')
    .get(id, req.params.id);
  res.status(201).json(phase);
});

router.put('/:growId/phases/:phaseId', (req: Request, res: Response) => {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM protocol_phases WHERE id = ? AND grow_id = ?')
    .get(req.params.phaseId, req.params.growId) as PhaseRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Phase not found' });
    return;
  }

  const body = asRecord(req.body);

  let nextName = existing.name;
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || body.name.trim().length === 0) {
      res.status(400).json({ error: 'name must be a non-empty string' });
      return;
    }
    nextName = body.name.trim();
  }

  let nextDescription = existing.description;
  if (body.description !== undefined) {
    const parsed = parseOptionalString(body.description, 'description', 4000);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    nextDescription = parsed.value;
  }

  let nextOrderIndex = existing.order_index;
  if (body.order_index !== undefined) {
    if (
      typeof body.order_index !== 'number' ||
      !Number.isInteger(body.order_index) ||
      body.order_index < 0
    ) {
      res.status(400).json({ error: 'order_index must be an integer >= 0' });
      return;
    }
    nextOrderIndex = body.order_index;
  }

  let nextStartDay = existing.start_day;
  if (body.start_day !== undefined) {
    if (
      typeof body.start_day !== 'number' ||
      !Number.isInteger(body.start_day) ||
      body.start_day < 0
    ) {
      res.status(400).json({ error: 'start_day must be an integer >= 0' });
      return;
    }
    nextStartDay = body.start_day;
  }

  let nextEndDay = existing.end_day;
  if (body.end_day !== undefined) {
    if (body.end_day === null || body.end_day === '') {
      nextEndDay = null;
    } else if (typeof body.end_day !== 'number' || !Number.isInteger(body.end_day)) {
      res.status(400).json({ error: 'end_day must be null or an integer >= start_day' });
      return;
    } else {
      nextEndDay = body.end_day;
    }
  }
  if (nextEndDay !== null && nextEndDay < nextStartDay) {
    res.status(400).json({ error: 'end_day must be null or an integer >= start_day' });
    return;
  }

  let nextCadenceHours = existing.check_cadence_hours;
  if (body.check_cadence_hours !== undefined) {
    if (
      typeof body.check_cadence_hours !== 'number' ||
      !Number.isFinite(body.check_cadence_hours) ||
      body.check_cadence_hours <= 0 ||
      body.check_cadence_hours > 8760
    ) {
      res.status(400).json({ error: 'check_cadence_hours must be a positive number <= 8760' });
      return;
    }
    nextCadenceHours = body.check_cadence_hours;
  }

  let nextCheckTimes = existing.check_times;
  if (body.check_times !== undefined) {
    const parsed = parseCheckTimesInput(body.check_times);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    nextCheckTimes = parsed.value;
  }

  let nextTargetValues = existing.target_values;
  if (body.target_values !== undefined) {
    const parsed = parseTargetValuesInput(body.target_values);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    nextTargetValues = parsed.value;
  }

  const result = db
    .prepare(`
      UPDATE protocol_phases SET name = ?, description = ?, order_index = ?,
        start_day = ?, end_day = ?, target_values = ?, check_cadence_hours = ?, check_times = ?
      WHERE id = ? AND grow_id = ?
    `)
    .run(
      nextName,
      nextDescription,
      nextOrderIndex,
      nextStartDay,
      nextEndDay,
      nextTargetValues,
      nextCadenceHours,
      nextCheckTimes,
      req.params.phaseId,
      req.params.growId,
    );

  if (result.changes === 0) {
    res.status(404).json({ error: 'Phase not found' });
    return;
  }

  reloadSchedules();

  const phase = db
    .prepare('SELECT * FROM protocol_phases WHERE id = ? AND grow_id = ?')
    .get(req.params.phaseId, req.params.growId);
  res.json(phase);
});

router.delete('/:growId/phases/:phaseId', (req: Request, res: Response) => {
  const db = getDb();
  const result = db
    .prepare('DELETE FROM protocol_phases WHERE id = ? AND grow_id = ?')
    .run(req.params.phaseId, req.params.growId);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Phase not found' });
    return;
  }
  reloadSchedules();
  res.status(204).send();
});

// --- Timepoint Templates ---

router.get('/:growId/phases/:phaseId/templates', (req: Request, res: Response) => {
  const db = getDb();
  const phase = db
    .prepare('SELECT id FROM protocol_phases WHERE id = ? AND grow_id = ?')
    .get(req.params.phaseId, req.params.growId);
  if (!phase) {
    res.status(404).json({ error: 'Phase not found for this grow' });
    return;
  }

  const templates = db
    .prepare('SELECT * FROM timepoint_templates WHERE phase_id = ? ORDER BY order_index')
    .all(req.params.phaseId);
  res.json(templates);
});

router.post('/:growId/phases/:phaseId/templates', (req: Request, res: Response) => {
  const db = getDb();
  const phase = db
    .prepare('SELECT id FROM protocol_phases WHERE id = ? AND grow_id = ?')
    .get(req.params.phaseId, req.params.growId);
  if (!phase) {
    res.status(404).json({ error: 'Phase not found for this grow' });
    return;
  }

  const body = asRecord(req.body);
  if (typeof body.title !== 'string' || body.title.trim().length === 0) {
    res.status(400).json({ error: 'title is required' });
    return;
  }

  const type = body.type === undefined ? 'observation' : body.type;
  if (typeof type !== 'string' || !VALID_TIMEPOINT_TYPES.has(type)) {
    res.status(400).json({
      error: 'type must be one of observation, measurement, task, photo, feeding, or harvest',
    });
    return;
  }

  const desc = parseOptionalString(body.description, 'description', 4000);
  if (!desc.ok) {
    res.status(400).json({ error: desc.error });
    return;
  }

  const checksResult =
    body.required_checks === undefined
      ? ({ ok: true, value: '[]' } as ParseResult<string>)
      : parseRequiredChecksInput(body.required_checks);
  if (!checksResult.ok) {
    res.status(400).json({ error: checksResult.error });
    return;
  }

  let orderIndex = 0;
  if (body.order_index !== undefined && body.order_index !== null) {
    if (
      typeof body.order_index !== 'number' ||
      !Number.isInteger(body.order_index) ||
      body.order_index < 0
    ) {
      res.status(400).json({ error: 'order_index must be an integer >= 0' });
      return;
    }
    orderIndex = body.order_index;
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
    INSERT INTO timepoint_templates (id, phase_id, title, type, description, required_checks, order_index, camera_id, ai_config)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    req.params.phaseId,
    body.title.trim(),
    type,
    desc.value,
    checksResult.value,
    orderIndex,
    cameraId,
    aiConfigResult.value,
  );

  const tpl = db.prepare('SELECT * FROM timepoint_templates WHERE id = ?').get(id);
  res.status(201).json(tpl);
});

router.put('/:growId/templates/:templateId', (req: Request, res: Response) => {
  const db = getDb();
  const existing = db
    .prepare(`
      SELECT * FROM timepoint_templates
      WHERE id = ? AND phase_id IN (SELECT id FROM protocol_phases WHERE grow_id = ?)
    `)
    .get(req.params.templateId, req.params.growId) as TemplateRow | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Template not found' });
    return;
  }

  const body = asRecord(req.body);

  let nextTitle = existing.title;
  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || body.title.trim().length === 0) {
      res.status(400).json({ error: 'title must be a non-empty string' });
      return;
    }
    nextTitle = body.title.trim();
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

  let nextDescription = existing.description;
  if (body.description !== undefined) {
    const parsed = parseOptionalString(body.description, 'description', 4000);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    nextDescription = parsed.value;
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

  let nextOrderIndex = existing.order_index;
  if (body.order_index !== undefined) {
    if (
      typeof body.order_index !== 'number' ||
      !Number.isInteger(body.order_index) ||
      body.order_index < 0
    ) {
      res.status(400).json({ error: 'order_index must be an integer >= 0' });
      return;
    }
    nextOrderIndex = body.order_index;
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

  let nextAiConfig = existing.ai_config;
  if (body.ai_config !== undefined) {
    const parsed = parseAiConfigInput(body.ai_config);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    nextAiConfig = parsed.value;
  }

  const result = db
    .prepare(`
      UPDATE timepoint_templates
      SET title = ?, type = ?, description = ?, required_checks = ?, order_index = ?, camera_id = ?, ai_config = ?
      WHERE id = ? AND phase_id IN (SELECT id FROM protocol_phases WHERE grow_id = ?)
    `)
    .run(
      nextTitle,
      nextType,
      nextDescription,
      nextRequiredChecks,
      nextOrderIndex,
      nextCameraId,
      nextAiConfig,
      req.params.templateId,
      req.params.growId,
    );

  if (result.changes === 0) {
    res.status(404).json({ error: 'Template not found' });
    return;
  }

  const tpl = db
    .prepare(`
      SELECT * FROM timepoint_templates
      WHERE id = ? AND phase_id IN (SELECT id FROM protocol_phases WHERE grow_id = ?)
    `)
    .get(req.params.templateId, req.params.growId);
  res.json(tpl);
});

router.delete('/:growId/templates/:templateId', (req: Request, res: Response) => {
  const db = getDb();
  const result = db
    .prepare(`
      DELETE FROM timepoint_templates
      WHERE id = ? AND phase_id IN (SELECT id FROM protocol_phases WHERE grow_id = ?)
    `)
    .run(req.params.templateId, req.params.growId);

  if (result.changes === 0) {
    res.status(404).json({ error: 'Template not found' });
    return;
  }

  res.status(204).send();
});

// --- Auto-generate Timepoints ---

router.post('/:id/generate-timepoints', (req: Request, res: Response) => {
  const db = getDb();
  const grow = db.prepare('SELECT * FROM grows WHERE id = ?').get(req.params.id) as
    | GrowRow
    | undefined;
  if (!grow) {
    res.status(404).json({ error: 'Grow not found' });
    return;
  }

  const growStartMs = parseUtcTimestamp(grow.start_date);
  if (!Number.isFinite(growStartMs)) {
    res.status(400).json({ error: 'Grow has an invalid start_date' });
    return;
  }

  const startDateObj = new Date(growStartMs);
  const baseYear = startDateObj.getUTCFullYear();
  const baseMonth = startDateObj.getUTCMonth();
  const baseDay = startDateObj.getUTCDate();

  const body = asRecord(req.body);
  const clearPending = body.clear_pending === true;

  const phases = db
    .prepare('SELECT * FROM protocol_phases WHERE grow_id = ? ORDER BY order_index')
    .all(req.params.id) as PhaseRow[];

  // Batch-load all templates for the grow's phases in a single query.
  const allTemplates = db
    .prepare(`
      SELECT tt.* FROM timepoint_templates tt
      JOIN protocol_phases pp ON tt.phase_id = pp.id
      WHERE pp.grow_id = ?
      ORDER BY pp.order_index ASC, tt.order_index ASC
    `)
    .all(req.params.id) as TemplateRow[];

  const templatesByPhase = new Map<string, TemplateRow[]>();
  for (const tpl of allTemplates) {
    const list = templatesByPhase.get(tpl.phase_id);
    if (list) {
      list.push(tpl);
    } else {
      templatesByPhase.set(tpl.phase_id, [tpl]);
    }
  }

  const deletePending = db.prepare(
    "DELETE FROM timepoints WHERE grow_id = ? AND status IN ('pending', 'overdue')",
  );
  const insert = db.prepare(`
    INSERT INTO timepoints (id, grow_id, phase_id, template_id, scheduled_at, title, description, type, required_checks, camera_id, ai_config, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
  `);

  const cutoffMs = Date.now() - 86_400_000;
  let generated = 0;
  let truncated = false;

  const generate = db.transaction(() => {
    if (clearPending) {
      deletePending.run(req.params.id);
    }

    outer: for (const phase of phases) {
      const templates = templatesByPhase.get(phase.id);
      if (!templates || templates.length === 0) continue;

      const parsedTimes = safeJsonParse<unknown>(phase.check_times, null);
      const checkTimes = validateCheckTimes(parsedTimes) ?? ['09:00'];

      const startDay = Number.isInteger(phase.start_day) && phase.start_day >= 0 ? phase.start_day : 0;
      const rawEndDay = phase.end_day ?? startDay + 30;
      if (rawEndDay < startDay) continue;
      const endDay = Math.min(rawEndDay, startDay + MAX_PHASE_SPAN_DAYS);

      for (let day = startDay; day <= endDay; day++) {
        for (const timeStr of checkTimes) {
          const [hh, mm] = timeStr.split(':').map(Number);
          const schedMs = Date.UTC(baseYear, baseMonth, baseDay + day, hh, mm, 0, 0);
          if (schedMs < cutoffMs) continue;

          const scheduledAt = formatSqliteUtc(new Date(schedMs));

          for (const tpl of templates) {
            if (generated >= MAX_GENERATED_TIMEPOINTS) {
              truncated = true;
              break outer;
            }
            insert.run(
              randomUUID(),
              req.params.id,
              phase.id,
              tpl.id,
              scheduledAt,
              `${tpl.title} (Day ${day})`,
              tpl.description || null,
              tpl.type,
              tpl.required_checks || '[]',
              tpl.camera_id || null,
              tpl.ai_config || null,
            );
            generated++;
          }
        }
      }
    }
  });

  generate();

  res.json({
    generated,
    ...(truncated ? { truncated: true } : {}),
    message: truncated
      ? `Generated ${generated} timepoints (capped at ${MAX_GENERATED_TIMEPOINTS})`
      : `Generated ${generated} timepoints`,
  });
});

// --- Default protocol helper ---

router.post('/:id/default-protocol', (req: Request, res: Response) => {
  const db = getDb();
  const grow = db.prepare('SELECT * FROM grows WHERE id = ?').get(req.params.id) as
    | GrowRow
    | undefined;
  if (!grow) {
    res.status(404).json({ error: 'Grow not found' });
    return;
  }

  const body = asRecord(req.body);
  const force =
    req.query.force === 'true' ||
    req.query.force === '1' ||
    body.force === true;

  const existingPhases = db
    .prepare('SELECT COUNT(*) as count FROM protocol_phases WHERE grow_id = ?')
    .get(req.params.id) as { count: number };

  if (existingPhases.count > 0 && !force) {
    res.status(409).json({
      error: 'Grow already has protocol phases; pass force=true to apply default protocol anyway',
    });
    return;
  }

  const defaultChecks = [
    { field_name: 'pH', field_type: 'number', unit: 'pH' },
    { field_name: 'EC/TDS', field_type: 'number', unit: 'ppm' },
    { field_name: 'Water Temperature', field_type: 'number', unit: '°F' },
    { field_name: 'Visual Health', field_type: 'text', unit: '' },
    { field_name: 'Notes', field_type: 'text', unit: '' },
  ];

  const phases = [
    {
      name: 'Seedling/Clone',
      start_day: 0,
      end_day: 14,
      check_times: ['09:00'],
      desc: 'Establishment phase - gentle monitoring',
    },
    {
      name: 'Vegetative',
      start_day: 15,
      end_day: 45,
      check_times: ['09:00', '21:00'],
      desc: 'Active growth - twice daily checks',
    },
    {
      name: 'Flowering/Fruiting',
      start_day: 46,
      end_day: 90,
      check_times: ['09:00', '21:00'],
      desc: 'Production phase - watch pH closely',
    },
    {
      name: 'Late/Harvest',
      start_day: 91,
      end_day: 105,
      check_times: ['09:00'],
      desc: 'Flush and harvest prep',
    },
  ];

  const insertPhase = db.prepare(`
    INSERT INTO protocol_phases (id, grow_id, name, description, order_index, start_day, end_day, check_cadence_hours, check_times)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertTemplate = db.prepare(`
    INSERT INTO timepoint_templates (id, phase_id, title, type, description, required_checks, order_index)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const defaultChecksJson = JSON.stringify(defaultChecks);
  const photoChecksJson = JSON.stringify([
    { field_name: 'Photo Angle', field_type: 'text', unit: '' },
  ]);

  const build = db.transaction(() => {
    for (let i = 0; i < phases.length; i++) {
      const p = phases[i];
      const phaseId = randomUUID();
      insertPhase.run(
        phaseId,
        req.params.id,
        p.name,
        p.desc,
        i,
        p.start_day,
        p.end_day,
        24 / p.check_times.length,
        JSON.stringify(p.check_times),
      );

      insertTemplate.run(
        randomUUID(),
        phaseId,
        'Daily Check',
        'measurement',
        'Routine system and plant inspection',
        defaultChecksJson,
        0,
      );

      insertTemplate.run(
        randomUUID(),
        phaseId,
        'Photo Documentation',
        'photo',
        'Take photos from consistent angles',
        photoChecksJson,
        1,
      );
    }
  });

  build();
  reloadSchedules();

  const detail = db.prepare('SELECT * FROM grows WHERE id = ?').get(req.params.id) as GrowRow;
  const allPhases = db
    .prepare('SELECT * FROM protocol_phases WHERE grow_id = ? ORDER BY order_index')
    .all(req.params.id);
  const templates = db
    .prepare(`
      SELECT tt.* FROM timepoint_templates tt
      JOIN protocol_phases pp ON tt.phase_id = pp.id
      WHERE pp.grow_id = ? ORDER BY pp.order_index, tt.order_index
    `)
    .all(req.params.id);

  res.status(201).json({ ...detail, phases: allPhases, templates });
});

export default router;
