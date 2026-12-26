import crypto from 'crypto';
import mqtt from 'mqtt';
import { getDb } from './database';
import { evaluateAutomations } from './automations';
import { reloadSchedules, resetActuatorStates } from './scheduler';
import { formatSqliteUtc, normalizeSqliteTimestamp, parseUtcTimestamp } from './utils/time';
import { parseBinaryState } from './utils/validation';

const BROKER_URL = process.env.MQTT_BROKER || 'mqtt://localhost:1883';
const MAX_TELEMETRY_TEXT_LEN = 4096;
const CLOCK_DIFF_THRESHOLD_MS = 5 * 60_000;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

let client: mqtt.MqttClient | undefined;
let connectPromise: Promise<mqtt.MqttClient> | null = null;

interface SensorConfig {
  id: string;
  name: string;
  type: 'sensor' | 'actuator';
  data_type?: string;
  unit?: string;
  icon?: string;
  topic: string;
  command_topic?: string | null;
  gauge?: unknown;
}

interface SensorMeta {
  id: string;
  unit: string;
}

interface TelemetryEnvelope {
  value: number | string | boolean;
  event_time?: string;
  timestamp?: string;
  grow_id?: string;
  observation_id?: string;
  device_id?: string;
  unit?: string;
  quality_flags?: string[];
  sequence?: number;
}

const topicToSensor = new Map<string, SensorMeta>();
let activeGrowCache: { id: string | null; expiresAt: number } = { id: null, expiresAt: 0 };

export function getMqttClient(): mqtt.MqttClient | undefined {
  return client;
}

export function invalidateActiveGrowCache(): void {
  activeGrowCache = { id: null, expiresAt: 0 };
}

export async function stopMqtt(): Promise<void> {
  const active = client;
  client = undefined;
  connectPromise = null;
  if (!active) return;

  if (active.connected) {
    try {
      active.publish('pio/status/api', 'offline', { retain: true, qos: 1 });
    } catch {
      // Best-effort offline status before close.
    }
  }

  await new Promise<void>((resolve) => {
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      resolve();
    };
    const timeout = setTimeout(done, 3_000);
    timeout.unref();
    active.end(false, {}, done);
  });
}

function subscribeDynamicTopics(mqttClient: mqtt.MqttClient): void {
  for (const topic of topicToSensor.keys()) {
    if (!topic.startsWith('airoponic/telemetry/')) {
      mqttClient.subscribe(topic, { qos: 0 });
    }
  }
}

export function initMqtt(): Promise<mqtt.MqttClient> {
  if (client && !client.disconnecting) {
    return connectPromise || Promise.resolve(client);
  }

  const options: mqtt.IClientOptions = {
    clientId: `pio-api-${crypto.randomUUID().slice(0, 8)}`,
    clean: true,
    reconnectPeriod: 5_000,
    will: {
      topic: 'pio/status/api',
      payload: Buffer.from('offline'),
      qos: 1,
      retain: true,
    },
  };

  const username = (process.env.MQTT_USERNAME || '').trim();
  const password = process.env.MQTT_PASSWORD;
  if (username) {
    options.username = username;
    if (password !== undefined) {
      options.password = password;
    }
  }

  const mqttClient = mqtt.connect(BROKER_URL, options);
  client = mqttClient;

  connectPromise = new Promise<mqtt.MqttClient>((resolve, reject) => {
    let settled = false;

    mqttClient.on('connect', () => {
      console.log(`[MQTT] Connected to ${BROKER_URL}`);
      mqttClient.publish('pio/status/api', 'online', { retain: true, qos: 1 });

      mqttClient.subscribe('pio/discovery/#', { qos: 1 });
      mqttClient.subscribe('airoponic/telemetry/#', { qos: 0 });
      subscribeDynamicTopics(mqttClient);

      // Reconcile physical actuator state immediately after connect/reconnect.
      resetActuatorStates();

      if (!settled) {
        settled = true;
        resolve(mqttClient);
      }
    });

    mqttClient.on('reconnect', () => {
      console.log('[MQTT] Reconnecting to broker...');
      resetActuatorStates();
    });

    mqttClient.on('error', (err) => {
      console.error('[MQTT] Error:', err.message);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    mqttClient.on('message', (topic, payload) => {
      const message = payload.toString('utf8');

      if (topic.startsWith('pio/discovery/')) {
        handleDiscovery(topic, message);
      } else if (topic.startsWith('airoponic/telemetry/') || topicToSensor.has(topic)) {
        handleTelemetry(topic, message);
      }
    });
  });

  return connectPromise;
}

function isValidNonEmptyString(val: unknown, maxLen: number): val is string {
  return (
    typeof val === 'string' &&
    val.trim().length > 0 &&
    val.trim().length <= maxLen &&
    !CONTROL_CHAR_RE.test(val)
  );
}

function isValidMqttTopic(val: unknown, maxLen = 256): val is string {
  return (
    isValidNonEmptyString(val, maxLen) &&
    !val.includes('#') &&
    !val.includes('+')
  );
}

function sanitizeOptionalString(val: unknown, maxLen: number, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return fallback;
  return trimmed.slice(0, maxLen);
}

function handleDiscovery(_topic: string, message: string): void {
  try {
    const raw: unknown = JSON.parse(message);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      console.warn('[Discovery] Ignoring non-object discovery payload');
      return;
    }

    const candidate = raw as Partial<SensorConfig>;

    if (!isValidNonEmptyString(candidate.id, 128)) {
      console.warn('[Discovery] Ignoring payload with invalid id');
      return;
    }
    if (!isValidNonEmptyString(candidate.name, 200)) {
      console.warn(`[Discovery] Ignoring payload for "${candidate.id}": invalid name`);
      return;
    }
    if (candidate.type !== 'sensor' && candidate.type !== 'actuator') {
      console.warn(`[Discovery] Ignoring payload for "${candidate.id}": invalid type`);
      return;
    }
    if (!isValidMqttTopic(candidate.topic, 256)) {
      console.warn(`[Discovery] Ignoring payload for "${candidate.id}": invalid topic`);
      return;
    }

    let commandTopic: string | null = null;
    if (candidate.command_topic !== undefined && candidate.command_topic !== null && candidate.command_topic !== '') {
      if (!isValidMqttTopic(candidate.command_topic, 256)) {
        console.warn(`[Discovery] Ignoring payload for "${candidate.id}": invalid command_topic`);
        return;
      }
      commandTopic = candidate.command_topic.trim();
    }

    const id = candidate.id.trim();
    const name = candidate.name.trim();
    const sensorType = candidate.type;
    const topic = candidate.topic.trim();
    const dataType = sanitizeOptionalString(candidate.data_type, 64, 'number');
    const unit = sanitizeOptionalString(candidate.unit, 32, '');
    const icon = sanitizeOptionalString(candidate.icon, 64, '');
    const gaugeJson = candidate.gauge !== undefined && candidate.gauge !== null
      ? JSON.stringify(candidate.gauge)
      : null;

    const db = getDb();
    const existing = db
      .prepare('SELECT topic, command_topic FROM sensors WHERE id = ?')
      .get(id) as { topic: string; command_topic: string | null } | undefined;

    db.prepare(`
      INSERT INTO sensors (id, name, type, data_type, unit, icon, topic, command_topic, gauge_config, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        type = excluded.type,
        data_type = excluded.data_type,
        unit = excluded.unit,
        icon = excluded.icon,
        topic = excluded.topic,
        command_topic = excluded.command_topic,
        gauge_config = excluded.gauge_config,
        last_seen = datetime('now')
    `).run(id, name, sensorType, dataType, unit, icon, topic, commandTopic, gaugeJson);

    if (existing && existing.topic !== topic) {
      topicToSensor.delete(existing.topic);
      if (client?.connected && !existing.topic.startsWith('airoponic/telemetry/')) {
        const stillUsed = db
          .prepare('SELECT 1 FROM sensors WHERE topic = ? LIMIT 1')
          .get(existing.topic);
        if (!stillUsed) {
          client.unsubscribe(existing.topic);
        }
      }
    }

    topicToSensor.set(topic, { id, unit });

    if (client?.connected && !topic.startsWith('airoponic/telemetry/')) {
      client.subscribe(topic, { qos: 0 });
    }

    if (sensorType === 'actuator' && (!existing || existing.command_topic !== commandTopic)) {
      reloadSchedules();
    }

    console.log(`[Discovery] Registered ${sensorType}: ${name} (${id})`);
  } catch (err) {
    console.error(
      '[Discovery] Failed to parse:',
      err instanceof Error ? err.message : String(err),
    );
  }
}

function parseStrictNumericValue(raw: number | string | boolean): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === 'boolean') {
    return raw ? 1 : 0;
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (Number.isFinite(num)) {
    return num;
  }
  const binary = parseBinaryState(trimmed);
  if (binary === 'ON') return 1;
  if (binary === 'OFF') return 0;
  return null;
}

function optionalIdField(val: unknown, maxLen = 128): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > maxLen || CONTROL_CHAR_RE.test(trimmed)) return null;
  return trimmed;
}

function handleTelemetry(topic: string, message: string): void {
  const db = getDb();
  let sensor = topicToSensor.get(topic);

  if (!sensor) {
    const row = db
      .prepare('SELECT id, unit FROM sensors WHERE topic = ?')
      .get(topic) as SensorMeta | undefined;
    if (row) {
      sensor = { id: row.id, unit: row.unit || '' };
      topicToSensor.set(topic, sensor);
    } else {
      return;
    }
  }

  const envelope = parseTelemetryEnvelope(message);
  const rawPayload =
    message.length > MAX_TELEMETRY_TEXT_LEN
      ? message.slice(0, MAX_TELEMETRY_TEXT_LEN)
      : message;
  const rawValueText = String(envelope.value);
  const valueText =
    rawValueText.length > MAX_TELEMETRY_TEXT_LEN
      ? rawValueText.slice(0, MAX_TELEMETRY_TEXT_LEN)
      : rawValueText;

  const storeValue = parseStrictNumericValue(envelope.value);
  const ingestTime = formatSqliteUtc(new Date());
  const normalizedEvent = normalizeSqliteTimestamp(envelope.event_time ?? envelope.timestamp);
  const eventTime = normalizedEvent ?? ingestTime;

  const qualityFlags = Array.isArray(envelope.quality_flags)
    ? envelope.quality_flags
        .filter((flag): flag is string => typeof flag === 'string' && flag.trim().length > 0 && flag.length <= 64)
        .slice(0, 20)
    : [];

  if (message.length > MAX_TELEMETRY_TEXT_LEN) {
    qualityFlags.push('payload_truncated');
  }

  const eventMs = parseUtcTimestamp(eventTime);
  const ingestMs = parseUtcTimestamp(ingestTime);
  if (Number.isFinite(eventMs) && Number.isFinite(ingestMs)) {
    const diffMs = eventMs - ingestMs;
    if (diffMs > CLOCK_DIFF_THRESHOLD_MS) {
      qualityFlags.push('clock_skew');
    } else if (diffMs < -CLOCK_DIFF_THRESHOLD_MS) {
      qualityFlags.push('late_arrival');
    }
  }

  const envelopeGrowId = optionalIdField(envelope.grow_id);
  let resolvedGrowId: string | null = null;
  if (envelopeGrowId) {
    const growExists = db.prepare('SELECT 1 FROM grows WHERE id = ? LIMIT 1').get(envelopeGrowId);
    resolvedGrowId = growExists ? envelopeGrowId : null;
  } else {
    resolvedGrowId = getActiveGrowId();
  }

  const envelopeObsId = optionalIdField(envelope.observation_id);
  const resolvedObsId =
    envelopeObsId && db.prepare('SELECT 1 FROM observations WHERE id = ? LIMIT 1').get(envelopeObsId)
      ? envelopeObsId
      : null;

  const deviceId = optionalIdField(envelope.device_id) || sensor.id;
  const unit = optionalIdField(envelope.unit, 32) || sensor.unit || null;
  const sequence =
    typeof envelope.sequence === 'number' && Number.isSafeInteger(envelope.sequence)
      ? envelope.sequence
      : null;
  const dedupedFlagsJson = JSON.stringify(Array.from(new Set(qualityFlags)));

  const insertStmt = db.prepare(`
    INSERT INTO telemetry (
      sensor_id, topic, value, value_text, timestamp,
      event_time, ingest_time, grow_id, observation_id, device_id,
      unit, quality_flags, raw_payload, schema_version, sequence
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `);
  const touchSensorStmt = db.prepare('UPDATE sensors SET last_seen = ? WHERE id = ?');

  const persistReading = db.transaction((growId: string | null) => {
    insertStmt.run(
      sensor!.id,
      topic,
      storeValue,
      valueText,
      eventTime,
      eventTime,
      ingestTime,
      growId,
      resolvedObsId,
      deviceId,
      unit,
      dedupedFlagsJson,
      rawPayload,
      sequence,
    );
    touchSensorStmt.run(ingestTime, sensor!.id);
  });

  try {
    persistReading(resolvedGrowId);
  } catch (err) {
    const sqliteErr = err as { code?: string };
    if (sqliteErr?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' && resolvedGrowId !== null) {
      invalidateActiveGrowCache();
      try {
        persistReading(null);
      } catch (retryErr) {
        console.error('[Telemetry] Insert error after FK fallback:', retryErr);
        return;
      }
    } else {
      console.error('[Telemetry] Insert error:', err);
      return;
    }
  }

  if (storeValue !== null) {
    try {
      evaluateAutomations(sensor.id, storeValue);
    } catch (err) {
      console.error(
        `[Telemetry] Automation evaluation error for sensor "${sensor.id}":`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

export function rebuildTopicMap(): void {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, topic, unit FROM sensors')
    .all() as (SensorMeta & { topic: string })[];
  topicToSensor.clear();
  for (const row of rows) {
    topicToSensor.set(row.topic, { id: row.id, unit: row.unit || '' });
  }
  if (client?.connected) {
    subscribeDynamicTopics(client);
  }
}

function parseTelemetryEnvelope(message: string): TelemetryEnvelope {
  try {
    const parsed: unknown = JSON.parse(message);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'value' in parsed) {
      const candidate = parsed as Partial<TelemetryEnvelope>;
      if (
        typeof candidate.value === 'number' ||
        typeof candidate.value === 'string' ||
        typeof candidate.value === 'boolean'
      ) {
        return candidate as TelemetryEnvelope;
      }
    }
  } catch {
    // Legacy scalar payload.
  }
  return { value: message };
}

function getActiveGrowId(): string | null {
  if (Date.now() < activeGrowCache.expiresAt) return activeGrowCache.id;
  const row = getDb()
    .prepare("SELECT id FROM grows WHERE status = 'active' ORDER BY start_date DESC LIMIT 1")
    .get() as { id: string } | undefined;
  activeGrowCache = { id: row?.id || null, expiresAt: Date.now() + 30_000 };
  return activeGrowCache.id;
}
