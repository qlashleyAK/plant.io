import Database from 'better-sqlite3';
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  CreateBucketCommand,
} from '@aws-sdk/client-s3';
import mqtt, { MqttClient, IClientOptions } from 'mqtt';
import crypto from 'crypto';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  CameraRecord,
  ValidatedCaptureSource,
  clampIntervalSeconds,
  computeBackoffMs,
  formatFilenameTimestamp,
  formatSqliteUtc,
  isValidJpeg,
  sanitizeFilenameSegment,
  validateCaptureCamera,
} from './validation';

const POLL_INTERVAL_MS = 10_000;
const TMP_DIR = '/tmp/captures';
const HEARTBEAT_PATH = '/tmp/capture-heartbeat';
const MAX_CAPTURE_BYTES = 25 * 1024 * 1024; // 25 MB
const IP_FETCH_TIMEOUT_MS = 15_000;
const FFMPEG_TIMEOUT_MS = 30_000;
const FFMPEG_KILL_GRACE_MS = 3_000;
const MAX_STDERR_BYTES = 64 * 1024;
const SHUTDOWN_DRAIN_TIMEOUT_MS = 10_000;
const MQTT_CLOSE_TIMEOUT_MS = 3_000;
const SQLITE_BUSY_TIMEOUT_MS = 15_000;

const FORBIDDEN_S3_SECRETS = new Set(['change-me']);
const FORBIDDEN_SECRET_PREFIX = 'REDACTED_';

interface CaptureConfig {
  dbPath: string;
  mqttBroker: string;
  mqttUsername?: string;
  mqttPassword?: string;
  s3Endpoint: string;
  s3AccessKey: string;
  s3SecretKey: string;
  s3Bucket: string;
  s3Region: string;
  maxConcurrentCaptures: number;
}

interface DueScheduleRow {
  id: string;
  camera_id: string;
  grow_id: string | null;
  interval_seconds: number;
  enabled: number;
  last_capture_at: string | null;
  next_capture_at: string | null;
  camera_name: string;
  camera_type: string;
  camera_url: string | null;
  device_index: number | null;
  resolution_w: number | null;
  resolution_h: number | null;
  camera_enabled: number;
}

interface CaptureTriggerPayload {
  camera_id?: unknown;
  grow_id?: unknown;
  timepoint_id?: unknown;
  source?: unknown;
  automation_id?: unknown;
}

class ConcurrencySemaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {}

  async acquire(): Promise<() => void> {
    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return this.createReleaser();
    }
    await new Promise<void>((resolve) => {
      this.queue.push(resolve);
    });
    this.active += 1;
    return this.createReleaser();
  }

  private createReleaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      const next = this.queue.shift();
      if (next) next();
    };
  }
}

let config: CaptureConfig | undefined;
let s3Client: S3Client | undefined;
let db: Database.Database | undefined;
let mqttClient: MqttClient | undefined;
let captureSemaphore: ConcurrencySemaphore | undefined;

let pollTimer: NodeJS.Timeout | null = null;
let isShuttingDown = false;
let shutdownPromise: Promise<void> | null = null;

const inFlightCameras = new Set<string>();
const activeCaptureTasks = new Set<Promise<void>>();
const consecutiveFailuresBySchedule = new Map<string, number>();
const retryNotBeforeBySchedule = new Map<string, number>();
const shutdownAbortController = new AbortController();

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return err.stack || err.message;
  }
  return String(err);
}

function asOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function sleepAbortable(ms: number): Promise<void> {
  if (isShuttingDown || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      shutdownAbortController.signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    shutdownAbortController.signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function loadConfig(): CaptureConfig {
  const s3SecretKey = process.env.S3_SECRET_KEY?.trim() ?? '';
  if (
    !s3SecretKey ||
    FORBIDDEN_S3_SECRETS.has(s3SecretKey.toLowerCase()) ||
    s3SecretKey.toUpperCase().startsWith(FORBIDDEN_SECRET_PREFIX)
  ) {
    throw new Error(
      'S3_SECRET_KEY must be set to a strong non-placeholder secret (refusing to start with missing or default secret)',
    );
  }

  const parsedConcurrency = Number.parseInt(process.env.MAX_CONCURRENT_CAPTURES || '3', 10);
  const maxConcurrentCaptures =
    Number.isInteger(parsedConcurrency) && parsedConcurrency >= 1 && parsedConcurrency <= 16
      ? parsedConcurrency
      : 3;

  return {
    dbPath: process.env.DATABASE_PATH || '/app/data/plantio.db',
    mqttBroker: process.env.MQTT_BROKER || 'mqtt://localhost:1883',
    mqttUsername: asOptionalString(process.env.MQTT_USERNAME),
    mqttPassword: asOptionalString(process.env.MQTT_PASSWORD),
    s3Endpoint: process.env.S3_ENDPOINT || 'http://localhost:9000',
    s3AccessKey: process.env.S3_ACCESS_KEY || 'plantio',
    s3SecretKey,
    s3Bucket: process.env.S3_BUCKET || 'plantio-media',
    s3Region: process.env.S3_REGION || 'us-east-1',
    maxConcurrentCaptures,
  };
}

function getConfig(): CaptureConfig {
  if (!config) {
    config = loadConfig();
  }
  return config;
}

function getS3(): S3Client {
  if (!s3Client) {
    const cfg = getConfig();
    s3Client = new S3Client({
      endpoint: cfg.s3Endpoint,
      region: cfg.s3Region,
      credentials: {
        accessKeyId: cfg.s3AccessKey,
        secretAccessKey: cfg.s3SecretKey,
      },
      forcePathStyle: true,
    });
  }
  return s3Client;
}

function getDb(): Database.Database {
  if (!db) {
    const cfg = getConfig();
    db = new Database(cfg.dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma(`busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    db.pragma('synchronous = NORMAL');
  }
  return db;
}

function getSemaphore(): ConcurrencySemaphore {
  if (!captureSemaphore) {
    captureSemaphore = new ConcurrencySemaphore(getConfig().maxConcurrentCaptures);
  }
  return captureSemaphore;
}

function isRetryableSqliteError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  const code = e.code ?? '';
  const msg = e.message ?? '';
  return (
    code === 'SQLITE_BUSY' ||
    code === 'SQLITE_LOCKED' ||
    code.startsWith('SQLITE_BUSY_') ||
    /database is locked|database is busy/i.test(msg)
  );
}

function isMissingSchemaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const msg = (err as { message?: string }).message ?? '';
  return /no such table:\s*(capture_schedules|cameras|observations|media)/i.test(msg);
}

async function withSqliteRetry<T>(
  operation: () => T,
  label: string,
  maxAttempts = 5,
): Promise<T> {
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return operation();
    } catch (err) {
      if (isRetryableSqliteError(err) && attempt < maxAttempts && !isShuttingDown) {
        const delayMs = Math.min(2000, 100 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 50);
        console.warn(`[DB] ${label} hit SQLITE_BUSY (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms`);
        await sleepAbortable(delayMs);
        continue;
      }
      throw err;
    }
  }
}

async function waitForDatabaseSchema(maxAttempts = 12): Promise<void> {
  const requiredTables = ['cameras', 'capture_schedules', 'observations', 'media'];
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (isShuttingDown) return;
    try {
      const database = getDb();
      const rows = database
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${requiredTables.map(() => '?').join(', ')})`,
        )
        .all(...requiredTables) as Array<{ name: string }>;

      if (rows.length === requiredTables.length) {
        return;
      }

      const present = new Set(rows.map((r) => r.name));
      const missing = requiredTables.filter((t) => !present.has(t));
      if (attempt === maxAttempts) {
        throw new Error(`Database schema not ready after ${maxAttempts} attempts (missing: ${missing.join(', ')})`);
      }

      const delayMs = Math.min(10_000, 1_000 * Math.pow(2, Math.min(attempt - 1, 4)));
      console.warn(
        `[DB] Waiting for schema tables (${missing.join(', ')}) (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms`,
      );
      await sleepAbortable(delayMs);
    } catch (err) {
      if (attempt === maxAttempts || (!isRetryableSqliteError(err) && !isMissingSchemaError(err))) {
        throw err;
      }
      const delayMs = Math.min(10_000, 1_000 * Math.pow(2, Math.min(attempt - 1, 4)));
      console.warn(`[DB] Schema readiness check failed (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms: ${formatError(err)}`);
      await sleepAbortable(delayMs);
    }
  }
}

function getS3StatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  return (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
}

function isBucketNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    name?: string;
    Code?: string;
    code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    e.$metadata?.httpStatusCode === 404 ||
    e.name === 'NotFound' ||
    e.name === 'NoSuchBucket' ||
    e.Code === 'NotFound' ||
    e.Code === 'NoSuchBucket' ||
    e.code === 'NotFound' ||
    e.code === 'NoSuchBucket'
  );
}

function isBucketAlreadyExistsError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    e.$metadata?.httpStatusCode === 409 ||
    e.name === 'BucketAlreadyOwnedByYou' ||
    e.name === 'BucketAlreadyExists' ||
    e.Code === 'BucketAlreadyOwnedByYou' ||
    e.Code === 'BucketAlreadyExists'
  );
}

async function ensureBucket(maxAttempts = 8): Promise<void> {
  const s3 = getS3();
  const bucket = getConfig().s3Bucket;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (isShuttingDown) return;
    try {
      await s3.send(new HeadBucketCommand({ Bucket: bucket }));
      return;
    } catch (err) {
      if (isBucketNotFoundError(err)) {
        try {
          await s3.send(new CreateBucketCommand({ Bucket: bucket }));
          console.log(`[S3] Created bucket: ${bucket}`);
          return;
        } catch (createErr) {
          if (isBucketAlreadyExistsError(createErr)) {
            return;
          }
          if (attempt === maxAttempts) {
            throw createErr;
          }
          const delayMs = Math.min(16_000, 1_000 * Math.pow(2, attempt - 1));
          console.warn(
            `[S3] CreateBucket failed (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms: ${formatError(createErr)}`,
          );
          await sleepAbortable(delayMs);
          continue;
        }
      }

      const statusCode = getS3StatusCode(err);
      if (statusCode === 401 || statusCode === 403) {
        throw new Error(`S3 access denied for bucket "${bucket}" (HTTP ${statusCode}): ${formatError(err)}`);
      }

      if (attempt === maxAttempts) {
        throw err;
      }

      const delayMs = Math.min(16_000, 1_000 * Math.pow(2, attempt - 1));
      console.warn(
        `[S3] HeadBucket failed (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms: ${formatError(err)}`,
      );
      await sleepAbortable(delayMs);
    }
  }
}

async function sweepTmpDir(): Promise<void> {
  await fs.promises.mkdir(TMP_DIR, { recursive: true });
  const entries = await fs.promises.readdir(TMP_DIR, { withFileTypes: true });
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const targetPath = path.join(TMP_DIR, entry.name);
    try {
      await fs.promises.unlink(targetPath);
      removed += 1;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`[CAPTURE] Failed to remove stale temp file ${targetPath}:`, formatError(err));
      }
    }
  }
  if (removed > 0) {
    console.log(`[CAPTURE] Swept ${removed} stale temporary file(s) from ${TMP_DIR}`);
  }
}

async function writeHeartbeat(): Promise<void> {
  try {
    await fs.promises.writeFile(HEARTBEAT_PATH, `${Date.now()}\n`, 'utf8');
  } catch (err) {
    console.warn('[CAPTURE] Failed to write heartbeat file:', formatError(err));
  }
}

async function fetchIpSnapshot(url: string): Promise<Buffer> {
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(IP_FETCH_TIMEOUT_MS),
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`IP camera HTTP ${response.status} ${response.statusText}`);
  }

  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_CAPTURE_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(
        `IP camera response exceeds maximum allowed size (${declaredLength} > ${MAX_CAPTURE_BYTES} bytes)`,
      );
    }
  }

  if (!response.body) {
    throw new Error('IP camera response body is empty');
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > MAX_CAPTURE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error(
          `IP camera stream exceeded maximum allowed size (${MAX_CAPTURE_BYTES} bytes)`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, totalBytes);
}

function spawnFfmpeg(args: string[], timeoutMs = FFMPEG_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, {
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let killEscalationTimer: NodeJS.Timeout | null = null;

    const cleanupTimers = () => {
      clearTimeout(timeoutTimer);
      if (killEscalationTimer) {
        clearTimeout(killEscalationTimer);
        killEscalationTimer = null;
      }
    };

    const getStderrSummary = (): string => {
      if (stderrChunks.length === 0) return '';
      return Buffer.concat(stderrChunks, stderrBytes).toString('utf8').trim();
    };

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes >= MAX_STDERR_BYTES) return;
      const remaining = MAX_STDERR_BYTES - stderrBytes;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      stderrChunks.push(slice);
      stderrBytes += slice.length;
    });

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killEscalationTimer = setTimeout(() => {
        if (!settled) {
          child.kill('SIGKILL');
        }
      }, FFMPEG_KILL_GRACE_MS);
    }, timeoutMs);

    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      reject(new Error(`Failed to spawn ffmpeg: ${err.message}`));
    });

    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      cleanupTimers();

      const stderrText = getStderrSummary();
      if (timedOut) {
        reject(
          new Error(
            `ffmpeg timed out after ${timeoutMs}ms${stderrText ? ` | stderr: ${stderrText}` : ''}`,
          ),
        );
        return;
      }

      if (code !== 0) {
        reject(
          new Error(
            `ffmpeg exited with code ${code ?? 'null'}${signal ? ` (signal ${signal})` : ''}${stderrText ? ` | stderr: ${stderrText}` : ''}`,
          ),
        );
        return;
      }

      resolve();
    });
  });
}

function buildFfmpegArgs(source: Exclude<ValidatedCaptureSource, { type: 'ip' }>, tmpFile: string): string[] {
  if (source.type === 'usb') {
    return [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'v4l2',
      '-video_size',
      `${source.resolutionW}x${source.resolutionH}`,
      '-i',
      source.devicePath,
      '-frames:v',
      '1',
      '-q:v',
      '2',
      tmpFile,
    ];
  }

  if (source.type === 'rtsp') {
    return [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-protocol_whitelist',
      'tcp,udp,rtp,rtsp,rtsp_tls',
      '-rw_timeout',
      '15000000',
      '-rtsp_transport',
      'tcp',
      '-i',
      source.url,
      '-frames:v',
      '1',
      '-q:v',
      '2',
      tmpFile,
    ];
  }

  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-protocol_whitelist',
    'http,https,tcp,tls,crypto',
    '-rw_timeout',
    '15000000',
    '-i',
    source.url,
    '-frames:v',
    '1',
    '-q:v',
    '2',
    tmpFile,
  ];
}

export async function captureFromSource(camera: CameraRecord): Promise<Buffer> {
  const validation = validateCaptureCamera(camera);
  if (!validation.ok) {
    throw new Error(`Invalid camera configuration for "${camera.name}": ${validation.error}`);
  }

  const { source } = validation;
  let buffer: Buffer;

  if (source.type === 'ip') {
    buffer = await fetchIpSnapshot(source.url);
  } else {
    await fs.promises.mkdir(TMP_DIR, { recursive: true });
    const tmpFile = path.join(TMP_DIR, `${crypto.randomUUID()}.jpg`);

    try {
      const ffmpegArgs = buildFfmpegArgs(source, tmpFile);
      await spawnFfmpeg(ffmpegArgs, FFMPEG_TIMEOUT_MS);

      const stat = await fs.promises.stat(tmpFile);
      if (stat.size > MAX_CAPTURE_BYTES) {
        throw new Error(
          `Captured image exceeds maximum allowed size (${stat.size} > ${MAX_CAPTURE_BYTES} bytes)`,
        );
      }

      buffer = await fs.promises.readFile(tmpFile);
    } finally {
      try {
        await fs.promises.unlink(tmpFile);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn(`[CAPTURE] Failed to clean up temp file ${tmpFile}:`, formatError(err));
        }
      }
    }
  }

  if (!isValidJpeg(buffer)) {
    throw new Error(
      `Captured payload from camera "${camera.name}" is not a valid JPEG (${buffer.length} bytes)`,
    );
  }

  return buffer;
}

async function rollbackS3Object(s3Key: string): Promise<void> {
  try {
    await getS3().send(
      new DeleteObjectCommand({
        Bucket: getConfig().s3Bucket,
        Key: s3Key,
      }),
    );
  } catch (rollbackErr) {
    console.error(`[S3] Rollback delete failed for ${s3Key}:`, formatError(rollbackErr));
  }
}

async function runLockedCapture(cameraId: string, task: () => Promise<void>): Promise<void> {
  if (isShuttingDown) return;

  if (inFlightCameras.has(cameraId)) {
    console.log(`[CAPTURE] Skipping camera ${cameraId}: capture already in flight`);
    return;
  }

  inFlightCameras.add(cameraId);

  const trackedPromise = (async () => {
    let releaseSlot: (() => void) | null = null;
    try {
      releaseSlot = await getSemaphore().acquire();
      if (isShuttingDown) return;
      await task();
    } finally {
      if (releaseSlot) releaseSlot();
      inFlightCameras.delete(cameraId);
    }
  })();

  activeCaptureTasks.add(trackedPromise);
  try {
    await trackedPromise;
  } finally {
    activeCaptureTasks.delete(trackedPromise);
  }
}

async function processSchedule(schedule: DueScheduleRow, camera: CameraRecord): Promise<void> {
  const database = getDb();
  const cfg = getConfig();
  const captureDate = new Date();
  const captureTime = formatSqliteUtc(captureDate);
  const mediaId = crypto.randomUUID();
  const observationId = crypto.randomUUID();
  const safeIntervalSeconds = clampIntervalSeconds(schedule.interval_seconds);

  console.log(`[CAPTURE] Camera "${camera.name}" (${camera.type}) -> schedule ${schedule.id}`);

  try {
    const imageBuffer = await captureFromSource(camera);

    const s3Key = `captures/${camera.id}/${captureTime.slice(0, 10)}/${mediaId}.jpg`;
    const checksum = crypto.createHash('sha256').update(imageBuffer).digest('hex');
    const originalName = `${sanitizeFilenameSegment(camera.name)}_${formatFilenameTimestamp(captureDate)}.jpg`;
    const captureSettings = JSON.stringify({
      camera_type: camera.type,
      resolution_w: camera.resolution_w ?? null,
      resolution_h: camera.resolution_h ?? null,
      schedule_id: schedule.id,
    });

    await getS3().send(
      new PutObjectCommand({
        Bucket: cfg.s3Bucket,
        Key: s3Key,
        Body: imageBuffer,
        ContentType: 'image/jpeg',
      }),
    );

    const nextCapture = formatSqliteUtc(new Date(Date.now() + safeIntervalSeconds * 1000));

    try {
      await withSqliteRetry(() => {
        const persistCapture = database.transaction(() => {
          database
            .prepare(`
              INSERT INTO observations (
                id, grow_id, observed_at, source, schema_version, metadata
              ) VALUES (?, ?, ?, 'scheduled_capture', 1, ?)
            `)
            .run(
              observationId,
              schedule.grow_id || null,
              captureTime,
              JSON.stringify({ camera_id: camera.id, schedule_id: schedule.id }),
            );

          database
            .prepare(`
              INSERT INTO media (
                id, grow_id, observation_id, camera_id, source, s3_key, s3_bucket,
                original_name, mime_type, size, checksum_sha256, capture_settings,
                trigger_type, trigger_id, schema_version, captured_at
              )
              VALUES (?, ?, ?, ?, 'auto_capture', ?, ?, ?, 'image/jpeg', ?, ?, ?, 'schedule', ?, 1, ?)
            `)
            .run(
              mediaId,
              schedule.grow_id || null,
              observationId,
              camera.id,
              s3Key,
              cfg.s3Bucket,
              originalName,
              imageBuffer.length,
              checksum,
              captureSettings,
              schedule.id,
              captureTime,
            );

          database
            .prepare(`
              UPDATE capture_schedules
              SET last_capture_at = ?, next_capture_at = ?
              WHERE id = ?
            `)
            .run(captureTime, nextCapture, schedule.id);
        });

        persistCapture.immediate();
      }, `processSchedule(${schedule.id})`);
    } catch (dbErr) {
      await rollbackS3Object(s3Key);
      throw dbErr;
    }

    consecutiveFailuresBySchedule.delete(schedule.id);
    retryNotBeforeBySchedule.delete(schedule.id);

    if (mqttClient?.connected) {
      mqttClient.publish(
        `pio/capture/${camera.id}`,
        JSON.stringify({
          camera_id: camera.id,
          media_id: mediaId,
          observation_id: observationId,
          s3_key: s3Key,
          captured_at: captureTime,
          size: imageBuffer.length,
          checksum_sha256: checksum,
        }),
      );
    }

    console.log(`[CAPTURE] OK: ${s3Key} (${(imageBuffer.length / 1024).toFixed(0)} KB)`);
  } catch (err) {
    const failures = (consecutiveFailuresBySchedule.get(schedule.id) ?? 0) + 1;
    consecutiveFailuresBySchedule.set(schedule.id, failures);
    const backoffMs = computeBackoffMs(failures, safeIntervalSeconds);
    const retryAt = new Date(Date.now() + backoffMs);
    retryNotBeforeBySchedule.set(schedule.id, retryAt.getTime());

    console.error(
      `[CAPTURE] FAILED camera "${camera.name}" (schedule ${schedule.id}, failures=${failures}, backoff=${Math.round(backoffMs / 1000)}s):`,
      formatError(err),
    );

    try {
      const nextRetryUtc = formatSqliteUtc(retryAt);
      await withSqliteRetry(() => {
        const updateBackoff = database.transaction(() => {
          database
            .prepare('UPDATE capture_schedules SET next_capture_at = ? WHERE id = ?')
            .run(nextRetryUtc, schedule.id);
        });
        updateBackoff.immediate();
      }, `backoffSchedule(${schedule.id})`);
    } catch (backoffDbErr) {
      console.warn(
        `[CAPTURE] Could not persist backoff next_capture_at for schedule ${schedule.id} (in-memory backoff active):`,
        formatError(backoffDbErr),
      );
    }
  }
}

async function processOnDemandCapture(
  camera: CameraRecord,
  growId?: string,
  timepointId?: string,
  source?: string,
  triggerId?: string,
): Promise<void> {
  const database = getDb();
  const cfg = getConfig();
  const captureDate = new Date();
  const captureTime = formatSqliteUtc(captureDate);
  const mediaId = crypto.randomUUID();
  const observationId = crypto.randomUUID();

  console.log(
    `[CAPTURE] On-demand: camera "${camera.name}" (${camera.type}), source=${source || 'manual'}`,
  );

  try {
    const imageBuffer = await captureFromSource(camera);

    const s3Key = `captures/${camera.id}/${captureTime.slice(0, 10)}/${mediaId}.jpg`;
    const checksum = crypto.createHash('sha256').update(imageBuffer).digest('hex');
    const triggerType = source || (timepointId ? 'timepoint' : 'manual');
    const originalName = `${sanitizeFilenameSegment(camera.name)}_${formatFilenameTimestamp(captureDate)}.jpg`;
    const captureSettings = JSON.stringify({
      camera_type: camera.type,
      resolution_w: camera.resolution_w ?? null,
      resolution_h: camera.resolution_h ?? null,
    });

    await getS3().send(
      new PutObjectCommand({
        Bucket: cfg.s3Bucket,
        Key: s3Key,
        Body: imageBuffer,
        ContentType: 'image/jpeg',
      }),
    );

    try {
      await withSqliteRetry(() => {
        const persistCapture = database.transaction(() => {
          database
            .prepare(`
              INSERT INTO observations (
                id, grow_id, timepoint_id, observed_at, source, schema_version, metadata
              ) VALUES (?, ?, ?, ?, ?, 1, ?)
            `)
            .run(
              observationId,
              growId || null,
              timepointId || null,
              captureTime,
              triggerType,
              JSON.stringify({ camera_id: camera.id, trigger_id: triggerId || null }),
            );

          database
            .prepare(`
              INSERT INTO media (
                id, grow_id, timepoint_id, observation_id, camera_id, source,
                s3_key, s3_bucket, original_name, mime_type, size, checksum_sha256,
                capture_settings, trigger_type, trigger_id, schema_version, captured_at
              )
              VALUES (?, ?, ?, ?, ?, 'auto_capture', ?, ?, ?, 'image/jpeg', ?, ?, ?, ?, ?, 1, ?)
            `)
            .run(
              mediaId,
              growId || null,
              timepointId || null,
              observationId,
              camera.id,
              s3Key,
              cfg.s3Bucket,
              originalName,
              imageBuffer.length,
              checksum,
              captureSettings,
              triggerType,
              triggerId || null,
              captureTime,
            );
        });

        persistCapture.immediate();
      }, `processOnDemandCapture(${camera.id})`);
    } catch (dbErr) {
      await rollbackS3Object(s3Key);
      throw dbErr;
    }

    if (mqttClient?.connected) {
      mqttClient.publish(
        `pio/capture/${camera.id}`,
        JSON.stringify({
          camera_id: camera.id,
          media_id: mediaId,
          observation_id: observationId,
          s3_key: s3Key,
          captured_at: captureTime,
          size: imageBuffer.length,
          checksum_sha256: checksum,
          source: source || 'manual',
          trigger_id: triggerId || null,
        }),
      );
    }

    console.log(`[CAPTURE] On-demand OK: ${s3Key} (${(imageBuffer.length / 1024).toFixed(0)} KB)`);
  } catch (err) {
    console.error(`[CAPTURE] On-demand FAILED camera "${camera.name}":`, formatError(err));
  }
}

async function pollSchedules(): Promise<void> {
  if (isShuttingDown) return;

  const database = getDb();
  const now = formatSqliteUtc(new Date());

  let dueSchedules: DueScheduleRow[];
  try {
    dueSchedules = await withSqliteRetry(
      () =>
        database
          .prepare(`
            SELECT cs.id, cs.camera_id, cs.grow_id, cs.interval_seconds, cs.enabled,
                   cs.last_capture_at, cs.next_capture_at,
                   c.name AS camera_name, c.type AS camera_type, c.url AS camera_url,
                   c.device_index, c.resolution_w, c.resolution_h, c.enabled AS camera_enabled
            FROM capture_schedules cs
            JOIN cameras c ON cs.camera_id = c.id
            WHERE cs.enabled = 1 AND c.enabled = 1
              AND (cs.next_capture_at IS NULL OR cs.next_capture_at <= ?)
          `)
          .all(now) as DueScheduleRow[],
      'pollSchedules',
    );
  } catch (err) {
    if (isMissingSchemaError(err)) {
      console.warn('[DB] capture_schedules table not ready yet; skipping poll tick');
      return;
    }
    throw err;
  }

  const nowMs = Date.now();
  const eligible = dueSchedules.filter((sched) => {
    const retryNotBefore = retryNotBeforeBySchedule.get(sched.id);
    return !retryNotBefore || nowMs >= retryNotBefore;
  });

  if (eligible.length === 0) return;

  await Promise.allSettled(
    eligible.map((sched) => {
      const camera: CameraRecord = {
        id: sched.camera_id,
        name: sched.camera_name,
        type: sched.camera_type,
        url: sched.camera_url,
        device_index: sched.device_index,
        resolution_w: sched.resolution_w,
        resolution_h: sched.resolution_h,
        enabled: sched.camera_enabled,
      };
      return runLockedCapture(camera.id, () => processSchedule(sched, camera));
    }),
  );
}

function scheduleNextPoll(): void {
  if (isShuttingDown) return;
  pollTimer = setTimeout(() => {
    pollTimer = null;
    void runPollTick();
  }, POLL_INTERVAL_MS);
}

async function runPollTick(): Promise<void> {
  if (isShuttingDown) return;
  await writeHeartbeat();
  try {
    await pollSchedules();
  } catch (err) {
    console.error('[CAPTURE] Poll error:', formatError(err));
  } finally {
    await writeHeartbeat();
    scheduleNextPoll();
  }
}

async function handleMqttTrigger(payload: Buffer): Promise<void> {
  if (isShuttingDown) return;

  let parsed: CaptureTriggerPayload;
  try {
    parsed = JSON.parse(payload.toString('utf8')) as CaptureTriggerPayload;
  } catch (err) {
    console.error('[CAPTURE] Trigger payload is not valid JSON:', formatError(err));
    return;
  }

  const cameraId = asOptionalString(parsed.camera_id);
  if (!cameraId) {
    console.warn('[CAPTURE] Trigger missing valid camera_id');
    return;
  }

  const growId = asOptionalString(parsed.grow_id);
  const timepointId = asOptionalString(parsed.timepoint_id);
  const source = asOptionalString(parsed.source);
  const automationId = asOptionalString(parsed.automation_id);

  let camera: CameraRecord | undefined;
  try {
    camera = await withSqliteRetry(
      () =>
        getDb()
          .prepare(
            'SELECT id, name, type, url, device_index, resolution_w, resolution_h, enabled FROM cameras WHERE id = ? AND enabled = 1',
          )
          .get(cameraId) as CameraRecord | undefined,
      `lookupCamera(${cameraId})`,
    );
  } catch (err) {
    console.error(`[CAPTURE] Trigger camera lookup failed for ${cameraId}:`, formatError(err));
    return;
  }

  if (!camera) {
    console.warn(`[CAPTURE] Trigger: camera ${cameraId} not found or disabled`);
    return;
  }

  await runLockedCapture(camera.id, () =>
    processOnDemandCapture(camera, growId, timepointId, source, automationId || timepointId),
  );
}

async function closeMqttCleanly(): Promise<void> {
  const client = mqttClient;
  if (!client) return;
  mqttClient = undefined;

  if (client.connected) {
    try {
      client.publish('pio/status/capture', 'offline', { retain: true, qos: 1 });
    } catch (err) {
      console.warn('[MQTT] Failed to publish offline status:', formatError(err));
    }
  }

  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      client.end(true);
      finish();
    }, MQTT_CLOSE_TIMEOUT_MS);

    client.end(false, {}, () => finish());
  });
}

async function shutdown(signal: string): Promise<void> {
  if (shutdownPromise) {
    return shutdownPromise;
  }

  isShuttingDown = true;
  shutdownAbortController.abort();
  console.log(`[CAPTURE] Received ${signal}, shutting down gracefully...`);

  shutdownPromise = (async () => {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }

    if (activeCaptureTasks.size > 0) {
      console.log(`[CAPTURE] Waiting for ${activeCaptureTasks.size} in-flight capture(s)...`);
      await Promise.race([
        Promise.allSettled([...activeCaptureTasks]),
        new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_DRAIN_TIMEOUT_MS)),
      ]);
    }

    await closeMqttCleanly();

    if (db) {
      try {
        db.close();
        console.log('[DB] Closed');
      } catch (err) {
        console.error('[DB] Error closing database:', formatError(err));
      }
      db = undefined;
    }

    console.log('[CAPTURE] Shutdown complete');
    process.exit(0);
  })();

  return shutdownPromise;
}

export async function main(): Promise<void> {
  console.log('[CAPTURE] plant.io Capture Service starting...');

  const cfg = loadConfig();
  config = cfg;
  captureSemaphore = new ConcurrencySemaphore(cfg.maxConcurrentCaptures);

  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });

  await sweepTmpDir();

  await ensureBucket();
  if (isShuttingDown) return;
  console.log('[S3] Bucket ready');

  getDb();
  await waitForDatabaseSchema();
  if (isShuttingDown) return;
  console.log('[DB] Connected and schema ready');

  const mqttOptions: IClientOptions = {
    clientId: `pio-capture-${crypto.randomUUID().slice(0, 8)}`,
    will: {
      topic: 'pio/status/capture',
      payload: Buffer.from('offline'),
      qos: 1,
      retain: true,
    },
    reconnectPeriod: 5_000,
  };
  if (cfg.mqttUsername) {
    mqttOptions.username = cfg.mqttUsername;
  }
  if (cfg.mqttPassword) {
    mqttOptions.password = cfg.mqttPassword;
  }

  mqttClient = mqtt.connect(cfg.mqttBroker, mqttOptions);

  mqttClient.on('connect', () => {
    console.log('[MQTT] Connected');
    mqttClient?.publish('pio/status/capture', 'online', { retain: true, qos: 1 });
    mqttClient?.subscribe('pio/capture/trigger', (err) => {
      if (err) {
        console.error('[MQTT] Subscribe error:', formatError(err));
      } else {
        console.log('[MQTT] Subscribed to pio/capture/trigger');
      }
    });
  });

  mqttClient.on('message', (topic, payload) => {
    if (topic === 'pio/capture/trigger') {
      void handleMqttTrigger(payload).catch((err) => {
        console.error('[CAPTURE] Trigger handler error:', formatError(err));
      });
    }
  });

  mqttClient.on('error', (err) => {
    console.error('[MQTT] Error:', formatError(err));
  });

  console.log(
    `[CAPTURE] Polling every ${POLL_INTERVAL_MS / 1000}s for due schedules (max concurrency: ${cfg.maxConcurrentCaptures})`,
  );

  await runPollTick();
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[CAPTURE] Fatal startup error:', formatError(err));
    process.exit(1);
  });
}
