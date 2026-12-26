import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import Database from 'better-sqlite3';

type TimeModule = typeof import('../src/utils/time');
type ValidationModule = typeof import('../src/utils/validation');
type DatabaseModule = typeof import('../src/database');
type StorageModule = typeof import('../src/storage');
type AutomationsModule = typeof import('../src/automations');
type SchedulerModule = typeof import('../src/scheduler');

let timeUtils: TimeModule;
let validation: ValidationModule;
let database: DatabaseModule;
let storage: StorageModule;
let automations: AutomationsModule;
let scheduler: SchedulerModule;

const EXPECTED_TURBOCHARGE_INDEXES = [
  'idx_sensors_topic',
  'idx_timepoint_data_tp',
  'idx_media_timepoint',
  'idx_media_grow_captured',
  'idx_timepoints_status_sched',
  'idx_notifications_tp_type',
  'idx_notifications_type_title_created',
  'idx_notifications_unread',
  'idx_protocol_phases_grow',
  'idx_timepoint_templates_phase',
  'idx_capture_schedules_camera',
  'idx_capture_schedules_due',
  'idx_observations_observed',
  'idx_export_jobs_created',
  'idx_grows_status_start',
] as const;

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_PATH = ':memory:';
  process.env.ACCESS_KEY = 'test-access-key-core-unit-suite';
  process.env.SESSION_SECRET = 'test-session-secret-core-unit-suite-0123456789';

  timeUtils = await import('../src/utils/time');
  validation = await import('../src/utils/validation');
  database = await import('../src/database');
  storage = await import('../src/storage');
  automations = await import('../src/automations');
  scheduler = await import('../src/scheduler');
});

after(() => {
  scheduler.stopScheduler();
  automations.stopTimepointChecker();
  storage.stopStorageMonitor();
  database.closeDb();
});

describe('Time & Validation Utils', () => {
  describe('utils/time.ts', () => {
    it('parseUtcTimestamp parses SQLite timestamps strictly as UTC regardless of host timezone', () => {
      const expectedMs = Date.UTC(2026, 11, 24, 6, 0, 0);
      assert.equal(timeUtils.parseUtcTimestamp('2026-12-24 06:00:00'), expectedMs);
      assert.equal(timeUtils.parseUtcTimestamp('2026-12-24T06:00:00Z'), expectedMs);
      assert.equal(timeUtils.parseUtcTimestamp('2026-12-24'), Date.UTC(2026, 11, 24, 0, 0, 0));
      assert.equal(
        timeUtils.parseUtcTimestamp('2026-12-24T11:00:00+05:00'),
        expectedMs,
      );
      assert.equal(
        timeUtils.parseUtcTimestamp('2026-12-24T00:00:00-06:00'),
        expectedMs,
      );

      // Malformed / out-of-range calendar dates return NaN
      assert.ok(Number.isNaN(timeUtils.parseUtcTimestamp('2026-02-30 12:00:00')));
      assert.ok(Number.isNaN(timeUtils.parseUtcTimestamp('2026-13-01 00:00:00')));
      assert.ok(Number.isNaN(timeUtils.parseUtcTimestamp('not-a-timestamp')));
      assert.ok(Number.isNaN(timeUtils.parseUtcTimestamp('')));
      assert.ok(Number.isNaN(timeUtils.parseUtcTimestamp(null)));
      assert.ok(Number.isNaN(timeUtils.parseUtcTimestamp(undefined)));
    });

    it('normalizeSqliteTimestamp normalizes ISO offsets to UTC and rejects invalid or array inputs', () => {
      assert.equal(
        timeUtils.normalizeSqliteTimestamp('2026-12-24 06:00:00'),
        '2026-12-24 06:00:00',
      );
      assert.equal(
        timeUtils.normalizeSqliteTimestamp('2026-12-24'),
        '2026-12-24 00:00:00',
      );
      assert.equal(
        timeUtils.normalizeSqliteTimestamp('2026-12-24T11:30:00+05:00'),
        '2026-12-24 06:30:00',
      );
      assert.equal(
        timeUtils.normalizeSqliteTimestamp('2026-12-24T00:15:45-06:00'),
        '2026-12-24 06:15:45',
      );

      assert.equal(timeUtils.normalizeSqliteTimestamp(['2026-12-24 06:00:00']), null);
      assert.equal(timeUtils.normalizeSqliteTimestamp('2026-02-30'), null);
      assert.equal(timeUtils.normalizeSqliteTimestamp('invalid-date'), null);
      assert.equal(timeUtils.normalizeSqliteTimestamp(''), null);
      assert.equal(timeUtils.normalizeSqliteTimestamp(null), null);
      assert.equal(timeUtils.normalizeSqliteTimestamp(undefined), null);
      assert.equal(timeUtils.normalizeSqliteTimestamp(1700000000000), null);
    });

    it('formatSqliteUtc formats UTC dates and rejects invalid Date instances', () => {
      const date = new Date(Date.UTC(2026, 11, 24, 6, 5, 9));
      assert.equal(timeUtils.formatSqliteUtc(date), '2026-12-24 06:05:09');
      assert.throws(() => timeUtils.formatSqliteUtc(new Date('invalid')), RangeError);
    });
  });

  describe('utils/validation.ts', () => {
    it('parseBinaryState strictly maps binary values and never turns "false" into ON', () => {
      for (const offVal of ['OFF', 'off', ' off ', 'false', 'FALSE', '0', false, 0]) {
        assert.equal(
          validation.parseBinaryState(offVal),
          'OFF',
          `Expected ${String(offVal)} to parse as OFF`,
        );
      }

      for (const onVal of ['ON', 'on', ' on ', 'true', 'TRUE', '1', true, 1]) {
        assert.equal(
          validation.parseBinaryState(onVal),
          'ON',
          `Expected ${String(onVal)} to parse as ON`,
        );
      }

      for (const badVal of ['maybe', '', '   ', null, undefined, 2, -1, Number.NaN, {}, []]) {
        assert.equal(
          validation.parseBinaryState(badVal),
          null,
          `Expected ${String(badVal)} to parse as null`,
        );
      }
    });

    it('validateCameraUrl allows valid schemes/hosts and blocks SSRF, file://, and CLI flags', () => {
      // Valid URLs
      const plantsRes = validation.validateCameraUrl('ip', 'http://camera-plants:8080/snapshot');
      assert.equal(plantsRes.ok, true);
      if (plantsRes.ok) {
        assert.equal(plantsRes.normalizedUrl, 'http://camera-plants:8080/snapshot');
      }

      const rootsRes = validation.validateCameraUrl('mjpeg', 'http://camera-roots:8080/stream');
      assert.equal(rootsRes.ok, true);

      const httpsRes = validation.validateCameraUrl('ip', 'https://cam.example.com/snapshot.jpg');
      assert.equal(httpsRes.ok, true);

      const rtspRes = validation.validateCameraUrl('rtsp', 'rtsp://cam.example.com:554/stream');
      assert.equal(rtspRes.ok, true);

      const rtspsRes = validation.validateCameraUrl('rtsp', 'rtsps://cam.example.com:322/stream');
      assert.equal(rtspsRes.ok, true);

      const usbRes = validation.validateCameraUrl('usb', undefined);
      assert.equal(usbRes.ok, true);
      if (usbRes.ok) {
        assert.equal(usbRes.normalizedUrl, null);
      }

      // Blocked protocols, CLI flags, loopback, link-local, metadata, and internal Docker hosts
      const blockedCases: Array<[string, string]> = [
        ['ip', 'file:///etc/passwd'],
        ['rtsp', 'http://cam.example.com/stream'],
        ['ip', 'rtsp://cam.example.com:554/stream'],
        ['ip', '-o/tmp/pwn'],
        ['ip', '-http://camera-plants:8080/snapshot'],
        ['ip', 'http://127.0.0.1:3001/api/health'],
        ['ip', 'http://localhost:3001/api/health'],
        ['ip', 'http://sub.localhost:8080/cam'],
        ['ip', 'http://[::1]:8080/snapshot'],
        ['ip', 'http://[::ffff:127.0.0.1]:8080/snapshot'],
        ['ip', 'http://169.254.169.254/latest/meta-data/'],
        ['ip', 'http://metadata.google.internal/computeMetadata/v1/'],
        ['ip', 'http://minio:9000/'],
        ['ip', 'http://api:3001/api/health'],
        ['ip', 'http://nodered:1880/'],
        ['ip', 'http://mosquitto:1883/'],
        ['mjpeg', 'http://camera-plants:8080/a\nb'],
      ];

      for (const [camType, badUrl] of blockedCases) {
        const result = validation.validateCameraUrl(camType, badUrl);
        assert.equal(result.ok, false, `Expected ${camType} URL "${badUrl}" to be blocked`);
      }
    });

    it('validatePushEndpoint requires HTTPS and blocks private, loopback, link-local, and internal hosts', () => {
      const validFcm = validation.validatePushEndpoint(
        'https://fcm.googleapis.com/fcm/send/example-token',
      );
      assert.equal(validFcm.ok, true);

      const validPublicIp = validation.validatePushEndpoint('https://203.0.113.10/webpush');
      assert.equal(validPublicIp.ok, true);

      const rfc1918ClassC = ['192', '168', '1', '10'].join('.');
      const blockedEndpoints = [
        'http://fcm.googleapis.com/fcm/send/example-token',
        'https://user:pass@fcm.googleapis.com/fcm/send/example',
        'https://127.0.0.1/hook',
        'https://localhost/hook',
        'https://[::1]/hook',
        'https://[::ffff:127.0.0.1]/hook',
        'https://169.254.169.254/latest/meta-data/',
        'https://[fe80::1]/hook',
        'https://[fc00::1]/hook',
        'https://10.0.0.5/hook',
        'https://172.16.0.10/hook',
        `https://${rfc1918ClassC}/hook`,
        'https://100.64.0.1/hook',
        'https://minio/hook',
        'https://api/hook',
        'https://camera-plants/hook',
        'https://ollama/hook',
        'https://service.local/hook',
        'https://metadata.google.internal/hook',
        'https://singlelabel/hook',
        '',
      ];

      for (const endpoint of blockedEndpoints) {
        const res = validation.validatePushEndpoint(endpoint);
        assert.equal(res.ok, false, `Expected push endpoint "${endpoint}" to be blocked`);
      }
    });

    it('validateTelemetryHours enforces [1, 8760] integer bounds, rejects SQLi, and defaults to [1, 6, 24]', () => {
      assert.deepEqual(validation.validateTelemetryHours([1, 12, 8760]), [1, 12, 8760]);
      assert.deepEqual(validation.validateTelemetryHours([6, 6, 24, 1.5, 0, -3, 8761]), [6, 24]);
      assert.deepEqual(
        validation.validateTelemetryHours(["1 hours') UNION SELECT * FROM sqlite_master --"]),
        [1, 6, 24],
      );
      assert.deepEqual(
        validation.validateTelemetryHours("1 hours') UNION SELECT 1 --"),
        [1, 6, 24],
      );
      assert.deepEqual(validation.validateTelemetryHours([]), [1, 6, 24]);
      assert.deepEqual(validation.validateTelemetryHours(null), [1, 6, 24]);
      assert.deepEqual(
        validation.validateTelemetryHours([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      );
    });

    it('validateCheckTimes accepts valid HH:MM arrays and rejects empty or invalid times', () => {
      assert.deepEqual(validation.validateCheckTimes(['08:00', '20:30']), ['08:00', '20:30']);
      assert.deepEqual(validation.validateCheckTimes(['00:00', '23:59']), ['00:00', '23:59']);

      assert.equal(validation.validateCheckTimes([]), null);
      assert.equal(validation.validateCheckTimes(['25:00']), null);
      assert.equal(validation.validateCheckTimes(['24:00']), null);
      assert.equal(validation.validateCheckTimes(['12:60']), null);
      assert.equal(validation.validateCheckTimes(['9am']), null);
      assert.equal(validation.validateCheckTimes(['8:00']), null);
      assert.equal(validation.validateCheckTimes('08:00'), null);
      assert.equal(validation.validateCheckTimes(Array.from({ length: 49 }, () => '08:00')), null);
    });

    it('escapeCsvCell neutralizes formula injection, quotes special characters, and handles nullish values', () => {
      assert.equal(validation.escapeCsvCell('=SUM(A1)'), "'=SUM(A1)");
      assert.equal(validation.escapeCsvCell('+cmd'), "'+cmd");
      assert.equal(validation.escapeCsvCell('-1+1'), "'-1+1");
      assert.equal(validation.escapeCsvCell('@SUM'), "'@SUM");
      assert.equal(validation.escapeCsvCell('\t=1'), "'\t=1");
      assert.equal(validation.escapeCsvCell(' =1+1'), "' =1+1");

      assert.equal(validation.escapeCsvCell('a,b'), '"a,b"');
      assert.equal(validation.escapeCsvCell('say "hello"'), '"say ""hello"""');
      assert.equal(validation.escapeCsvCell('line1\nline2'), '"line1\nline2"');
      assert.equal(validation.escapeCsvCell('line1\r\nline2'), '"line1\r\nline2"');
      assert.equal(validation.escapeCsvCell('=SUM(A1,B1)'), `"'=SUM(A1,B1)"`);

      assert.equal(validation.escapeCsvCell(null), '');
      assert.equal(validation.escapeCsvCell(undefined), '');
      assert.equal(validation.escapeCsvCell(0), '0');
      assert.equal(validation.escapeCsvCell('normal text'), 'normal text');
    });

    it('parseLimit rejects NaN/non-positive inputs and clamps to [1, maxVal]', () => {
      assert.equal(validation.parseLimit(Number.NaN, 50, 200), 50);
      assert.equal(validation.parseLimit('NaN', 50, 200), 50);
      assert.equal(validation.parseLimit(-1, 50, 200), 50);
      assert.equal(validation.parseLimit(0, 50, 200), 50);
      assert.equal(validation.parseLimit('0', 50, 200), 50);
      assert.equal(validation.parseLimit('', 50, 200), 50);
      assert.equal(validation.parseLimit(true, 50, 200), 50);
      assert.equal(validation.parseLimit(undefined, 50, 200), 50);

      assert.equal(validation.parseLimit(1, 50, 200), 1);
      assert.equal(validation.parseLimit('25', 50, 200), 25);
      assert.equal(validation.parseLimit(12.9, 50, 200), 12);
      assert.equal(validation.parseLimit(9999, 50, 200), 200);
      assert.equal(validation.parseLimit('500', 50, 200), 200);
    });
  });
});

describe('Database Schema & Legacy Migration', () => {
  beforeEach(() => {
    database.closeDb();
    process.env.DATABASE_PATH = ':memory:';
  });

  it('initializes fresh :memory: DB with all 15 turbocharge indexes and allows ai_review notifications', () => {
    const db = database.getDb();

    const indexRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all() as Array<{ name: string }>;
    const indexNames = new Set(indexRows.map((row) => row.name));

    for (const expectedIdx of EXPECTED_TURBOCHARGE_INDEXES) {
      assert.ok(indexNames.has(expectedIdx), `Missing expected index: ${expectedIdx}`);
    }

    db.prepare(`
      INSERT INTO notifications (id, type, severity, title, message)
      VALUES (?, 'ai_review', 'info', 'AI Grow Check', 'Canopy looks vigorous')
    `).run('notif-ai-fresh');

    const inserted = db
      .prepare('SELECT id, type, severity, title FROM notifications WHERE id = ?')
      .get('notif-ai-fresh') as
      | { id: string; type: string; severity: string; title: string }
      | undefined;

    assert.deepEqual(inserted, {
      id: 'notif-ai-fresh',
      type: 'ai_review',
      severity: 'info',
      title: 'AI Grow Check',
    });
  });

  it('migrates legacy notifications CHECK constraint, preserves existing rows, and enables ai_review inserts', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plantio-legacy-migration-'));
    const tempDbPath = path.join(tempDir, 'legacy.db');

    try {
      // Pre-create a legacy SQLite DB with the old 3-type CHECK constraint on notifications.
      const legacyDb = new Database(tempDbPath);
      try {
        legacyDb.exec(`
          CREATE TABLE notifications (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL CHECK(type IN ('automation', 'timepoint', 'system')),
            severity TEXT NOT NULL DEFAULT 'info' CHECK(severity IN ('info', 'warning', 'critical')),
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            automation_id TEXT,
            timepoint_id TEXT,
            sensor_id TEXT,
            read INTEGER NOT NULL DEFAULT 0,
            dismissed INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
          );
        `);

        legacyDb
          .prepare(`
            INSERT INTO notifications (id, type, severity, title, message, read, dismissed, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            'legacy-1',
            'automation',
            'warning',
            'High Temp',
            'Temp exceeded 30C',
            0,
            0,
            '2026-10-01 10:00:00',
          );

        legacyDb
          .prepare(`
            INSERT INTO notifications (id, type, severity, title, message, read, dismissed, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            'legacy-2',
            'system',
            'info',
            'Disk OK',
            'Storage nominal',
            1,
            0,
            '2026-10-02 12:00:00',
          );

        // Confirm legacy schema rejects 'ai_review' before migration.
        assert.throws(() => {
          legacyDb
            .prepare(`
              INSERT INTO notifications (id, type, severity, title, message)
              VALUES ('bad', 'ai_review', 'info', 'Should Fail', 'Old CHECK')
            `)
            .run();
        });
      } finally {
        legacyDb.close();
      }

      // Open the legacy DB through getDb() to trigger automatic migration.
      database.closeDb();
      process.env.DATABASE_PATH = tempDbPath;
      const migratedDb = database.getDb();

      const preserved = migratedDb
        .prepare('SELECT id, type, severity, title, message, read, dismissed, created_at FROM notifications ORDER BY id')
        .all() as Array<{
        id: string;
        type: string;
        severity: string;
        title: string;
        message: string;
        read: number;
        dismissed: number;
        created_at: string;
      }>;

      assert.equal(preserved.length, 2);
      assert.deepEqual(preserved[0], {
        id: 'legacy-1',
        type: 'automation',
        severity: 'warning',
        title: 'High Temp',
        message: 'Temp exceeded 30C',
        read: 0,
        dismissed: 0,
        created_at: '2026-10-01 10:00:00',
      });
      assert.deepEqual(preserved[1], {
        id: 'legacy-2',
        type: 'system',
        severity: 'info',
        title: 'Disk OK',
        message: 'Storage nominal',
        read: 1,
        dismissed: 0,
        created_at: '2026-10-02 12:00:00',
      });

      // Verify 'ai_review' now inserts cleanly.
      migratedDb
        .prepare(`
          INSERT INTO notifications (id, type, severity, title, message)
          VALUES ('migrated-ai-1', 'ai_review', 'info', 'AI Review', 'Post-migration review')
        `)
        .run();

      const aiRow = migratedDb
        .prepare('SELECT id, type FROM notifications WHERE id = ?')
        .get('migrated-ai-1') as { id: string; type: string } | undefined;
      assert.deepEqual(aiRow, { id: 'migrated-ai-1', type: 'ai_review' });

      // Foreign keys pragma must be re-enabled after notifications table rebuild.
      assert.equal(migratedDb.pragma('foreign_keys', { simple: true }), 1);

      // Verify all 15 performance indexes exist post-migration.
      const indexRows = migratedDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all() as Array<{ name: string }>;
      const indexNames = new Set(indexRows.map((row) => row.name));
      for (const expectedIdx of EXPECTED_TURBOCHARGE_INDEXES) {
        assert.ok(indexNames.has(expectedIdx), `Missing migrated index: ${expectedIdx}`);
      }
    } finally {
      database.closeDb();
      process.env.DATABASE_PATH = ':memory:';
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Storage & Maintenance Lock', () => {
  beforeEach(() => {
    database.closeDb();
    process.env.DATABASE_PATH = ':memory:';
    database.getDb();
  });

  it('withMaintenanceLock rejects overlapping calls and releases the lock on completion or error', async () => {
    assert.equal(storage.isMaintenanceRunning(), false);

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const firstOp = storage.withMaintenanceLock('prune', async () => {
      assert.equal(storage.isMaintenanceRunning(), true);
      await firstGate;
      return 'done';
    });

    assert.equal(storage.isMaintenanceRunning(), true);

    await assert.rejects(
      () => storage.withMaintenanceLock('compact', () => 'overlap'),
      /already in progress/i,
    );

    releaseFirst();
    const firstResult = await firstOp;
    assert.equal(firstResult, 'done');
    assert.equal(storage.isMaintenanceRunning(), false);

    // Ensure lock is also released when the wrapped operation throws.
    await assert.rejects(
      () =>
        storage.withMaintenanceLock('failing-op', async () => {
          assert.equal(storage.isMaintenanceRunning(), true);
          throw new Error('boom');
        }),
      /boom/,
    );
    assert.equal(storage.isMaintenanceRunning(), false);
  });

  it('getStorageStatus omits raw filesystem database.path', () => {
    const status = storage.getStorageStatus();
    const dbMeta = status.database as Record<string, unknown>;

    assert.equal('path' in dbMeta, false, 'database.path must not be exposed');
    assert.equal(status.database.filename, ':memory:');
    assert.equal(typeof status.filesystem.total_bytes, 'number');
    assert.equal(typeof status.filesystem.free_bytes, 'number');
    assert.equal(typeof status.timestamp, 'string');
  });
});

describe('Automations & Scheduler Safety', () => {
  beforeEach(() => {
    database.closeDb();
    process.env.DATABASE_PATH = ':memory:';
    database.getDb();
    automations.invalidateAutomationCache();
    automations.clearSustainedState();
    scheduler.resetActuatorStates();
  });

  it('evaluateAutomations ignores NaN/Infinity and honors UTC cooldown accurately', () => {
    const db = database.getDb();

    db.prepare(`
      INSERT INTO sensors (id, name, type, unit, topic)
      VALUES ('sensor-temp', 'Canopy Temp', 'sensor', '°C', 'airoponic/telemetry/temp')
    `).run();

    const actions = JSON.stringify([
      { type: 'notification', severity: 'warning', message: 'Temp alert: {value}' },
    ]);

    db.prepare(`
      INSERT INTO automations (
        id, name, enabled, sensor_id, operator, threshold,
        sustained_seconds, cooldown_seconds, actions
      )
      VALUES ('rule-temp-high', 'High Temp', 1, 'sensor-temp', '>', 25, 0, 60, ?)
    `).run(actions);

    // 1. NaN and Infinity must be ignored without triggering.
    automations.evaluateAutomations('sensor-temp', Number.NaN);
    automations.evaluateAutomations('sensor-temp', Number.POSITIVE_INFINITY);
    automations.evaluateAutomations('sensor-temp', Number.NEGATIVE_INFINITY);

    const afterInvalid = db
      .prepare('SELECT trigger_count FROM automations WHERE id = ?')
      .get('rule-temp-high') as { trigger_count: number };
    assert.equal(afterInvalid.trigger_count, 0);

    // 2. Test UTC cooldown honoring SQLite UTC last_triggered_at.
    const nowMs = Date.now();

    // Set last_triggered_at to 10 seconds prior in SQLite UTC format (within 60s cooldown).
    const tenSecAgoSqlite = timeUtils.formatSqliteUtc(new Date(nowMs - 10_000));
    db.prepare('UPDATE automations SET last_triggered_at = ? WHERE id = ?').run(
      tenSecAgoSqlite,
      'rule-temp-high',
    );
    automations.invalidateAutomationCache();

    automations.evaluateAutomations('sensor-temp', 30);
    const duringCooldown = db
      .prepare('SELECT trigger_count FROM automations WHERE id = ?')
      .get('rule-temp-high') as { trigger_count: number };
    assert.equal(duringCooldown.trigger_count, 0, 'Should not trigger during active UTC cooldown');

    // Set last_triggered_at to 120 seconds prior in SQLite UTC format (beyond 60s cooldown).
    const twoMinAgoSqlite = timeUtils.formatSqliteUtc(new Date(nowMs - 120_000));
    db.prepare('UPDATE automations SET last_triggered_at = ? WHERE id = ?').run(
      twoMinAgoSqlite,
      'rule-temp-high',
    );
    automations.invalidateAutomationCache();

    automations.evaluateAutomations('sensor-temp', 30);

    const afterCooldown = db
      .prepare('SELECT trigger_count, last_triggered_at FROM automations WHERE id = ?')
      .get('rule-temp-high') as { trigger_count: number; last_triggered_at: string | null };
    assert.equal(afterCooldown.trigger_count, 1, 'Should trigger once UTC cooldown expires');
    assert.equal(typeof afterCooldown.last_triggered_at, 'string');

    const notifCount = db
      .prepare('SELECT COUNT(*) as count FROM notifications WHERE automation_id = ?')
      .get('rule-temp-high') as { count: number };
    assert.equal(notifCount.count, 1);

    // Immediate follow-up evaluation must NOT spam because fresh SQLite UTC last_triggered_at is within cooldown.
    automations.evaluateAutomations('sensor-temp', 31);
    const afterImmediate = db
      .prepare('SELECT trigger_count FROM automations WHERE id = ?')
      .get('rule-temp-high') as { trigger_count: number };
    assert.equal(afterImmediate.trigger_count, 1, 'Should not spam during fresh UTC cooldown');
  });

  it('evaluateAutomations resets sustained condition state when clearSustainedState(id) is called', (t) => {
    const db = database.getDb();

    db.prepare(`
      INSERT INTO sensors (id, name, type, unit, topic)
      VALUES ('sensor-rh', 'Humidity', 'sensor', '%', 'airoponic/telemetry/rh')
    `).run();

    db.prepare(`
      INSERT INTO automations (
        id, name, enabled, sensor_id, operator, threshold,
        sustained_seconds, cooldown_seconds, actions
      )
      VALUES ('rule-rh-sustained', 'Sustained High RH', 1, 'sensor-rh', '>=', 80, 10, 0, '[]')
    `).run();

    let fakeNow = Date.UTC(2026, 11, 24, 15, 0, 0);
    t.mock.method(Date, 'now', () => fakeNow);

    // Initial breach starts sustained timer at T0.
    automations.evaluateAutomations('sensor-rh', 85);
    assert.equal(
      (
        db
          .prepare('SELECT trigger_count FROM automations WHERE id = ?')
          .get('rule-rh-sustained') as { trigger_count: number }
      ).trigger_count,
      0,
    );

    // Clear sustained state mid-window at T0 + 6s.
    fakeNow += 6_000;
    automations.clearSustainedState('rule-rh-sustained');

    // At T0 + 12s (would have triggered if state wasn't cleared), it must re-seed firstSeen instead.
    fakeNow += 6_000;
    automations.evaluateAutomations('sensor-rh', 85);
    assert.equal(
      (
        db
          .prepare('SELECT trigger_count FROM automations WHERE id = ?')
          .get('rule-rh-sustained') as { trigger_count: number }
      ).trigger_count,
      0,
      'Clearing sustained state must prevent trigger until a full new window elapses',
    );

    // Advance 10s past the re-seeded timestamp -> now it triggers.
    fakeNow += 10_000;
    automations.evaluateAutomations('sensor-rh', 85);
    assert.equal(
      (
        db
          .prepare('SELECT trigger_count FROM automations WHERE id = ?')
          .get('rule-rh-sustained') as { trigger_count: number }
      ).trigger_count,
      1,
    );
  });

  it('scheduler treats phase.end_day === 0 as active only on day 0 and NOT unbounded', (t) => {
    const db = database.getDb();

    db.prepare(`
      INSERT INTO sensors (id, name, type, topic, command_topic)
      VALUES ('act-mist', 'Mist Pump', 'actuator', 'airoponic/telemetry/mist', 'pio/cmd/mist')
    `).run();

    db.prepare(`
      INSERT INTO grows (id, name, start_date, status)
      VALUES ('grow-day0', 'Day Zero Test Grow', '2026-12-24 00:00:00', 'active')
    `).run();

    db.prepare(`
      INSERT INTO protocol_phases (id, grow_id, name, order_index, start_day, end_day)
      VALUES ('phase-day0', 'grow-day0', 'Inoculation Day 0', 0, 0, 0)
    `).run();

    db.prepare(`
      INSERT INTO actuator_schedules (
        id, actuator_id, name, enabled, mode, interval_seconds, on_seconds, grow_id, phase_id, priority
      )
      VALUES ('sched-day0', 'act-mist', 'Day 0 Mist', 1, 'duty_cycle', 60, 5, 'grow-day0', 'phase-day0', 10)
    `).run();

    scheduler.reloadSchedules();

    // Day 0 (12:00 UTC on start_date) -> active!
    let fakeNow = Date.UTC(2026, 11, 24, 12, 0, 0);
    t.mock.method(Date, 'now', () => fakeNow);

    const onDay0 = scheduler.getActiveScheduleForActuator('act-mist');
    assert.ok(onDay0 !== null, 'Schedule with end_day === 0 must be active on day 0');
    assert.equal(onDay0.id, 'sched-day0');

    // Day 1 (00:01 UTC next day) -> must NOT be active (end_day === 0 is bounded, not unbounded!).
    fakeNow = Date.UTC(2026, 11, 25, 0, 1, 0);
    const onDay1 = scheduler.getActiveScheduleForActuator('act-mist');
    assert.equal(onDay1, null, 'Schedule with end_day === 0 must NOT remain active on day 1');

    // Before start (Day -1) -> must NOT be active.
    fakeNow = Date.UTC(2026, 11, 23, 18, 0, 0);
    const onDayMinus1 = scheduler.getActiveScheduleForActuator('act-mist');
    assert.equal(onDayMinus1, null, 'Schedule must not be active before start_day');

    // Contrast: end_day = null IS unbounded.
    db.prepare('UPDATE protocol_phases SET end_day = NULL WHERE id = ?').run('phase-day0');
    scheduler.reloadSchedules();
    fakeNow = Date.UTC(2027, 2, 15, 12, 0, 0);
    const unbounded = scheduler.getActiveScheduleForActuator('act-mist');
    assert.ok(unbounded !== null, 'Schedule with end_day === null should remain unbounded');
  });
});
