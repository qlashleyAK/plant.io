import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

export function getDatabasePath(): string {
  return process.env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'plantio.db');
}

let db: Database.Database | null = null;
let activeDbPath: string | null = null;

export function getDb(): Database.Database {
  if (!db) {
    const dbPath = getDatabasePath();
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }

    const instance = new Database(dbPath);
    try {
      instance.pragma('journal_mode = WAL');
      instance.pragma('foreign_keys = ON');
      instance.pragma('busy_timeout = 15000');
      instance.pragma('synchronous = NORMAL');
      initSchema(instance);
      db = instance;
      activeDbPath = dbPath;
    } catch (err) {
      try {
        instance.close();
      } catch {
        // Ignore close error during failed init.
      }
      throw err;
    }
  }
  return db;
}

export function closeDb(): void {
  if (!db) return;
  const current = db;
  const currentPath = activeDbPath;
  db = null;
  activeDbPath = null;

  if (currentPath && currentPath !== ':memory:') {
    try {
      current.pragma('wal_checkpoint(TRUNCATE)');
    } catch (err) {
      console.warn('[DB] WAL checkpoint during close failed:', err instanceof Error ? err.message : String(err));
    }
  }
  current.close();
}

function initSchema(instance: Database.Database): void {
  instance.exec(`
    CREATE TABLE IF NOT EXISTS sensors (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('sensor', 'actuator')),
      data_type TEXT NOT NULL DEFAULT 'number',
      unit TEXT DEFAULT '',
      icon TEXT DEFAULT '',
      topic TEXT NOT NULL,
      command_topic TEXT,
      gauge_config TEXT,
      discovered_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_seen TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS telemetry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sensor_id TEXT NOT NULL,
      topic TEXT NOT NULL,
      value REAL,
      value_text TEXT,
      timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      event_time TEXT,
      ingest_time TEXT,
      grow_id TEXT,
      observation_id TEXT,
      device_id TEXT,
      unit TEXT,
      quality_flags TEXT NOT NULL DEFAULT '[]',
      raw_payload TEXT,
      schema_version INTEGER NOT NULL DEFAULT 1,
      sequence INTEGER,
      FOREIGN KEY (sensor_id) REFERENCES sensors(id) ON DELETE CASCADE,
      FOREIGN KEY (grow_id) REFERENCES grows(id) ON DELETE SET NULL,
      FOREIGN KEY (observation_id) REFERENCES observations(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_telemetry_sensor_ts
      ON telemetry(sensor_id, timestamp DESC);

    CREATE INDEX IF NOT EXISTS idx_telemetry_ts
      ON telemetry(timestamp DESC);

    CREATE TABLE IF NOT EXISTS grows (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      strain TEXT,
      grow_medium TEXT DEFAULT 'aeroponic',
      start_date TEXT NOT NULL,
      end_date TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('planning', 'active', 'completed', 'archived')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS protocol_phases (
      id TEXT PRIMARY KEY,
      grow_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      order_index INTEGER NOT NULL DEFAULT 0,
      start_day INTEGER NOT NULL,
      end_day INTEGER,
      target_values TEXT,
      check_cadence_hours REAL NOT NULL DEFAULT 24,
      check_times TEXT NOT NULL DEFAULT '["09:00"]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (grow_id) REFERENCES grows(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cameras (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('usb', 'ip', 'rtsp', 'mjpeg')),
      url TEXT,
      device_index INTEGER,
      resolution_w INTEGER DEFAULT 1920,
      resolution_h INTEGER DEFAULT 1080,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS timepoint_templates (
      id TEXT PRIMARY KEY,
      phase_id TEXT NOT NULL,
      title TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'observation' CHECK(type IN ('observation', 'measurement', 'task', 'feeding', 'harvest', 'photo')),
      description TEXT,
      required_checks TEXT NOT NULL DEFAULT '[]',
      order_index INTEGER NOT NULL DEFAULT 0,
      camera_id TEXT REFERENCES cameras(id) ON DELETE SET NULL,
      ai_config TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (phase_id) REFERENCES protocol_phases(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS timepoints (
      id TEXT PRIMARY KEY,
      grow_id TEXT NOT NULL,
      phase_id TEXT,
      template_id TEXT,
      scheduled_at TEXT NOT NULL,
      completed_at TEXT,
      title TEXT NOT NULL,
      description TEXT,
      type TEXT NOT NULL DEFAULT 'observation' CHECK(type IN ('observation', 'measurement', 'task', 'feeding', 'harvest', 'photo')),
      required_checks TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'completed', 'skipped', 'overdue')),
      camera_id TEXT REFERENCES cameras(id) ON DELETE SET NULL,
      ai_config TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (grow_id) REFERENCES grows(id) ON DELETE CASCADE,
      FOREIGN KEY (phase_id) REFERENCES protocol_phases(id) ON DELETE SET NULL,
      FOREIGN KEY (template_id) REFERENCES timepoint_templates(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS timepoint_data (
      id TEXT PRIMARY KEY,
      timepoint_id TEXT NOT NULL,
      field_name TEXT NOT NULL,
      field_type TEXT NOT NULL DEFAULT 'text' CHECK(field_type IN ('text', 'number', 'boolean', 'photo', 'video', 'file')),
      value_text TEXT,
      value_number REAL,
      unit TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (timepoint_id) REFERENCES timepoints(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS observations (
      id TEXT PRIMARY KEY,
      grow_id TEXT,
      timepoint_id TEXT,
      observed_at TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'capture',
      schema_version INTEGER NOT NULL DEFAULT 1,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (grow_id) REFERENCES grows(id) ON DELETE SET NULL,
      FOREIGN KEY (timepoint_id) REFERENCES timepoints(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_observations_grow_time
      ON observations(grow_id, observed_at);

    CREATE TABLE IF NOT EXISTS media (
      id TEXT PRIMARY KEY,
      grow_id TEXT,
      timepoint_id TEXT,
      observation_id TEXT,
      camera_id TEXT,
      source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('manual', 'auto_capture', 'upload')),
      s3_key TEXT NOT NULL,
      s3_bucket TEXT NOT NULL,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size INTEGER NOT NULL DEFAULT 0,
      width INTEGER,
      height INTEGER,
      caption TEXT,
      tags TEXT,
      checksum_sha256 TEXT,
      capture_settings TEXT,
      trigger_type TEXT,
      trigger_id TEXT,
      schema_version INTEGER NOT NULL DEFAULT 1,
      captured_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (grow_id) REFERENCES grows(id) ON DELETE SET NULL,
      FOREIGN KEY (timepoint_id) REFERENCES timepoints(id) ON DELETE SET NULL,
      FOREIGN KEY (observation_id) REFERENCES observations(id) ON DELETE SET NULL,
      FOREIGN KEY (camera_id) REFERENCES cameras(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_media_grow ON media(grow_id);
    CREATE INDEX IF NOT EXISTS idx_media_captured ON media(captured_at);
    CREATE INDEX IF NOT EXISTS idx_media_camera ON media(camera_id, captured_at);
    CREATE INDEX IF NOT EXISTS idx_timepoints_grow ON timepoints(grow_id, scheduled_at);

    CREATE TABLE IF NOT EXISTS capture_schedules (
      id TEXT PRIMARY KEY,
      camera_id TEXT NOT NULL,
      grow_id TEXT,
      interval_seconds INTEGER NOT NULL DEFAULT 3600,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_capture_at TEXT,
      next_capture_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (camera_id) REFERENCES cameras(id) ON DELETE CASCADE,
      FOREIGN KEY (grow_id) REFERENCES grows(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS export_jobs (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN ('telemetry_csv', 'full_dataset', 'media_manifest')),
      grow_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'running', 'completed', 'failed')),
      params TEXT,
      s3_key TEXT,
      row_count INTEGER,
      error TEXT,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (grow_id) REFERENCES grows(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS automations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      sensor_id TEXT NOT NULL,
      operator TEXT NOT NULL CHECK(operator IN ('<', '<=', '>', '>=', '==', '!=')),
      threshold REAL NOT NULL,
      sustained_seconds INTEGER NOT NULL DEFAULT 0,
      cooldown_seconds INTEGER NOT NULL DEFAULT 300,
      last_triggered_at TEXT,
      trigger_count INTEGER NOT NULL DEFAULT 0,
      actions TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (sensor_id) REFERENCES sensors(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN ('automation', 'timepoint', 'system', 'ai_review')),
      severity TEXT NOT NULL DEFAULT 'info' CHECK(severity IN ('info', 'warning', 'critical')),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      automation_id TEXT,
      timepoint_id TEXT,
      sensor_id TEXT,
      read INTEGER NOT NULL DEFAULT 0,
      dismissed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (automation_id) REFERENCES automations(id) ON DELETE SET NULL,
      FOREIGN KEY (timepoint_id) REFERENCES timepoints(id) ON DELETE SET NULL,
      FOREIGN KEY (sensor_id) REFERENCES sensors(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notifications_unread
      ON notifications(dismissed, read, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_automations_sensor
      ON automations(sensor_id, enabled);

    CREATE TABLE IF NOT EXISTS actuator_schedules (
      id TEXT PRIMARY KEY,
      actuator_id TEXT NOT NULL,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      mode TEXT NOT NULL DEFAULT 'duty_cycle' CHECK(mode IN ('duty_cycle', 'continuous')),
      interval_seconds INTEGER NOT NULL DEFAULT 30,
      on_seconds INTEGER NOT NULL DEFAULT 5,
      grow_id TEXT,
      phase_id TEXT,
      priority INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (actuator_id) REFERENCES sensors(id) ON DELETE CASCADE,
      FOREIGN KEY (grow_id) REFERENCES grows(id) ON DELETE SET NULL,
      FOREIGN KEY (phase_id) REFERENCES protocol_phases(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_actuator_schedules_actuator
      ON actuator_schedules(actuator_id, enabled);

    CREATE TABLE IF NOT EXISTS push_tokens (
      id TEXT PRIMARY KEY,
      token TEXT UNIQUE NOT NULL,
      platform TEXT NOT NULL DEFAULT 'web',
      subscription TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ai_conversations (
      id TEXT PRIMARY KEY,
      grow_id TEXT,
      media_id TEXT,
      title TEXT NOT NULL DEFAULT 'New conversation',
      model TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (grow_id) REFERENCES grows(id) ON DELETE CASCADE,
      FOREIGN KEY (media_id) REFERENCES media(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_ai_conv_grow ON ai_conversations(grow_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_conv_media ON ai_conversations(media_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS ai_messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      model TEXT,
      duration_ms INTEGER,
      context TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_ai_msg_conv ON ai_messages(conversation_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Column upgrades for pre-existing databases
  ensureColumn(instance, 'push_tokens', 'subscription', 'TEXT');
  ensureColumn(
    instance,
    'timepoint_templates',
    'camera_id',
    'TEXT REFERENCES cameras(id) ON DELETE SET NULL',
  );
  ensureColumn(
    instance,
    'timepoints',
    'camera_id',
    'TEXT REFERENCES cameras(id) ON DELETE SET NULL',
  );
  ensureColumn(instance, 'timepoint_templates', 'ai_config', 'TEXT');
  ensureColumn(instance, 'timepoints', 'ai_config', 'TEXT');

  runMigration(instance, '2026-07-analysis-ready-events', () => {
    ensureColumn(instance, 'telemetry', 'event_time', 'TEXT');
    ensureColumn(instance, 'telemetry', 'ingest_time', 'TEXT');
    ensureColumn(instance, 'telemetry', 'grow_id', 'TEXT REFERENCES grows(id) ON DELETE SET NULL');
    ensureColumn(instance, 'telemetry', 'observation_id', 'TEXT REFERENCES observations(id) ON DELETE SET NULL');
    ensureColumn(instance, 'telemetry', 'device_id', 'TEXT');
    ensureColumn(instance, 'telemetry', 'unit', 'TEXT');
    ensureColumn(instance, 'telemetry', 'quality_flags', `TEXT NOT NULL DEFAULT '[]'`);
    ensureColumn(instance, 'telemetry', 'raw_payload', 'TEXT');
    ensureColumn(instance, 'telemetry', 'schema_version', 'INTEGER NOT NULL DEFAULT 1');
    ensureColumn(instance, 'telemetry', 'sequence', 'INTEGER');

    ensureColumn(instance, 'media', 'observation_id', 'TEXT REFERENCES observations(id) ON DELETE SET NULL');
    ensureColumn(instance, 'media', 'checksum_sha256', 'TEXT');
    ensureColumn(instance, 'media', 'capture_settings', 'TEXT');
    ensureColumn(instance, 'media', 'trigger_type', 'TEXT');
    ensureColumn(instance, 'media', 'trigger_id', 'TEXT');
    ensureColumn(instance, 'media', 'schema_version', 'INTEGER NOT NULL DEFAULT 1');

    instance.exec(`
      UPDATE telemetry
      SET event_time = COALESCE(event_time, timestamp),
          ingest_time = COALESCE(ingest_time, timestamp),
          device_id = COALESCE(device_id, sensor_id),
          unit = COALESCE(unit, (SELECT unit FROM sensors WHERE sensors.id = telemetry.sensor_id))
      WHERE event_time IS NULL OR ingest_time IS NULL OR device_id IS NULL OR unit IS NULL;

      CREATE INDEX IF NOT EXISTS idx_telemetry_event_time
        ON telemetry(event_time DESC);
      CREATE INDEX IF NOT EXISTS idx_telemetry_grow_time
        ON telemetry(grow_id, event_time DESC);
      CREATE INDEX IF NOT EXISTS idx_telemetry_observation
        ON telemetry(observation_id);
      CREATE INDEX IF NOT EXISTS idx_media_observation
        ON media(observation_id);
    `);
  });

  runTurbochargeMigration(instance);
}

function runTurbochargeMigration(instance: Database.Database): void {
  const migrationId = '2026-12-turbocharge-schema';
  const applied = instance
    .prepare('SELECT 1 FROM schema_migrations WHERE id = ?')
    .get(migrationId);
  if (applied) return;

  const notifTable = instance
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notifications'")
    .get() as { sql?: string } | undefined;

  const needsNotificationsRebuild =
    typeof notifTable?.sql === 'string' && !notifTable.sql.includes("'ai_review'");

  // PRAGMA foreign_keys must be toggled outside an active transaction in SQLite.
  if (needsNotificationsRebuild) {
    instance.pragma('foreign_keys = OFF');
  }

  try {
    instance.transaction(() => {
      if (needsNotificationsRebuild) {
        instance.exec(`
          CREATE TABLE notifications_new (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL CHECK(type IN ('automation', 'timepoint', 'system', 'ai_review')),
            severity TEXT NOT NULL DEFAULT 'info' CHECK(severity IN ('info', 'warning', 'critical')),
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            automation_id TEXT,
            timepoint_id TEXT,
            sensor_id TEXT,
            read INTEGER NOT NULL DEFAULT 0,
            dismissed INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (automation_id) REFERENCES automations(id) ON DELETE SET NULL,
            FOREIGN KEY (timepoint_id) REFERENCES timepoints(id) ON DELETE SET NULL,
            FOREIGN KEY (sensor_id) REFERENCES sensors(id) ON DELETE SET NULL
          );

          INSERT INTO notifications_new (
            id, type, severity, title, message,
            automation_id, timepoint_id, sensor_id,
            read, dismissed, created_at
          )
          SELECT
            id, type, severity, title, message,
            automation_id, timepoint_id, sensor_id,
            read, dismissed, created_at
          FROM notifications;

          DROP TABLE notifications;
          ALTER TABLE notifications_new RENAME TO notifications;
        `);
      }

      instance.exec(`
        DROP INDEX IF EXISTS idx_notifications_unread;
        CREATE INDEX IF NOT EXISTS idx_sensors_topic ON sensors(topic);
        CREATE INDEX IF NOT EXISTS idx_timepoint_data_tp ON timepoint_data(timepoint_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_media_timepoint ON media(timepoint_id);
        CREATE INDEX IF NOT EXISTS idx_media_grow_captured ON media(grow_id, captured_at DESC);
        CREATE INDEX IF NOT EXISTS idx_timepoints_status_sched ON timepoints(status, scheduled_at);
        CREATE INDEX IF NOT EXISTS idx_notifications_tp_type ON notifications(timepoint_id, type, dismissed);
        CREATE INDEX IF NOT EXISTS idx_notifications_type_title_created ON notifications(type, title, created_at);
        CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(dismissed, read, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_protocol_phases_grow ON protocol_phases(grow_id, order_index);
        CREATE INDEX IF NOT EXISTS idx_timepoint_templates_phase ON timepoint_templates(phase_id, order_index);
        CREATE INDEX IF NOT EXISTS idx_capture_schedules_camera ON capture_schedules(camera_id);
        CREATE INDEX IF NOT EXISTS idx_capture_schedules_due ON capture_schedules(enabled, next_capture_at);
        CREATE INDEX IF NOT EXISTS idx_observations_observed ON observations(observed_at DESC);
        CREATE INDEX IF NOT EXISTS idx_export_jobs_created ON export_jobs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_grows_status_start ON grows(status, start_date DESC);
      `);

      instance.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run(migrationId);
    })();
  } finally {
    if (needsNotificationsRebuild) {
      instance.pragma('foreign_keys = ON');
    }
  }
}

function ensureColumn(
  instance: Database.Database,
  table: string,
  column: string,
  definition: string,
): void {
  const columns = instance.pragma(`table_info(${table})`) as { name: string }[];
  if (columns.length > 0 && !columns.some((item) => item.name === column)) {
    instance.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function runMigration(instance: Database.Database, id: string, migrate: () => void): void {
  const applied = instance.prepare('SELECT 1 FROM schema_migrations WHERE id = ?').get(id);
  if (applied) return;
  instance.transaction(() => {
    migrate();
    instance.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run(id);
  })();
}
