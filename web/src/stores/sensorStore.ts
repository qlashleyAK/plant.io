import { create } from 'zustand';
import type { Sensor, GaugeConfig, GaugeSegment } from '../types';
import { parseTelemetryPayload } from '../utils/format';

export interface LiveValue {
  value: number | string;
  timestamp: number;
  receivedAt?: number;
}

export interface DiscoveryPayload {
  id: string;
  name: string;
  type: 'sensor' | 'actuator';
  data_type?: string;
  unit?: string;
  icon?: string;
  topic: string;
  command_topic?: string | null;
  gauge?: GaugeConfig | null;
}

interface SensorState {
  sensors: Map<string, Sensor>;
  topicToId: Map<string, string>;
  liveValues: Map<string, LiveValue>;
  liveHistory: Map<string, number[]>;
  connected: boolean;

  setSensors: (sensors: Sensor[]) => void;
  updateLiveValue: (topic: string, rawPayload: string) => void;
  seedHistory: (sensorId: string, values: number[]) => void;
  setConnected: (connected: boolean) => void;
  getSensorByTopic: (topic: string) => Sensor | undefined;
  registerDiscovery: (payload: unknown) => void;
}

export const MAX_LIVE_HISTORY = 24;
const MQTT_ONLY_RETENTION_MS = 5 * 60_000;
const mqttDiscoveredAt = new Map<string, number>();

function isValidGaugeConfig(raw: unknown): raw is GaugeConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.min !== 'number' || !Number.isFinite(candidate.min)) return false;
  if (typeof candidate.max !== 'number' || !Number.isFinite(candidate.max)) return false;
  if (!Array.isArray(candidate.segments)) return false;
  return candidate.segments.every(
    (seg): seg is GaugeSegment =>
      Boolean(seg) &&
      typeof seg === 'object' &&
      typeof (seg as GaugeSegment).from === 'number' &&
      Number.isFinite((seg as GaugeSegment).from) &&
      typeof (seg as GaugeSegment).color === 'string' &&
      (seg as GaugeSegment).color.trim().length > 0,
  );
}

function buildTopicIndex(sensors: Map<string, Sensor>): Map<string, string> {
  const index = new Map<string, string>();
  sensors.forEach((sensor) => {
    if (sensor.topic) {
      index.set(sensor.topic, sensor.id);
    }
  });
  return index;
}

export const useSensorStore = create<SensorState>((set, get) => ({
  sensors: new Map(),
  topicToId: new Map(),
  liveValues: new Map(),
  liveHistory: new Map(),
  connected: false,

  setSensors: (incoming) => {
    const now = Date.now();
    const prev = get().sensors;
    const merged = new Map<string, Sensor>();

    for (const sensor of incoming) {
      if (!sensor?.id) continue;
      merged.set(sensor.id, sensor);
    }

    // Preserve recently MQTT-discovered sensors not yet persisted/returned by the API.
    prev.forEach((sensor, id) => {
      if (merged.has(id)) return;
      const discoveredTs = mqttDiscoveredAt.get(id);
      if (discoveredTs !== undefined && now - discoveredTs <= MQTT_ONLY_RETENTION_MS) {
        merged.set(id, sensor);
      } else {
        mqttDiscoveredAt.delete(id);
      }
    });

    set({
      sensors: merged,
      topicToId: buildTopicIndex(merged),
    });
  },

  updateLiveValue: (topic, rawPayload) => {
    const { topicToId, liveValues, liveHistory } = get();
    const sensorId = topicToId.get(topic);
    if (!sensorId) return;

    const parsed = parseTelemetryPayload(rawPayload);
    const now = Date.now();
    const nextLive = new Map(liveValues);
    nextLive.set(sensorId, {
      value: parsed.value,
      timestamp: parsed.eventTimeMs ?? now,
      receivedAt: now,
    });

    if (typeof parsed.value === 'number' && Number.isFinite(parsed.value)) {
      const nextHistory = new Map(liveHistory);
      const prevSeries = nextHistory.get(sensorId) ?? [];
      const nextSeries =
        prevSeries.length >= MAX_LIVE_HISTORY
          ? [...prevSeries.slice(prevSeries.length - MAX_LIVE_HISTORY + 1), parsed.value]
          : [...prevSeries, parsed.value];
      nextHistory.set(sensorId, nextSeries);
      set({ liveValues: nextLive, liveHistory: nextHistory });
      return;
    }

    set({ liveValues: nextLive });
  },

  seedHistory: (sensorId, values) => {
    if (!sensorId || !Array.isArray(values)) return;
    const clean = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (clean.length === 0) return;

    const nextHistory = new Map(get().liveHistory);
    nextHistory.set(sensorId, clean.slice(-MAX_LIVE_HISTORY));
    set({ liveHistory: nextHistory });
  },

  setConnected: (connected) => set({ connected }),

  getSensorByTopic: (topic) => {
    const { topicToId, sensors } = get();
    const id = topicToId.get(topic);
    return id ? sensors.get(id) : undefined;
  },

  registerDiscovery: (payload) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    const raw = payload as Record<string, unknown>;

    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const topic = typeof raw.topic === 'string' ? raw.topic.trim() : '';
    const type = raw.type;

    if (!id || !name || !topic || (type !== 'sensor' && type !== 'actuator')) {
      return;
    }

    const dataType: 'number' | 'binary' = raw.data_type === 'binary' ? 'binary' : 'number';
    const unit = typeof raw.unit === 'string' ? raw.unit : '';
    const icon = typeof raw.icon === 'string' ? raw.icon : '';
    const commandTopic =
      typeof raw.command_topic === 'string' && raw.command_topic.trim().length > 0
        ? raw.command_topic.trim()
        : null;

    let gaugeConfig: GaugeConfig | null = null;
    if (raw.gauge !== undefined && raw.gauge !== null) {
      if (!isValidGaugeConfig(raw.gauge)) return;
      gaugeConfig = {
        min: raw.gauge.min,
        max: raw.gauge.max,
        segments: raw.gauge.segments.map((seg) => ({ from: seg.from, color: seg.color })),
      };
    }

    const { sensors, topicToId } = get();
    const nextSensors = new Map(sensors);
    const nextTopicToId = new Map(topicToId);
    const existing = nextSensors.get(id);

    if (existing && existing.topic !== topic) {
      nextTopicToId.delete(existing.topic);
    }

    const nowIso = new Date().toISOString();
    nextSensors.set(id, {
      id,
      name,
      type,
      data_type: dataType,
      unit,
      icon,
      topic,
      command_topic: commandTopic,
      gauge_config: gaugeConfig ?? existing?.gauge_config ?? null,
      discovered_at: existing?.discovered_at || nowIso,
      last_seen: nowIso,
      last_value: existing?.last_value ?? null,
      last_value_text: existing?.last_value_text ?? null,
      last_reading: existing?.last_reading ?? null,
    });
    nextTopicToId.set(topic, id);
    mqttDiscoveredAt.set(id, Date.now());

    set({
      sensors: nextSensors,
      topicToId: nextTopicToId,
    });
  },
}));
