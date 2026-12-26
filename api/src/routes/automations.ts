import { Router, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { getDb } from '../database';
import { clearSustainedState, invalidateAutomationCache } from '../automations';
import { toSqliteBool } from '../utils/validation';

const router = Router();

const VALID_OPERATORS = new Set(['>', '<', '>=', '<=', '==', '!=']);
const VALID_ACTION_TYPES = new Set(['notification', 'mqtt_command', 'capture']);
const VALID_SEVERITIES = new Set(['info', 'warning', 'critical']);
const MAX_ACTIONS = 20;
const MAX_NAME_LENGTH = 200;
const MAX_MESSAGE_LENGTH = 1000;

interface NormalizedAction {
  type: 'notification' | 'mqtt_command' | 'capture';
  severity?: 'info' | 'warning' | 'critical';
  message?: string;
  topic?: string;
  payload?: string;
  camera_id?: string;
  grow_id?: string;
}

interface ValidatedAutomationPayload {
  name: string;
  sensor_id: string;
  operator: string;
  threshold: number;
  sustained_seconds: number;
  cooldown_seconds: number;
  actionsJson: string;
  enabled: 0 | 1;
}

function validateAndNormalizeActions(
  db: Database.Database,
  rawActions: unknown,
): { ok: true; actions: NormalizedAction[] } | { ok: false; error: string } {
  let parsed: unknown;
  if (rawActions === undefined || rawActions === null) {
    parsed = [];
  } else if (typeof rawActions === 'string') {
    try {
      parsed = JSON.parse(rawActions);
    } catch {
      return { ok: false, error: 'actions must be a valid JSON array' };
    }
  } else {
    parsed = rawActions;
  }

  if (!Array.isArray(parsed)) {
    return { ok: false, error: 'actions must be an array' };
  }

  if (parsed.length > MAX_ACTIONS) {
    return { ok: false, error: `At most ${MAX_ACTIONS} actions are allowed per automation` };
  }

  const actuatorTopicStmt = db.prepare(
    "SELECT 1 FROM sensors WHERE type = 'actuator' AND command_topic = ? LIMIT 1",
  );
  const cameraStmt = db.prepare('SELECT 1 FROM cameras WHERE id = ? LIMIT 1');
  const growStmt = db.prepare('SELECT 1 FROM grows WHERE id = ? LIMIT 1');

  const normalized: NormalizedAction[] = [];

  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `Action at index ${i} must be an object` };
    }

    const action = item as Record<string, unknown>;
    const type = action.type;
    if (typeof type !== 'string' || !VALID_ACTION_TYPES.has(type)) {
      return {
        ok: false,
        error: `Action at index ${i} has invalid type; expected notification, mqtt_command, or capture`,
      };
    }

    if (type === 'notification') {
      let severity: 'info' | 'warning' | 'critical' = 'warning';
      if (action.severity !== undefined && action.severity !== null && action.severity !== '') {
        if (typeof action.severity !== 'string' || !VALID_SEVERITIES.has(action.severity)) {
          return {
            ok: false,
            error: `Action at index ${i} has invalid severity; expected info, warning, or critical`,
          };
        }
        severity = action.severity as 'info' | 'warning' | 'critical';
      }

      let message: string | undefined;
      if (action.message !== undefined && action.message !== null) {
        if (typeof action.message !== 'string') {
          return { ok: false, error: `Action at index ${i} message must be a string` };
        }
        if (action.message.length > MAX_MESSAGE_LENGTH) {
          return {
            ok: false,
            error: `Action at index ${i} message exceeds maximum length of ${MAX_MESSAGE_LENGTH}`,
          };
        }
        if (action.message.length > 0) {
          message = action.message;
        }
      }

      normalized.push({
        type: 'notification',
        severity,
        ...(message !== undefined ? { message } : {}),
      });
    } else if (type === 'mqtt_command') {
      if (typeof action.topic !== 'string' || action.topic.trim().length === 0) {
        return { ok: false, error: `Action at index ${i} requires a non-empty topic` };
      }
      const topic = action.topic.trim();
      if (!actuatorTopicStmt.get(topic)) {
        return {
          ok: false,
          error: `Action at index ${i} topic "${topic}" does not match any registered actuator command_topic`,
        };
      }

      if (typeof action.payload !== 'string' || action.payload.trim().length === 0) {
        return { ok: false, error: `Action at index ${i} requires a non-empty payload` };
      }

      normalized.push({
        type: 'mqtt_command',
        topic,
        payload: action.payload,
      });
    } else if (type === 'capture') {
      if (typeof action.camera_id !== 'string' || action.camera_id.trim().length === 0) {
        return { ok: false, error: `Action at index ${i} requires a valid camera_id` };
      }
      const cameraId = action.camera_id.trim();
      if (!cameraStmt.get(cameraId)) {
        return {
          ok: false,
          error: `Action at index ${i} references unknown camera_id "${cameraId}"`,
        };
      }

      let growId: string | undefined;
      if (action.grow_id !== undefined && action.grow_id !== null && action.grow_id !== '') {
        if (typeof action.grow_id !== 'string') {
          return { ok: false, error: `Action at index ${i} grow_id must be a string` };
        }
        const trimmedGrowId = action.grow_id.trim();
        if (trimmedGrowId.length > 0) {
          if (!growStmt.get(trimmedGrowId)) {
            return {
              ok: false,
              error: `Action at index ${i} references unknown grow_id "${trimmedGrowId}"`,
            };
          }
          growId = trimmedGrowId;
        }
      }

      normalized.push({
        type: 'capture',
        camera_id: cameraId,
        ...(growId !== undefined ? { grow_id: growId } : {}),
      });
    }
  }

  return { ok: true, actions: normalized };
}

function validateAutomationPayload(
  db: Database.Database,
  body: unknown,
): { ok: true; data: ValidatedAutomationPayload } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }

  const raw = body as Record<string, unknown>;

  if (typeof raw.name !== 'string' || raw.name.trim().length === 0) {
    return { ok: false, error: 'name is required' };
  }
  const name = raw.name.trim();
  if (name.length > MAX_NAME_LENGTH) {
    return { ok: false, error: `name must be at most ${MAX_NAME_LENGTH} characters` };
  }

  if (typeof raw.sensor_id !== 'string' || raw.sensor_id.trim().length === 0) {
    return { ok: false, error: 'sensor_id is required' };
  }
  const sensorId = raw.sensor_id.trim();
  const sensorExists = db.prepare('SELECT 1 FROM sensors WHERE id = ? LIMIT 1').get(sensorId);
  if (!sensorExists) {
    return { ok: false, error: 'Referenced sensor_id does not exist' };
  }

  if (typeof raw.operator !== 'string' || !VALID_OPERATORS.has(raw.operator)) {
    return {
      ok: false,
      error: 'operator must be one of >, <, >=, <=, ==, !=',
    };
  }

  if (typeof raw.threshold !== 'number' || !Number.isFinite(raw.threshold)) {
    return { ok: false, error: 'threshold must be a finite number' };
  }

  const sustainedRaw = raw.sustained_seconds ?? 0;
  if (
    typeof sustainedRaw !== 'number' ||
    !Number.isFinite(sustainedRaw) ||
    !Number.isInteger(sustainedRaw) ||
    sustainedRaw < 0
  ) {
    return { ok: false, error: 'sustained_seconds must be a non-negative integer' };
  }

  const cooldownRaw = raw.cooldown_seconds ?? 300;
  if (
    typeof cooldownRaw !== 'number' ||
    !Number.isFinite(cooldownRaw) ||
    !Number.isInteger(cooldownRaw) ||
    cooldownRaw < 0
  ) {
    return { ok: false, error: 'cooldown_seconds must be a non-negative integer' };
  }

  const actionsResult = validateAndNormalizeActions(db, raw.actions);
  if (!actionsResult.ok) {
    return actionsResult;
  }

  const enabled = toSqliteBool(raw.enabled, 1);

  return {
    ok: true,
    data: {
      name,
      sensor_id: sensorId,
      operator: raw.operator,
      threshold: raw.threshold,
      sustained_seconds: sustainedRaw,
      cooldown_seconds: cooldownRaw,
      actionsJson: JSON.stringify(actionsResult.actions),
      enabled,
    },
  };
}

router.get('/', (_req: Request, res: Response) => {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT a.*, s.name as sensor_name, s.unit as sensor_unit
      FROM automations a
      JOIN sensors s ON a.sensor_id = s.id
      ORDER BY a.created_at DESC
    `)
    .all();
  res.json(rows);
});

router.get('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const row = db
    .prepare(`
      SELECT a.*, s.name as sensor_name, s.unit as sensor_unit
      FROM automations a
      JOIN sensors s ON a.sensor_id = s.id
      WHERE a.id = ?
    `)
    .get(req.params.id);
  if (!row) {
    res.status(404).json({ error: 'Automation not found' });
    return;
  }
  res.json(row);
});

router.post('/', (req: Request, res: Response) => {
  const db = getDb();
  const validation = validateAutomationPayload(db, req.body);
  if (!validation.ok) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const { data } = validation;
  const id = randomUUID();

  db.prepare(`
    INSERT INTO automations (
      id, name, sensor_id, operator, threshold,
      sustained_seconds, cooldown_seconds, actions, enabled
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    data.name,
    data.sensor_id,
    data.operator,
    data.threshold,
    data.sustained_seconds,
    data.cooldown_seconds,
    data.actionsJson,
    data.enabled,
  );

  invalidateAutomationCache();
  clearSustainedState(id);

  const row = db
    .prepare(`
      SELECT a.*, s.name as sensor_name, s.unit as sensor_unit
      FROM automations a JOIN sensors s ON a.sensor_id = s.id WHERE a.id = ?
    `)
    .get(id);
  res.status(201).json(row);
});

router.put('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const id = req.params.id;
  const validation = validateAutomationPayload(db, req.body);
  if (!validation.ok) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const { data } = validation;
  const result = db
    .prepare(`
      UPDATE automations SET name = ?, sensor_id = ?, operator = ?, threshold = ?,
        sustained_seconds = ?, cooldown_seconds = ?, actions = ?, enabled = ?
      WHERE id = ?
    `)
    .run(
      data.name,
      data.sensor_id,
      data.operator,
      data.threshold,
      data.sustained_seconds,
      data.cooldown_seconds,
      data.actionsJson,
      data.enabled,
      id,
    );

  if (result.changes === 0) {
    res.status(404).json({ error: 'Automation not found' });
    return;
  }

  invalidateAutomationCache();
  clearSustainedState(id);

  const row = db
    .prepare(`
      SELECT a.*, s.name as sensor_name, s.unit as sensor_unit
      FROM automations a JOIN sensors s ON a.sensor_id = s.id WHERE a.id = ?
    `)
    .get(id);
  res.json(row);
});

router.post('/:id/toggle', (req: Request, res: Response) => {
  const db = getDb();
  const id = req.params.id;
  const result = db
    .prepare('UPDATE automations SET enabled = CASE WHEN enabled = 1 THEN 0 ELSE 1 END WHERE id = ?')
    .run(id);

  if (result.changes === 0) {
    res.status(404).json({ error: 'Automation not found' });
    return;
  }

  invalidateAutomationCache();
  clearSustainedState(id);

  const row = db
    .prepare(`
      SELECT a.*, s.name as sensor_name, s.unit as sensor_unit
      FROM automations a JOIN sensors s ON a.sensor_id = s.id WHERE a.id = ?
    `)
    .get(id);
  res.json(row);
});

router.delete('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const id = req.params.id;
  const result = db.prepare('DELETE FROM automations WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Automation not found' });
    return;
  }

  invalidateAutomationCache();
  clearSustainedState(id);

  res.status(204).send();
});

export default router;
