import { Router, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { getDb } from '../database';
import { formatSqliteUtc } from '../utils/time';
import { toSqliteBool, validateCameraUrl } from '../utils/validation';

const router = Router();

const VALID_CAMERA_TYPES = new Set(['usb', 'ip', 'rtsp', 'mjpeg']);
const MIN_DEVICE_INDEX = 0;
const MAX_DEVICE_INDEX = 64;
const MIN_RESOLUTION_W = 160;
const MAX_RESOLUTION_W = 7680;
const MIN_RESOLUTION_H = 120;
const MAX_RESOLUTION_H = 4320;
const MIN_INTERVAL_SECONDS = 10;
const MAX_INTERVAL_SECONDS = 86400 * 30;
const MAX_NAME_LENGTH = 200;

interface ValidatedCameraPayload {
  name: string;
  type: 'usb' | 'ip' | 'rtsp' | 'mjpeg';
  url: string | null;
  device_index: number | null;
  resolution_w: number;
  resolution_h: number;
  enabled: 0 | 1;
}

function validateCameraPayload(
  body: unknown,
): { ok: true; data: ValidatedCameraPayload } | { ok: false; error: string } {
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

  if (typeof raw.type !== 'string') {
    return { ok: false, error: 'type is required and must be usb, ip, rtsp, or mjpeg' };
  }
  const normalizedType = raw.type.trim().toLowerCase();
  if (!VALID_CAMERA_TYPES.has(normalizedType)) {
    return { ok: false, error: 'type must be one of usb, ip, rtsp, mjpeg' };
  }

  const urlCheck = validateCameraUrl(normalizedType, raw.url);
  if (!urlCheck.ok) {
    return { ok: false, error: urlCheck.error };
  }

  let deviceIndex: number | null = null;
  if (normalizedType === 'usb') {
    if (raw.device_index !== undefined && raw.device_index !== null && raw.device_index !== '') {
      if (
        typeof raw.device_index !== 'number' ||
        !Number.isInteger(raw.device_index) ||
        raw.device_index < MIN_DEVICE_INDEX ||
        raw.device_index > MAX_DEVICE_INDEX
      ) {
        return {
          ok: false,
          error: `device_index must be an integer between ${MIN_DEVICE_INDEX} and ${MAX_DEVICE_INDEX}`,
        };
      }
      deviceIndex = raw.device_index;
    }
  }

  const resW = raw.resolution_w === undefined || raw.resolution_w === null ? 1920 : raw.resolution_w;
  if (
    typeof resW !== 'number' ||
    !Number.isInteger(resW) ||
    resW < MIN_RESOLUTION_W ||
    resW > MAX_RESOLUTION_W
  ) {
    return {
      ok: false,
      error: `resolution_w must be an integer between ${MIN_RESOLUTION_W} and ${MAX_RESOLUTION_W}`,
    };
  }

  const resH = raw.resolution_h === undefined || raw.resolution_h === null ? 1080 : raw.resolution_h;
  if (
    typeof resH !== 'number' ||
    !Number.isInteger(resH) ||
    resH < MIN_RESOLUTION_H ||
    resH > MAX_RESOLUTION_H
  ) {
    return {
      ok: false,
      error: `resolution_h must be an integer between ${MIN_RESOLUTION_H} and ${MAX_RESOLUTION_H}`,
    };
  }

  return {
    ok: true,
    data: {
      name,
      type: normalizedType as 'usb' | 'ip' | 'rtsp' | 'mjpeg',
      url: urlCheck.normalizedUrl,
      device_index: deviceIndex,
      resolution_w: resW,
      resolution_h: resH,
      enabled: toSqliteBool(raw.enabled, 1),
    },
  };
}

function validateSchedulePayload(
  db: Database.Database,
  body: unknown,
):
  | { ok: true; data: { grow_id: string | null; interval_seconds: number; enabled: 0 | 1 } }
  | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }

  const raw = body as Record<string, unknown>;
  const interval = raw.interval_seconds;

  if (
    typeof interval !== 'number' ||
    !Number.isInteger(interval) ||
    interval < MIN_INTERVAL_SECONDS ||
    interval > MAX_INTERVAL_SECONDS
  ) {
    return {
      ok: false,
      error: `interval_seconds must be an integer between ${MIN_INTERVAL_SECONDS} and ${MAX_INTERVAL_SECONDS}`,
    };
  }

  let growId: string | null = null;
  if (raw.grow_id !== undefined && raw.grow_id !== null && raw.grow_id !== '') {
    if (typeof raw.grow_id !== 'string') {
      return { ok: false, error: 'grow_id must be a string' };
    }
    const trimmed = raw.grow_id.trim();
    if (trimmed.length > 0) {
      const growExists = db.prepare('SELECT 1 FROM grows WHERE id = ? LIMIT 1').get(trimmed);
      if (!growExists) {
        return { ok: false, error: 'Referenced grow_id does not exist' };
      }
      growId = trimmed;
    }
  }

  return {
    ok: true,
    data: {
      grow_id: growId,
      interval_seconds: interval,
      enabled: toSqliteBool(raw.enabled, 1),
    },
  };
}

router.get('/', (_req: Request, res: Response) => {
  const db = getDb();
  const cameras = db.prepare('SELECT * FROM cameras ORDER BY created_at DESC').all();
  res.json(cameras);
});

router.post('/', (req: Request, res: Response) => {
  const validation = validateCameraPayload(req.body);
  if (!validation.ok) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const db = getDb();
  const { data } = validation;
  const id = randomUUID();

  db.prepare(`
    INSERT INTO cameras (id, name, type, url, device_index, resolution_w, resolution_h, enabled)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    data.name,
    data.type,
    data.url,
    data.device_index,
    data.resolution_w,
    data.resolution_h,
    data.enabled,
  );

  const camera = db.prepare('SELECT * FROM cameras WHERE id = ?').get(id);
  res.status(201).json(camera);
});

router.put('/:id', (req: Request, res: Response) => {
  const validation = validateCameraPayload(req.body);
  if (!validation.ok) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const db = getDb();
  const { data } = validation;

  const result = db
    .prepare(`
      UPDATE cameras SET name = ?, type = ?, url = ?, device_index = ?,
        resolution_w = ?, resolution_h = ?, enabled = ?
      WHERE id = ?
    `)
    .run(
      data.name,
      data.type,
      data.url,
      data.device_index,
      data.resolution_w,
      data.resolution_h,
      data.enabled,
      req.params.id,
    );

  if (result.changes === 0) {
    res.status(404).json({ error: 'Camera not found' });
    return;
  }

  const camera = db.prepare('SELECT * FROM cameras WHERE id = ?').get(req.params.id);
  res.json(camera);
});

router.delete('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const result = db.prepare('DELETE FROM cameras WHERE id = ?').run(req.params.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Camera not found' });
    return;
  }
  res.status(204).send();
});

router.get('/:id/schedules', (req: Request, res: Response) => {
  const db = getDb();
  const schedules = db
    .prepare('SELECT * FROM capture_schedules WHERE camera_id = ? ORDER BY created_at DESC')
    .all(req.params.id);
  res.json(schedules);
});

router.post('/:id/schedules', (req: Request, res: Response) => {
  const db = getDb();
  const cameraExists = db.prepare('SELECT 1 FROM cameras WHERE id = ? LIMIT 1').get(req.params.id);
  if (!cameraExists) {
    res.status(404).json({ error: 'Camera not found' });
    return;
  }

  const validation = validateSchedulePayload(db, req.body);
  if (!validation.ok) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const { data } = validation;
  const id = randomUUID();
  const nextCapture = formatSqliteUtc(new Date(Date.now() + data.interval_seconds * 1000));

  db.prepare(`
    INSERT INTO capture_schedules (id, camera_id, grow_id, interval_seconds, enabled, next_capture_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, req.params.id, data.grow_id, data.interval_seconds, data.enabled, nextCapture);

  const schedule = db.prepare('SELECT * FROM capture_schedules WHERE id = ?').get(id);
  res.status(201).json(schedule);
});

router.put('/schedules/:scheduleId', (req: Request, res: Response) => {
  const db = getDb();
  const validation = validateSchedulePayload(db, req.body);
  if (!validation.ok) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const { data } = validation;
  const nextCapture = formatSqliteUtc(new Date(Date.now() + data.interval_seconds * 1000));

  const result = db
    .prepare(`
      UPDATE capture_schedules
      SET interval_seconds = ?, enabled = ?, grow_id = ?, next_capture_at = ?
      WHERE id = ?
    `)
    .run(data.interval_seconds, data.enabled, data.grow_id, nextCapture, req.params.scheduleId);

  if (result.changes === 0) {
    res.status(404).json({ error: 'Capture schedule not found' });
    return;
  }

  const schedule = db
    .prepare('SELECT * FROM capture_schedules WHERE id = ?')
    .get(req.params.scheduleId);
  res.json(schedule);
});

router.delete('/schedules/:scheduleId', (req: Request, res: Response) => {
  const db = getDb();
  const result = db
    .prepare('DELETE FROM capture_schedules WHERE id = ?')
    .run(req.params.scheduleId);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Capture schedule not found' });
    return;
  }
  res.status(204).send();
});

export default router;
