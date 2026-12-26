import { create } from 'zustand';
import type { GaugeConfig, GaugeSegment, Sensor } from '../types';
import { parseTelemetryPayload } from '../utils/time';

export interface LiveValue {
  value: number | string;
  timestamp: number;
}

interface SensorState {
  sensors: Map<string, Sensor>;
  topicToId: Map<string, string>;
  liveValues: Map<string, LiveValue>;
  connected: boolean;

  setSensors: (sensors: Sensor[]) => void;
  updateLiveValue: (topic: string, rawPayload: string) => void;
  setConnected: (connected: boolean) => void;
  getSensorByTopic: (topic: string) => Sensor | undefined;
  registerDiscovery: (payload: unknown) => void;
  reset: () => void;
}

const MQTT_DISCOVERY_GRACE_MS = 60_000;
const mqttDiscoveredAt = new Map<string, number>();

function parseGaugeConfig(raw: unknown): GaugeConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.min !== 'number' ||
    !Number.isFinite(record.min) ||
    typeof record.max !== 'number' ||
    !Number.isFinite(record.max) ||
    record.max <= record.min
  ) {
    return null;
  }

  const segments: GaugeSegment[] = Array.isArray(record.segments)
    ? record.segments.filter(
        (seg): seg is GaugeSegment =>
          Boolean(seg) &&
          typeof seg === 'object' &&
          typeof (seg as Record<string, unknown>).from === 'number' &&
          Number.isFinite((seg as Record<string, unknown>).from) &&
          typeof (seg as Record<string, unknown>).color === 'string' &&
          (seg as Record<string, unknown>).color !== '',
      )
    : [];

  return {
    min: record.min,
    max: record.max,
    segments,
  };
}

export const useSensorStore = create<SensorState>((set, get) => ({
  sensors: new Map(),
  topicToId: new Map(),
  liveValues: new Map(),
  connected: false,

  setSensors: (incoming) => {
    const { sensors: currentSensors, liveValues } = get();
    const now = Date.now();
    const nextSensors = new Map<string, Sensor>();

    for (const s of incoming) {
      nextSensors.set(s.id, s);
      mqttDiscoveredAt.delete(s.id);
    }

    // Preserve fresh MQTT discoveries that may not yet have appeared in an in-flight API fetch
    for (const [id, discoveredTs] of mqttDiscoveredAt.entries()) {
      if (now - discoveredTs < MQTT_DISCOVERY_GRACE_MS) {
        const existing = currentSensors.get(id);
        if (existing && !nextSensors.has(id)) {
          nextSensors.set(id, existing);
        }
      } else {
        mqttDiscoveredAt.delete(id);
      }
    }

    const nextTopicToId = new Map<string, string>();
    for (const s of nextSensors.values()) {
      if (s.topic) {
        nextTopicToId.set(s.topic, s.id);
      }
    }

    // Prune live values for deleted sensors
    const nextLiveValues = new Map<string, LiveValue>();
    for (const [id, val] of liveValues.entries()) {
      if (nextSensors.has(id)) {
        nextLiveValues.set(id, val);
      }
    }

    set({
      sensors: nextSensors,
      topicToId: nextTopicToId,
      liveValues: nextLiveValues,
    });
  },

  updateLiveValue: (topic, rawPayload) => {
    const { topicToId, liveValues } = get();
    const sensorId = topicToId.get(topic);
    if (!sensorId) return;

    const parsed = parseTelemetryPayload(rawPayload);
    const nextLiveValues = new Map(liveValues);
    nextLiveValues.set(sensorId, {
      value: parsed.value,
      timestamp: parsed.eventTimeMs ?? Date.now(),
    });
    set({ liveValues: nextLiveValues });
  },

  setConnected: (connected) => set({ connected }),

  getSensorByTopic: (topic) => {
    const { topicToId, sensors } = get();
    const id = topicToId.get(topic);
    return id ? sensors.get(id) : undefined;
  },

  registerDiscovery: (payload) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    const record = payload as Record<string, unknown>;

    const id = typeof record.id === 'string' ? record.id.trim() : '';
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    const topic = typeof record.topic === 'string' ? record.topic.trim() : '';
    const type = record.type === 'sensor' || record.type === 'actuator' ? record.type : null;

    if (!id || !name || !topic || !type) return;

    const dataType: 'number' | 'binary' =
      record.data_type === 'binary'
        ? 'binary'
        : record.data_type === 'number'
          ? 'number'
          : type === 'actuator'
            ? 'binary'
            : 'number';

    const unit = typeof record.unit === 'string' ? record.unit : '';
    const icon = typeof record.icon === 'string' ? record.icon : '';
    const commandTopic =
      typeof record.command_topic === 'string' && record.command_topic.trim()
        ? record.command_topic.trim()
        : undefined;
    const gaugeConfig = parseGaugeConfig(record.gauge);

    const { sensors, topicToId } = get();
    const nextSensors = new Map(sensors);
    const nextTopicToId = new Map(topicToId);
    const existing = nextSensors.get(id);

    if (existing && existing.topic && existing.topic !== topic) {
      if (nextTopicToId.get(existing.topic) === id) {
        nextTopicToId.delete(existing.topic);
      }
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
      command_topic: commandTopic ?? existing?.command_topic,
      gauge_config: gaugeConfig ?? existing?.gauge_config ?? null,
      discovered_at: existing?.discovered_at || nowIso,
      last_seen: nowIso,
      last_value: existing?.last_value ?? null,
      last_value_text: existing?.last_value_text ?? null,
      last_reading: existing?.last_reading ?? null,
    });
    nextTopicToId.set(topic, id);
    mqttDiscoveredAt.set(id, Date.now());

    set({ sensors: nextSensors, topicToId: nextTopicToId });
  },

  reset: () => {
    mqttDiscoveredAt.clear();
    set({
      sensors: new Map(),
      topicToId: new Map(),
      liveValues: new Map(),
      connected: false,
    });
  },
}));
