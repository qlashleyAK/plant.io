import express, { Request, Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { closeDb, getDb } from './database';
import { getMqttClient, initMqtt, rebuildTopicMap, stopMqtt } from './mqtt';
import { ensureBucketWithRetry } from './s3';
import { startTimepointChecker, stopTimepointChecker } from './automations';
import { notifyManualActuatorCommand, startScheduler, stopScheduler } from './scheduler';
import { startStorageMonitor, stopStorageMonitor } from './storage';
import { securityHeaders } from './middleware/securityHeaders';
import { errorHandler } from './middleware/errorHandler';
import { normalizeSqliteTimestamp } from './utils/time';
import { parseBinaryState } from './utils/validation';
import authRouter, { COOKIE_NAME, verifyToken } from './routes/auth';
import sensorsRouter from './routes/sensors';
import growsRouter from './routes/grows';
import timepointsRouter from './routes/timepoints';
import mediaRouter from './routes/media';
import camerasRouter from './routes/cameras';
import exportsRouter from './routes/exports';
import automationsRouter from './routes/automations';
import notificationsRouter from './routes/notifications';
import aiRouter from './routes/ai';
import schedulesRouter from './routes/schedules';
import pushRouter from './routes/push';
import systemRouter from './routes/system';
import observationsRouter from './routes/observations';

const PORT = parseInt(process.env.PORT || '3001', 10);
const DEFAULT_DEV_CORS_ORIGINS = ['http://localhost:3000', 'http://127.0.0.1:3000'];
const MAX_ANALYTICS_SENSORS = 100;
const MAX_ANALYTICS_ROWS = 10_000;
const MQTT_PUBLISH_TIMEOUT_MS = 5_000;

interface ActuatorRow {
  id: string;
  command_topic: string | null;
}

interface GrowRow {
  id: string;
  start_date: string;
  end_date: string | null;
  [key: string]: unknown;
}

function parseCorsAllowlist(): Set<string> {
  const configured = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  return new Set(configured.length > 0 ? configured : DEFAULT_DEV_CORS_ORIGINS);
}

function parseSensorIdsQuery(raw: unknown): string[] | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const parts = Array.isArray(raw)
    ? raw.flatMap((entry) => (typeof entry === 'string' ? entry.split(',') : []))
    : typeof raw === 'string'
      ? raw.split(',')
      : [];

  return Array.from(
    new Set(parts.map((id) => id.trim()).filter((id) => id.length > 0)),
  ).slice(0, MAX_ANALYTICS_SENSORS);
}

function resolveGroupFn(resolution: unknown): string {
  if (resolution === 'minute') {
    return "strftime('%Y-%m-%dT%H:%M:00Z', timestamp)";
  }
  if (resolution === 'day') {
    return "strftime('%Y-%m-%dT00:00:00Z', timestamp)";
  }
  return "strftime('%Y-%m-%dT%H:00:00Z', timestamp)";
}

export function createApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const allowedOrigins = parseCorsAllowlist();

  app.use(securityHeaders);
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        callback(null, allowedOrigins.has(origin));
      },
      credentials: true,
    }),
  );
  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));

  // Health endpoint (unprotected, mounted before auth middleware)
  app.get('/api/health', (_req: Request, res: Response) => {
    let dbOk = false;
    try {
      getDb().prepare('SELECT 1').get();
      dbOk = true;
    } catch {
      dbOk = false;
    }

    const mqttConnected = Boolean(getMqttClient()?.connected);
    const statusCode = dbOk ? 200 : 503;

    res.status(statusCode).json({
      status: dbOk ? 'ok' : 'degraded',
      db: dbOk ? 'ok' : 'error',
      mqtt: mqttConnected ? 'connected' : 'disconnected',
      uptime_seconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  // Auth routes (unprotected)
  app.use('/api/auth', authRouter);

  // Auth middleware for all other /api routes
  app.use('/api', (req, res, next) => {
    if (req.path === '/auth' || req.path.startsWith('/auth/') || req.path === '/health') {
      return next();
    }
    const cookieToken = req.cookies?.[COOKIE_NAME];
    if (cookieToken && verifyToken(cookieToken)) return next();
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      const bearerToken = authHeader.slice(7);
      if (verifyToken(bearerToken)) return next();
    }
    res.status(401).json({ error: 'Not authenticated' });
  });

  app.use('/api/sensors', sensorsRouter);
  app.use('/api/grows', growsRouter);
  app.use('/api/timepoints', timepointsRouter);
  app.use('/api/media', mediaRouter);
  app.use('/api/cameras', camerasRouter);
  app.use('/api/exports', exportsRouter);
  app.use('/api/automations', automationsRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/ai', aiRouter);
  app.use('/api/schedules', schedulesRouter);
  app.use('/api/push', pushRouter);
  app.use('/api/system', systemRouter);
  app.use('/api/observations', observationsRouter);

  app.post('/api/actuators/:id/command', (req: Request, res: Response) => {
    const payload = parseBinaryState(req.body?.state);
    if (!payload) {
      res.status(400).json({ error: 'Invalid state; expected ON/OFF, true/false, or 1/0' });
      return;
    }

    const db = getDb();
    const actuator = db
      .prepare("SELECT id, command_topic FROM sensors WHERE id = ? AND type = 'actuator'")
      .get(req.params.id) as ActuatorRow | undefined;

    if (!actuator) {
      res.status(404).json({ error: 'Actuator not found' });
      return;
    }
    if (!actuator.command_topic || !actuator.command_topic.trim()) {
      res.status(400).json({ error: 'No command topic configured' });
      return;
    }

    const mqttClient = getMqttClient();
    if (!mqttClient?.connected) {
      res.status(503).json({ error: 'MQTT not connected' });
      return;
    }

    const commandTopic = actuator.command_topic.trim();
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled || res.headersSent) return;
      settled = true;
      res.status(504).json({ error: 'Timed out waiting for MQTT command publish' });
    }, MQTT_PUBLISH_TIMEOUT_MS);
    timeout.unref();

    mqttClient.publish(commandTopic, payload, { qos: 1 }, (err) => {
      clearTimeout(timeout);
      if (settled || res.headersSent) return;
      settled = true;
      if (err) {
        res.status(500).json({ error: 'Failed to publish command' });
        return;
      }
      notifyManualActuatorCommand(actuator.id, payload === 'ON', commandTopic);
      res.json({
        ok: true,
        actuator: actuator.id,
        command_topic: commandTopic,
        payload,
      });
    });
  });

  app.get('/api/analytics/grow/:growId', (req: Request, res: Response) => {
    const db = getDb();
    const grow = db
      .prepare('SELECT * FROM grows WHERE id = ?')
      .get(req.params.growId) as GrowRow | undefined;
    if (!grow) {
      res.status(404).json({ error: 'Grow not found' });
      return;
    }

    const requestedSensors = parseSensorIdsQuery(req.query.sensors);
    const sensorIds =
      requestedSensors !== null
        ? requestedSensors
        : (
            db
              .prepare('SELECT id FROM sensors LIMIT ?')
              .all(MAX_ANALYTICS_SENSORS) as { id: string }[]
          ).map((s) => s.id);

    const timepoints = db
      .prepare('SELECT * FROM timepoints WHERE grow_id = ? ORDER BY scheduled_at')
      .all(req.params.growId);

    const media = db
      .prepare(
        'SELECT id, camera_id, source, s3_key, original_name, mime_type, captured_at FROM media WHERE grow_id = ? ORDER BY captured_at',
      )
      .all(req.params.growId);

    if (sensorIds.length === 0) {
      res.json({ grow, telemetry: [], timepoints, media });
      return;
    }

    const startDate = normalizeSqliteTimestamp(grow.start_date) || grow.start_date;
    const endDate = grow.end_date ? normalizeSqliteTimestamp(grow.end_date) : null;
    const groupFn = resolveGroupFn(req.query.resolution);

    const placeholders = sensorIds.map(() => '?').join(',');
    const rows = db
      .prepare(`
        SELECT sensor_id, AVG(value) as value, MIN(value) as value_min, MAX(value) as value_max,
          ${groupFn} as timestamp
        FROM telemetry
        WHERE sensor_id IN (${placeholders})
          AND value IS NOT NULL
          AND timestamp >= ? AND timestamp <= COALESCE(?, datetime('now'))
        GROUP BY sensor_id, ${groupFn}
        ORDER BY timestamp ASC
        LIMIT ?
      `)
      .all(...sensorIds, startDate, endDate, MAX_ANALYTICS_ROWS);

    res.json({ grow, telemetry: rows, timepoints, media });
  });

  app.get('/api/analytics/history', (req: Request, res: Response) => {
    const db = getDb();
    const { sensors, from, to, resolution = 'hour' } = req.query;

    const requestedSensors = parseSensorIdsQuery(sensors);
    const sensorIds =
      requestedSensors !== null
        ? requestedSensors
        : (
            db
              .prepare('SELECT id FROM sensors LIMIT ?')
              .all(MAX_ANALYTICS_SENSORS) as { id: string }[]
          ).map((s) => s.id);

    let normFrom: string | null = null;
    if (from !== undefined && from !== '') {
      normFrom = normalizeSqliteTimestamp(Array.isArray(from) ? from[0] : from);
      if (!normFrom) {
        res.status(400).json({ error: 'Invalid "from" timestamp' });
        return;
      }
    }

    let normTo: string | null = null;
    if (to !== undefined && to !== '') {
      normTo = normalizeSqliteTimestamp(Array.isArray(to) ? to[0] : to);
      if (!normTo) {
        res.status(400).json({ error: 'Invalid "to" timestamp' });
        return;
      }
    }

    if (sensorIds.length === 0) {
      res.json({ sensors: [], telemetry: [] });
      return;
    }

    const groupFn = resolveGroupFn(resolution);
    const placeholders = sensorIds.map(() => '?').join(',');
    const params: (string | number)[] = [...sensorIds];
    let whereTime = '';
    if (normFrom) {
      whereTime += ' AND timestamp >= ?';
      params.push(normFrom);
    }
    if (normTo) {
      whereTime += ' AND timestamp <= ?';
      params.push(normTo);
    }
    params.push(MAX_ANALYTICS_ROWS);

    const rows = db
      .prepare(`
        SELECT sensor_id, AVG(value) as value, MIN(value) as value_min, MAX(value) as value_max,
          ${groupFn} as timestamp
        FROM telemetry
        WHERE sensor_id IN (${placeholders})
          AND value IS NOT NULL${whereTime}
        GROUP BY sensor_id, ${groupFn}
        ORDER BY timestamp ASC
        LIMIT ?
      `)
      .all(...params);

    const sensorMeta = db
      .prepare(`SELECT id, name, unit, type FROM sensors WHERE id IN (${placeholders})`)
      .all(...sensorIds);

    res.json({ telemetry: rows, sensors: sensorMeta });
  });

  app.use(errorHandler);
  return app;
}

async function main(): Promise<void> {
  getDb();
  console.log('[DB] Database initialized');

  rebuildTopicMap();

  void ensureBucketWithRetry()
    .then(() => console.log('[S3] Bucket ready'))
    .catch((err: unknown) => {
      console.error(
        '[S3] Bucket check failed after retries:',
        err instanceof Error ? err.message : String(err),
      );
    });

  const app = createApp();

  try {
    await initMqtt();
    console.log('[MQTT] Subscriber active');
  } catch (err) {
    console.warn(
      '[MQTT] Initial connection failed, will retry:',
      err instanceof Error ? err.message : String(err),
    );
  }

  startTimepointChecker();
  console.log('[TP-CHECK] Timepoint checker started');

  startScheduler();
  console.log('[Scheduler] Actuator scheduler started');

  startStorageMonitor();
  console.log('[Storage] Disk monitor started');

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`[API] plant.io API listening on port ${PORT}`);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[API] Received ${signal}, starting graceful shutdown...`);

    const forceTimer = setTimeout(() => {
      console.error('[API] Graceful shutdown timed out after 10s, forcing exit');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    try {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      stopScheduler();
      stopTimepointChecker();
      stopStorageMonitor();
      await stopMqtt();
      closeDb();
      console.log('[API] Graceful shutdown complete');
      process.exit(0);
    } catch (err) {
      console.error('[API] Error during shutdown:', err);
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[API] Fatal startup error:', err);
    process.exit(1);
  });
}
