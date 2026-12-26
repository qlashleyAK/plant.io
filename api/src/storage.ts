import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getDatabasePath, getDb } from './database';
import { getMqttClient } from './mqtt';
import { sendPushNotifications } from './push';
import { deleteManyFromS3, S3_BUCKET } from './s3';
import { formatSqliteUtc } from './utils/time';

export interface DataPolicy {
  telemetry_retention_days: number;
  media_retention_days: number;
  disk_warning_percent: number;
  disk_critical_percent: number;
  auto_prune_enabled: boolean;
  preserve_active_grow_media: boolean;
}

export interface PruneOptions {
  older_than_days: number;
  telemetry: boolean;
  media: boolean;
  preserve_active_grow_media: boolean;
  dry_run: boolean;
}

const DEFAULT_POLICY: DataPolicy = {
  telemetry_retention_days: 30,
  media_retention_days: 90,
  disk_warning_percent: 80,
  disk_critical_percent: 90,
  auto_prune_enabled: false,
  preserve_active_grow_media: true,
};

const SETTING_KEYS = Object.keys(DEFAULT_POLICY) as (keyof DataPolicy)[];
const TELEMETRY_PRUNE_BATCH = 2_000;

let maintenanceActive = false;

export function isMaintenanceRunning(): boolean {
  return maintenanceActive;
}

export async function withMaintenanceLock<T>(
  operation: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  if (maintenanceActive) {
    throw new Error(
      `Cannot start ${operation}: another storage maintenance operation is already in progress`,
    );
  }
  maintenanceActive = true;
  try {
    return await fn();
  } finally {
    maintenanceActive = false;
  }
}

function fileSize(filePath: string): number {
  if (filePath === ':memory:') return 0;
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function parseSetting<K extends keyof DataPolicy>(key: K, value: string): DataPolicy[K] {
  if (key === 'auto_prune_enabled' || key === 'preserve_active_grow_media') {
    if (value === 'true') return true as DataPolicy[K];
    if (value === 'false') return false as DataPolicy[K];
    return DEFAULT_POLICY[key];
  }
  const trimmed = value.trim();
  if (!trimmed) return DEFAULT_POLICY[key];
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_POLICY[key];
  }
  return parsed as DataPolicy[K];
}

export function getDataPolicy(): DataPolicy {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT key, value FROM app_settings WHERE key IN (${SETTING_KEYS.map(() => '?').join(',')})`,
    )
    .all(...SETTING_KEYS) as { key: keyof DataPolicy; value: string }[];

  const policy = { ...DEFAULT_POLICY };
  for (const row of rows) {
    if (SETTING_KEYS.includes(row.key)) {
      (policy[row.key] as number | boolean) = parseSetting(row.key, row.value);
    }
  }
  return policy;
}

export function updateDataPolicy(input: Partial<DataPolicy>): DataPolicy {
  const current = getDataPolicy();
  const next: DataPolicy = { ...current, ...input };

  for (const key of ['telemetry_retention_days', 'media_retention_days'] as const) {
    if (!Number.isInteger(next[key]) || next[key] < 1 || next[key] > 3650) {
      throw new Error(`${key} must be an integer from 1 to 3650`);
    }
  }
  if (
    !Number.isFinite(next.disk_warning_percent) ||
    next.disk_warning_percent < 50 ||
    next.disk_warning_percent > 95
  ) {
    throw new Error('disk_warning_percent must be from 50 to 95');
  }
  if (
    !Number.isFinite(next.disk_critical_percent) ||
    next.disk_critical_percent <= next.disk_warning_percent ||
    next.disk_critical_percent > 99
  ) {
    throw new Error('disk_critical_percent must be greater than warning and at most 99');
  }
  if (
    typeof next.auto_prune_enabled !== 'boolean' ||
    typeof next.preserve_active_grow_media !== 'boolean'
  ) {
    throw new Error('auto-prune settings must be boolean');
  }

  const db = getDb();
  const upsert = db.prepare(`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);
  db.transaction(() => {
    for (const key of SETTING_KEYS) {
      upsert.run(key, String(next[key]));
    }
  })();
  return next;
}

export function getStorageStatus() {
  const dbPath = getDatabasePath();
  const fsDir = dbPath === ':memory:' ? process.cwd() : path.dirname(dbPath);
  const stats = fs.statfsSync(fsDir);
  const totalBytes = stats.blocks * stats.bsize;
  const freeBytes = stats.bavail * stats.bsize;
  const usedPercent = totalBytes > 0 ? ((totalBytes - freeBytes) / totalBytes) * 100 : 0;
  const policy = getDataPolicy();
  const level: 'ok' | 'warning' | 'critical' =
    usedPercent >= policy.disk_critical_percent
      ? 'critical'
      : usedPercent >= policy.disk_warning_percent
        ? 'warning'
        : 'ok';
  const db = getDb();
  const telemetryHighWater =
    (
      db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'telemetry'").get() as
        | { seq?: number }
        | undefined
    )?.seq || 0;
  const media = db
    .prepare('SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes FROM media')
    .get() as { count: number; bytes: number };

  return {
    filesystem: {
      total_bytes: totalBytes,
      free_bytes: freeBytes,
      used_bytes: totalBytes - freeBytes,
      used_percent: Number(usedPercent.toFixed(1)),
      level,
    },
    database: {
      filename: dbPath === ':memory:' ? ':memory:' : path.basename(dbPath),
      main_bytes: fileSize(dbPath),
      wal_bytes: dbPath === ':memory:' ? 0 : fileSize(`${dbPath}-wal`),
      shm_bytes: dbPath === ':memory:' ? 0 : fileSize(`${dbPath}-shm`),
      telemetry_high_water: telemetryHighWater,
    },
    media,
    policy,
    timestamp: new Date().toISOString(),
  };
}

function validatePruneOptions(options: PruneOptions): void {
  if (
    !Number.isInteger(options.older_than_days) ||
    options.older_than_days < 1 ||
    options.older_than_days > 3650
  ) {
    throw new Error('older_than_days must be an integer from 1 to 3650');
  }
  if (!options.telemetry && !options.media) {
    throw new Error('Select telemetry, media, or both');
  }
}

function mediaWhere(preserveActive: boolean): string {
  if (!preserveActive) return '';
  return ` AND NOT EXISTS (
    SELECT 1 FROM grows
    WHERE grows.id = media.grow_id AND grows.status = 'active'
  )`;
}

export function previewPrune(options: PruneOptions) {
  validatePruneOptions(options);
  const db = getDb();
  const cutoff = formatSqliteUtc(new Date(Date.now() - options.older_than_days * 86_400_000));
  const telemetry = options.telemetry
    ? (db.prepare('SELECT COUNT(*) AS rows FROM telemetry WHERE timestamp < ?').get(cutoff) as {
        rows: number;
      })
    : { rows: 0 };
  const media = options.media
    ? (db
        .prepare(`
          SELECT COUNT(*) AS rows, COALESCE(SUM(size), 0) AS bytes
          FROM media
          WHERE captured_at < ?${mediaWhere(options.preserve_active_grow_media)}
        `)
        .get(cutoff) as { rows: number; bytes: number })
    : { rows: 0, bytes: 0 };

  return {
    dry_run: true,
    cutoff,
    telemetry_rows: telemetry.rows,
    media_rows: media.rows,
    media_bytes: media.bytes,
    preserve_active_grow_media: options.preserve_active_grow_media,
  };
}

interface PruneMediaRow {
  id: string;
  s3_key: string;
  s3_bucket: string;
  size: number;
}

async function executePruneUnlocked(options: PruneOptions) {
  const db = getDb();
  const cutoff = formatSqliteUtc(new Date(Date.now() - options.older_than_days * 86_400_000));
  let telemetryRows = 0;
  let mediaRows = 0;
  let mediaBytes = 0;
  const mediaFailures: { id: string; error: string }[] = [];

  if (options.telemetry) {
    const deleteBatch = db.prepare(`
      DELETE FROM telemetry
      WHERE id IN (
        SELECT id FROM telemetry WHERE timestamp < ? ORDER BY timestamp LIMIT ?
      )
    `);
    while (true) {
      const result = deleteBatch.run(cutoff, TELEMETRY_PRUNE_BATCH);
      telemetryRows += result.changes;
      if (result.changes < TELEMETRY_PRUNE_BATCH) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  if (options.media) {
    const rows = db
      .prepare(`
        SELECT id, s3_key, s3_bucket, size
        FROM media
        WHERE captured_at < ?${mediaWhere(options.preserve_active_grow_media)}
        ORDER BY captured_at
      `)
      .all(cutoff) as PruneMediaRow[];

    const byBucket = new Map<string, PruneMediaRow[]>();
    for (const row of rows) {
      const bucket = row.s3_bucket || S3_BUCKET;
      const bucketRows = byBucket.get(bucket);
      if (bucketRows) {
        bucketRows.push(row);
      } else {
        byBucket.set(bucket, [row]);
      }
    }

    const deleteRow = db.prepare('DELETE FROM media WHERE id = ?');

    for (const [bucket, bucketRows] of byBucket) {
      const keyToRows = new Map<string, PruneMediaRow[]>();
      const uniqueKeys: string[] = [];

      for (const row of bucketRows) {
        const list = keyToRows.get(row.s3_key);
        if (list) {
          list.push(row);
        } else {
          keyToRows.set(row.s3_key, [row]);
          uniqueKeys.push(row.s3_key);
        }
      }

      const { deleted, failures } = await deleteManyFromS3(uniqueKeys, bucket);

      if (deleted.length > 0) {
        db.transaction(() => {
          for (const key of deleted) {
            for (const row of keyToRows.get(key) || []) {
              const result = deleteRow.run(row.id);
              if (result.changes === 1) {
                mediaRows += 1;
                mediaBytes += row.size;
              }
            }
          }
        })();
      }

      for (const failure of failures) {
        const failedRows = keyToRows.get(failure.key) || [];
        for (const row of failedRows) {
          mediaFailures.push({ id: row.id, error: failure.error });
        }
      }
    }
  }

  db.pragma('wal_checkpoint(PASSIVE)');
  return {
    dry_run: false,
    cutoff,
    telemetry_rows: telemetryRows,
    media_rows: mediaRows,
    media_bytes: mediaBytes,
    media_failures: mediaFailures,
    note: 'Deleted SQLite pages become reusable. Use database compaction to return main-file free pages to the filesystem.',
  };
}

export async function executePrune(options: PruneOptions) {
  validatePruneOptions(options);
  if (options.dry_run) return previewPrune(options);
  return withMaintenanceLock('prune', () => executePruneUnlocked(options));
}

export function compactDatabase() {
  if (maintenanceActive) {
    throw new Error('Cannot compact database: another storage maintenance operation is already in progress');
  }
  maintenanceActive = true;
  try {
    const before = getStorageStatus();
    const db = getDb();
    const quickCheck = db.pragma('quick_check', { simple: true });
    if (quickCheck !== 'ok') {
      throw new Error(`Database quick check failed: ${String(quickCheck)}`);
    }

    const combinedBytes = before.database.main_bytes + before.database.wal_bytes;
    const requiredFree = Math.max(Math.ceil(combinedBytes * 2.2), 64 * 1024 * 1024);

    if (before.filesystem.free_bytes < requiredFree) {
      throw new Error(`Compaction requires at least ${requiredFree} free bytes on database filesystem`);
    }

    try {
      const tmpStats = fs.statfsSync(os.tmpdir());
      const tmpFreeBytes = tmpStats.bavail * tmpStats.bsize;
      if (tmpFreeBytes < requiredFree) {
        throw new Error(`Compaction requires at least ${requiredFree} free bytes in temporary directory`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Compaction requires')) {
        throw err;
      }
      console.warn('[Storage] Unable to inspect tmpdir free space:', err);
    }

    const checkpoint = db.pragma('wal_checkpoint(TRUNCATE)') as {
      busy?: number;
      log?: number;
      checkpointed?: number;
    }[];
    if (checkpoint?.[0]?.busy) {
      throw new Error('Database WAL checkpoint is busy; retry compaction when write load is lower');
    }

    db.exec('VACUUM');
    const after = getStorageStatus();
    return {
      before_bytes: before.database.main_bytes + before.database.wal_bytes,
      after_bytes: after.database.main_bytes + after.database.wal_bytes,
      reclaimed_bytes: Math.max(
        0,
        before.database.main_bytes +
          before.database.wal_bytes -
          after.database.main_bytes -
          after.database.wal_bytes,
      ),
    };
  } finally {
    maintenanceActive = false;
  }
}

function createDiskNotification(level: 'warning' | 'critical', usedPercent: number): void {
  const db = getDb();
  const title = level === 'critical' ? 'Critical disk usage' : 'High disk usage';
  const recent = db
    .prepare(`
      SELECT id FROM notifications
      WHERE type = 'system' AND title = ? AND created_at >= datetime('now', '-6 hours')
      LIMIT 1
    `)
    .get(title);
  if (recent) return;

  const notifId = crypto.randomUUID();
  const message = `Disk usage is ${usedPercent.toFixed(1)}%. Review retention settings and prune old data.`;

  db.prepare(`
    INSERT INTO notifications (id, type, severity, title, message)
    VALUES (?, 'system', ?, ?, ?)
  `).run(notifId, level, title, message);

  const client = getMqttClient();
  if (client?.connected) {
    client.publish(
      'pio/notifications',
      JSON.stringify({
        id: notifId,
        type: 'system',
        severity: level,
        title,
        message,
      }),
      { qos: 1 },
    );
  }

  sendPushNotifications(title, message, {
    type: 'system',
    notificationId: notifId,
    severity: level,
  }).catch((err: unknown) =>
    console.error(
      '[Storage] Disk alert push failed:',
      err instanceof Error ? err.message : String(err),
    ),
  );
}

let monitorStarted = false;
let monitorRunning = false;
let monitorTimer: ReturnType<typeof setInterval> | null = null;

export function startStorageMonitor(): void {
  if (monitorStarted) return;
  monitorStarted = true;

  const check = async () => {
    if (monitorRunning) return;
    monitorRunning = true;
    try {
      const status = getStorageStatus();
      if (status.filesystem.level !== 'ok') {
        createDiskNotification(status.filesystem.level, status.filesystem.used_percent);
      }

      const policy = status.policy;
      const lastRun = getDb()
        .prepare("SELECT value FROM app_settings WHERE key = 'storage_last_auto_prune_at'")
        .get() as { value?: string } | undefined;
      const parsedLastRun = lastRun?.value ? Date.parse(lastRun.value) : 0;
      const lastRunMs = Number.isFinite(parsedLastRun) ? parsedLastRun : 0;

      if (
        policy.auto_prune_enabled &&
        !isMaintenanceRunning() &&
        Date.now() - lastRunMs >= 24 * 60 * 60 * 1000
      ) {
        await withMaintenanceLock('auto-prune', async () => {
          const telemetryRes = await executePruneUnlocked({
            older_than_days: policy.telemetry_retention_days,
            telemetry: true,
            media: false,
            preserve_active_grow_media: policy.preserve_active_grow_media,
            dry_run: false,
          });
          const mediaRes = await executePruneUnlocked({
            older_than_days: policy.media_retention_days,
            telemetry: false,
            media: true,
            preserve_active_grow_media: policy.preserve_active_grow_media,
            dry_run: false,
          });

          if (mediaRes.media_failures.length > 0) {
            console.warn(
              `[Storage] Auto-prune completed with ${mediaRes.media_failures.length} media deletion failure(s):`,
              mediaRes.media_failures.slice(0, 10),
            );
          } else {
            console.log(
              `[Storage] Auto-prune removed ${telemetryRes.telemetry_rows} telemetry rows and ${mediaRes.media_rows} media objects`,
            );
          }

          getDb()
            .prepare(`
              INSERT INTO app_settings (key, value, updated_at)
              VALUES ('storage_last_auto_prune_at', ?, datetime('now'))
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
            `)
            .run(new Date().toISOString());
        });
      }
    } catch (error) {
      console.error('[Storage] Monitor failed:', error);
    } finally {
      monitorRunning = false;
    }
  };

  void check();
  monitorTimer = setInterval(() => void check(), 5 * 60 * 1000);
  monitorTimer.unref();
}

export function stopStorageMonitor(): void {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
  monitorStarted = false;
}
