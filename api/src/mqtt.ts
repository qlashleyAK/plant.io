import mqtt from 'mqtt';
import { getDb } from './database';
import { evaluateAutomations } from './automations';

const BROKER_URL = process.env.MQTT_BROKER || 'mqtt://localhost:1883';

let client: mqtt.MqttClient;

interface SensorConfig {
  id: string;
  name: string;
  type: 'sensor' | 'actuator';
  data_type: string;
  unit: string;
  icon: string;
  topic: string;
  command_topic?: string;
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

export function getMqttClient(): mqtt.MqttClient {
  return client;
}

export function initMqtt(): Promise<mqtt.MqttClient> {
  return new Promise((resolve, reject) => {
    client = mqtt.connect(BROKER_URL, {
      clientId: `pio-api-${Date.now()}`,
      clean: true,
      reconnectPeriod: 5000,
      will: {
        topic: 'pio/status/api',
        payload: Buffer.from('offline'),
        qos: 1,
        retain: true,
      },
    });

    client.on('connect', () => {
      console.log(`[MQTT] Connected to ${BROKER_URL}`);
      client.publish('pio/status/api', 'online', { retain: true, qos: 1 });

      client.subscribe('pio/discovery/#', { qos: 1 });
      client.subscribe('airoponic/telemetry/#', { qos: 0 });

      resolve(client);
    });

    client.on('error', (err) => {
      console.error('[MQTT] Error:', err.message);
      reject(err);
    });

    client.on('message', (topic, payload) => {
      const message = payload.toString();

      if (topic.startsWith('pio/discovery/')) {
        handleDiscovery(topic, message);
      } else if (topic.startsWith('airoponic/telemetry/')) {
        handleTelemetry(topic, message);
      }
    });
  });
}

function handleDiscovery(_topic: string, message: string) {
  try {
    const config: SensorConfig = JSON.parse(message);
    const db = getDb();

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
    `).run(
      config.id,
      config.name,
      config.type,
      config.data_type,
      config.unit,
      config.icon,
      config.topic,
      config.command_topic || null,
      config.gauge ? JSON.stringify(config.gauge) : null,
    );

    topicToSensor.set(config.topic, { id: config.id, unit: config.unit || '' });
    console.log(`[Discovery] Registered ${config.type}: ${config.name} (${config.id})`);
  } catch (err) {
    console.error('[Discovery] Failed to parse:', err);
  }
}

function handleTelemetry(topic: string, message: string) {
  let sensor = topicToSensor.get(topic);

  if (!sensor) {
    const db = getDb();
    const row = db.prepare('SELECT id, unit FROM sensors WHERE topic = ?').get(topic) as SensorMeta | undefined;
    if (row) {
      sensor = row;
      topicToSensor.set(topic, sensor);
    } else {
      return;
    }
  }

  const envelope = parseTelemetryEnvelope(message);
  const valueText = String(envelope.value);
  const numValue = typeof envelope.value === 'number' ? envelope.value : parseFloat(valueText);
  const isNumeric = !isNaN(numValue);

  // Convert binary text states to numeric for consistent storage
  const upper = valueText.trim().toUpperCase();
  const binaryVal = (upper === 'ON' || upper === 'TRUE') ? 1 : (upper === 'OFF' || upper === 'FALSE') ? 0 : null;
  const storeValue = isNumeric ? numValue : binaryVal;
  const ingestTime = sqliteTimestamp(new Date());
  const eventTime = normalizeEventTime(envelope.event_time || envelope.timestamp, ingestTime);
  const qualityFlags = Array.isArray(envelope.quality_flags)
    ? envelope.quality_flags.filter((flag): flag is string => typeof flag === 'string').slice(0, 20)
    : [];
  if (Math.abs(Date.parse(`${eventTime.replace(' ', 'T')}Z`) - Date.parse(`${ingestTime.replace(' ', 'T')}Z`)) > 5 * 60_000) {
    qualityFlags.push('late_arrival');
  }

  try {
    const db = getDb();
    db.prepare(`
      INSERT INTO telemetry (
        sensor_id, topic, value, value_text, timestamp,
        event_time, ingest_time, grow_id, observation_id, device_id,
        unit, quality_flags, raw_payload, schema_version, sequence
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `).run(
      sensor.id,
      topic,
      storeValue,
      valueText,
      eventTime,
      eventTime,
      ingestTime,
      envelope.grow_id || getActiveGrowId(),
      envelope.observation_id || null,
      envelope.device_id || sensor.id,
      envelope.unit || sensor.unit || null,
      JSON.stringify([...new Set(qualityFlags)]),
      message,
      Number.isInteger(envelope.sequence) ? envelope.sequence : null,
    );

    db.prepare(`UPDATE sensors SET last_seen = ? WHERE id = ?`).run(ingestTime, sensor.id);

    if (storeValue !== null) {
      evaluateAutomations(sensor.id, storeValue);
    }
  } catch (err) {
    console.error('[Telemetry] Insert error:', err);
  }
}

export function rebuildTopicMap() {
  const db = getDb();
  const rows = db.prepare('SELECT id, topic, unit FROM sensors').all() as (SensorMeta & { topic: string })[];
  topicToSensor.clear();
  for (const row of rows) {
    topicToSensor.set(row.topic, { id: row.id, unit: row.unit || '' });
  }
}

function parseTelemetryEnvelope(message: string): TelemetryEnvelope {
  try {
    const parsed = JSON.parse(message);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'value' in parsed) {
      const candidate = parsed as Partial<TelemetryEnvelope>;
      if (['number', 'string', 'boolean'].includes(typeof candidate.value)) {
        return candidate as TelemetryEnvelope;
      }
    }
  } catch {
    // Legacy scalar payload.
  }
  return { value: message };
}

function sqliteTimestamp(date: Date): string {
  return date.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, '');
}

function normalizeEventTime(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? fallback : sqliteTimestamp(parsed);
}

function getActiveGrowId(): string | null {
  if (Date.now() < activeGrowCache.expiresAt) return activeGrowCache.id;
  const row = getDb().prepare(`
    SELECT id FROM grows WHERE status = 'active' ORDER BY start_date DESC LIMIT 1
  `).get() as { id: string } | undefined;
  activeGrowCache = { id: row?.id || null, expiresAt: Date.now() + 30_000 };
  return activeGrowCache.id;
}
