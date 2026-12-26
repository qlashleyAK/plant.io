import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { getDb } from './database';
import { getMqttClient } from './mqtt';
import { sendPushNotifications } from './push';
import { performAiReview } from './ai-review';
import { nowSqlite, parseUtcTimestamp } from './utils/time';

interface AutomationRule {
  id: string;
  name: string;
  enabled: number;
  sensor_id: string;
  operator: string;
  threshold: number;
  sustained_seconds: number;
  cooldown_seconds: number;
  last_triggered_at: string | null;
  trigger_count: number;
  actions: string;
}

interface Action {
  type: 'mqtt_command' | 'notification' | 'capture';
  topic?: string;
  payload?: string;
  severity?: 'info' | 'warning' | 'critical';
  message?: string;
  camera_id?: string;
  grow_id?: string;
}

interface SustainedEntry {
  firstSeen: number;
  lastSeen: number;
}

interface TimepointRow {
  id: string;
  grow_id: string;
  grow_name: string;
  title: string;
  type: string;
  scheduled_at: string;
  camera_id: string | null;
  ai_config: string | null;
}

const VALID_SEVERITIES = new Set<'info' | 'warning' | 'critical'>(['info', 'warning', 'critical']);
const CACHE_TTL_MS = 15_000;

const sustainedState = new Map<string, SustainedEntry>();
const rulesCache = new Map<string, { rules: AutomationRule[]; expiresAt: number }>();
let cachedDb: Database.Database | null = null;
let actuatorTopicsCache: { topics: Set<string>; expiresAt: number } | null = null;

let timepointIntervalHandle: ReturnType<typeof setInterval> | null = null;
let timepointStartupHandle: ReturnType<typeof setTimeout> | null = null;

export function clearSustainedState(ruleId?: string): void {
  if (ruleId !== undefined) {
    sustainedState.delete(ruleId);
  } else {
    sustainedState.clear();
  }
}

export function invalidateAutomationCache(): void {
  rulesCache.clear();
  actuatorTopicsCache = null;
}

function ensureCacheFreshForDb(db: Database.Database): void {
  if (cachedDb !== db) {
    cachedDb = db;
    rulesCache.clear();
    actuatorTopicsCache = null;
  }
}

function getRulesForSensor(db: Database.Database, sensorId: string, now: number): AutomationRule[] {
  ensureCacheFreshForDb(db);
  const cached = rulesCache.get(sensorId);
  if (cached && now < cached.expiresAt) {
    return cached.rules;
  }

  const rules = db
    .prepare('SELECT * FROM automations WHERE sensor_id = ? AND enabled = 1')
    .all(sensorId) as AutomationRule[];
  rulesCache.set(sensorId, { rules, expiresAt: now + CACHE_TTL_MS });
  return rules;
}

function isRegisteredActuatorCommandTopic(
  db: Database.Database,
  topic: string,
  now: number,
): boolean {
  ensureCacheFreshForDb(db);

  if (actuatorTopicsCache && now < actuatorTopicsCache.expiresAt) {
    if (actuatorTopicsCache.topics.has(topic)) {
      return true;
    }
    // Re-check DB directly on cache miss so newly discovered actuators are recognized immediately.
    const row = db
      .prepare("SELECT 1 FROM sensors WHERE type = 'actuator' AND command_topic = ? LIMIT 1")
      .get(topic);
    if (row) {
      actuatorTopicsCache.topics.add(topic);
      return true;
    }
    return false;
  }

  const rows = db
    .prepare("SELECT command_topic FROM sensors WHERE type = 'actuator' AND command_topic IS NOT NULL")
    .all() as { command_topic: string }[];
  const topics = new Set(rows.map((r) => r.command_topic));
  actuatorTopicsCache = { topics, expiresAt: now + CACHE_TTL_MS };
  return topics.has(topic);
}

function evaluateCondition(value: number, operator: string, threshold: number): boolean {
  switch (operator) {
    case '<': return value < threshold;
    case '<=': return value <= threshold;
    case '>': return value > threshold;
    case '>=': return value >= threshold;
    case '==': return value === threshold;
    case '!=': return value !== threshold;
    default: return false;
  }
}

function formatActionMessage(template: string, sensorLabel: string, value: number): string {
  return template.replace(/\{sensor\}|\{value\}/g, (token) =>
    token === '{sensor}' ? sensorLabel : String(value),
  );
}

function formatScheduledTime(ts: string): string {
  const ms = parseUtcTimestamp(ts);
  if (!Number.isFinite(ms)) return ts;
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

export function evaluateAutomations(sensorId: string, value: number): void {
  if (!Number.isFinite(value)) return;

  const db = getDb();
  const now = Date.now();
  const rules = getRulesForSensor(db, sensorId, now);

  if (rules.length === 0) return;

  const currentSqliteTime = nowSqlite();

  for (const rule of rules) {
    const conditionMet = evaluateCondition(value, rule.operator, rule.threshold);

    if (!conditionMet) {
      sustainedState.delete(rule.id);
      continue;
    }

    if (rule.sustained_seconds > 0) {
      const gapResetMs = Math.max(rule.sustained_seconds * 2, 300) * 1000;
      const entry = sustainedState.get(rule.id);
      if (!entry || now - entry.lastSeen > gapResetMs) {
        sustainedState.set(rule.id, { firstSeen: now, lastSeen: now });
        continue;
      }
      entry.lastSeen = now;
      if ((now - entry.firstSeen) / 1000 < rule.sustained_seconds) {
        continue;
      }
    }

    if (rule.last_triggered_at) {
      const lastTriggered = parseUtcTimestamp(rule.last_triggered_at);
      if (Number.isFinite(lastTriggered) && (now - lastTriggered) / 1000 < rule.cooldown_seconds) {
        continue;
      }
    }

    sustainedState.delete(rule.id);

    db.prepare(
      'UPDATE automations SET last_triggered_at = ?, trigger_count = trigger_count + 1 WHERE id = ?',
    ).run(currentSqliteTime, rule.id);
    rule.last_triggered_at = currentSqliteTime;
    rule.trigger_count += 1;

    let parsedActions: unknown;
    try {
      parsedActions = JSON.parse(rule.actions);
    } catch (err) {
      console.warn(
        `[AUTO] Failed to parse actions JSON for rule "${rule.name}" (${rule.id}):`,
        err instanceof Error ? err.message : String(err),
      );
      continue;
    }

    if (!Array.isArray(parsedActions)) {
      console.warn(`[AUTO] Rule "${rule.name}" (${rule.id}) actions is not an array`);
      continue;
    }

    const sensor = db
      .prepare('SELECT name, unit FROM sensors WHERE id = ?')
      .get(sensorId) as { name: string; unit: string | null } | undefined;
    const sensorLabel = sensor ? `${sensor.name} (${value}${sensor.unit || ''})` : sensorId;

    for (const rawAction of parsedActions) {
      if (!rawAction || typeof rawAction !== 'object' || Array.isArray(rawAction)) {
        continue;
      }
      const action = rawAction as Partial<Action>;

      if (action.type === 'mqtt_command') {
        const topic = typeof action.topic === 'string' ? action.topic.trim() : '';
        if (!topic) continue;
        if (!isRegisteredActuatorCommandTopic(db, topic, now)) {
          console.warn(
            `[AUTO] Blocked mqtt_command for rule "${rule.name}": topic "${topic}" is not a registered actuator command_topic`,
          );
          continue;
        }
        const client = getMqttClient();
        if (client?.connected) {
          const payload = typeof action.payload === 'string' ? action.payload : String(action.payload ?? '');
          client.publish(topic, payload, { qos: 1 });
          console.log(`[AUTO] ${rule.name}: published to ${topic}`);
        }
      } else if (action.type === 'notification') {
        const notifId = crypto.randomUUID();
        const severity: 'info' | 'warning' | 'critical' =
          action.severity && VALID_SEVERITIES.has(action.severity)
            ? action.severity
            : 'warning';
        const message =
          typeof action.message === 'string' && action.message.length > 0
            ? formatActionMessage(action.message, sensorLabel, value)
            : `${rule.name}: ${sensorLabel} triggered (${rule.operator} ${rule.threshold})`;

        db.prepare(`
          INSERT INTO notifications (id, type, severity, title, message, automation_id, sensor_id)
          VALUES (?, 'automation', ?, ?, ?, ?, ?)
        `).run(notifId, severity, rule.name, message, rule.id, sensorId);

        console.log(`[AUTO] ${rule.name}: notification created (${severity})`);

        const client = getMqttClient();
        if (client?.connected) {
          client.publish(
            'pio/notifications',
            JSON.stringify({
              id: notifId,
              type: 'automation',
              severity,
              title: rule.name,
              message,
            }),
            { qos: 1 },
          );
        }

        sendPushNotifications(rule.name, message, {
          type: 'automation',
          notificationId: notifId,
          sensorId,
        }).catch((err: unknown) =>
          console.error(
            '[PUSH] automation send failed:',
            err instanceof Error ? err.message : String(err),
          ),
        );
      } else if (action.type === 'capture' && typeof action.camera_id === 'string' && action.camera_id.trim()) {
        const client = getMqttClient();
        if (client?.connected) {
          client.publish(
            'pio/capture/trigger',
            JSON.stringify({
              camera_id: action.camera_id.trim(),
              grow_id: typeof action.grow_id === 'string' ? action.grow_id : null,
              source: 'automation',
              automation_id: rule.id,
            }),
            { qos: 1 },
          );
          console.log(`[AUTO] ${rule.name}: capture triggered for camera ${action.camera_id}`);
        }
      }
    }
  }
}

export function startTimepointChecker(): void {
  stopTimepointChecker();
  const INTERVAL_MS = 60_000;

  timepointIntervalHandle = setInterval(() => {
    try {
      checkTimepoints();
    } catch (err) {
      console.error('[TP-CHECK] Error:', err instanceof Error ? err.message : String(err));
    }
  }, INTERVAL_MS);

  timepointStartupHandle = setTimeout(() => {
    timepointStartupHandle = null;
    try {
      checkTimepoints();
    } catch (err) {
      console.warn(
        '[TP-CHECK] Initial check failed:',
        err instanceof Error ? err.message : String(err),
      );
    }
  }, 5_000);
}

export function stopTimepointChecker(): void {
  if (timepointIntervalHandle) {
    clearInterval(timepointIntervalHandle);
    timepointIntervalHandle = null;
  }
  if (timepointStartupHandle) {
    clearTimeout(timepointStartupHandle);
    timepointStartupHandle = null;
  }
}

function checkTimepoints(): void {
  const db = getDb();
  const currentSqliteTime = nowSqlite();

  const overduePoints = db
    .prepare(`
      SELECT tp.id, tp.grow_id, tp.title, tp.type, tp.scheduled_at, tp.camera_id, tp.ai_config,
        g.name as grow_name
      FROM timepoints tp
      JOIN grows g ON tp.grow_id = g.id
      WHERE tp.status = 'pending' AND tp.scheduled_at <= ? AND g.status = 'active'
    `)
    .all(currentSqliteTime) as TimepointRow[];

  for (const tp of overduePoints) {
    const updateRes = db
      .prepare("UPDATE timepoints SET status = 'overdue' WHERE id = ? AND status = 'pending'")
      .run(tp.id);

    if (updateRes.changes === 0) {
      continue;
    }

    const existingOverdue = db
      .prepare(`
        SELECT id FROM notifications
        WHERE timepoint_id = ? AND type = 'timepoint' AND title LIKE 'Timepoint overdue:%'
        LIMIT 1
      `)
      .get(tp.id);

    if (!existingOverdue) {
      const notifId = crypto.randomUUID();
      const title = `Timepoint overdue: ${tp.title}`;
      const message = `"${tp.title}" for grow "${tp.grow_name}" was due at ${formatScheduledTime(tp.scheduled_at)}`;

      db.prepare(`
        INSERT INTO notifications (id, type, severity, title, message, timepoint_id)
        VALUES (?, 'timepoint', 'warning', ?, ?, ?)
      `).run(notifId, title, message, tp.id);

      const client = getMqttClient();
      if (client?.connected) {
        client.publish(
          'pio/notifications',
          JSON.stringify({
            id: notifId,
            type: 'timepoint',
            severity: 'warning',
            title,
            message,
          }),
          { qos: 1 },
        );
      }

      sendPushNotifications(title, message, {
        type: 'timepoint',
        notificationId: notifId,
        timepointId: tp.id,
      }).catch((err: unknown) =>
        console.error(
          '[PUSH] overdue tp send failed:',
          err instanceof Error ? err.message : String(err),
        ),
      );
    }

    // Automatic photo capture & AI review always execute regardless of notification deduplication.
    if (tp.type === 'photo' && tp.camera_id) {
      const client = getMqttClient();
      if (client?.connected) {
        client.publish(
          'pio/capture/trigger',
          JSON.stringify({
            camera_id: tp.camera_id,
            grow_id: tp.grow_id,
            timepoint_id: tp.id,
            source: 'timepoint',
          }),
          { qos: 1 },
        );
        console.log(
          `[TP-CHECK] Photo capture triggered for timepoint "${tp.title}", camera ${tp.camera_id}`,
        );
      }
    }

    if (tp.ai_config) {
      try {
        const aiCfg = JSON.parse(tp.ai_config) as { enabled?: unknown };
        if (aiCfg && aiCfg.enabled === true) {
          performAiReview(tp.id).catch((err: unknown) =>
            console.error(
              `[TP-CHECK] AI review failed for "${tp.title}":`,
              err instanceof Error ? err.message : String(err),
            ),
          );
        }
      } catch (err) {
        console.warn(
          `[TP-CHECK] Invalid ai_config JSON on timepoint "${tp.title}" (${tp.id}):`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  const upcomingPoints = db
    .prepare(`
      SELECT tp.id, tp.grow_id, tp.title, tp.type, tp.scheduled_at, tp.camera_id, tp.ai_config,
        g.name as grow_name
      FROM timepoints tp
      JOIN grows g ON tp.grow_id = g.id
      WHERE tp.status = 'pending' AND g.status = 'active'
        AND tp.scheduled_at > ? AND tp.scheduled_at <= datetime(?, '+15 minutes')
    `)
    .all(currentSqliteTime, currentSqliteTime) as TimepointRow[];

  for (const tp of upcomingPoints) {
    const existingUpcoming = db
      .prepare(`
        SELECT id FROM notifications
        WHERE timepoint_id = ? AND type = 'timepoint' AND title LIKE 'Upcoming:%'
        LIMIT 1
      `)
      .get(tp.id);

    if (existingUpcoming) continue;

    const notifId = crypto.randomUUID();
    const title = `Upcoming: ${tp.title}`;
    const message = `"${tp.title}" for grow "${tp.grow_name}" is due at ${formatScheduledTime(tp.scheduled_at)}`;

    db.prepare(`
      INSERT INTO notifications (id, type, severity, title, message, timepoint_id)
      VALUES (?, 'timepoint', 'info', ?, ?, ?)
    `).run(notifId, title, message, tp.id);

    const client = getMqttClient();
    if (client?.connected) {
      client.publish(
        'pio/notifications',
        JSON.stringify({
          id: notifId,
          type: 'timepoint',
          severity: 'info',
          title,
          message,
        }),
        { qos: 1 },
      );
    }

    sendPushNotifications(title, message, {
      type: 'timepoint',
      notificationId: notifId,
      timepointId: tp.id,
    }).catch((err: unknown) =>
      console.error(
        '[PUSH] upcoming tp send failed:',
        err instanceof Error ? err.message : String(err),
      ),
    );
  }
}
