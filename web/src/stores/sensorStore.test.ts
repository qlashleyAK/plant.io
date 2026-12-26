import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Sensor } from '../types';
import { useSensorStore } from './sensorStore';

function makeSensor(overrides: Partial<Sensor> = {}): Sensor {
  const id = overrides.id ?? 'sensor-1';
  return {
    id,
    name: 'Tent Temperature',
    type: 'sensor',
    data_type: 'number',
    unit: '°C',
    icon: 'thermometer',
    topic: `plantio/sensors/${id}`,
    command_topic: null,
    gauge_config: null,
    discovered_at: '2026-12-24T06:00:00.000Z',
    last_seen: '2026-12-24T06:00:00.000Z',
    last_value: null,
    last_value_text: null,
    last_reading: null,
    ...overrides,
  };
}

describe('useSensorStore', () => {
  beforeEach(() => {
    useSensorStore.setState({
      sensors: new Map(),
      topicToId: new Map(),
      liveValues: new Map(),
      connected: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('setSensors', () => {
    it('builds the O(1) topicToId index and resolves sensors via getSensorByTopic', () => {
      const temp = makeSensor({ id: 'api-temp', topic: 'plantio/tent/temp' });
      const hum = makeSensor({
        id: 'api-hum',
        name: 'Humidity',
        unit: '%',
        topic: 'plantio/tent/humidity',
      });

      useSensorStore.getState().setSensors([temp, hum]);

      const state = useSensorStore.getState();
      expect(state.sensors.size).toBe(2);
      expect(state.topicToId.get('plantio/tent/temp')).toBe('api-temp');
      expect(state.topicToId.get('plantio/tent/humidity')).toBe('api-hum');
      expect(state.getSensorByTopic('plantio/tent/temp')).toEqual(temp);
      expect(state.getSensorByTopic('plantio/tent/humidity')).toEqual(hum);
      expect(state.getSensorByTopic('plantio/tent/unknown')).toBeUndefined();
    });

    it('removes stale API sensors and their topic index entries when replaced', () => {
      const s1 = makeSensor({ id: 'api-old-1', topic: 'plantio/old/1' });
      const s2 = makeSensor({ id: 'api-new-2', topic: 'plantio/new/2' });

      useSensorStore.getState().setSensors([s1]);
      expect(useSensorStore.getState().getSensorByTopic('plantio/old/1')).toEqual(s1);

      useSensorStore.getState().setSensors([s2]);
      const state = useSensorStore.getState();
      expect(state.sensors.has('api-old-1')).toBe(false);
      expect(state.topicToId.has('plantio/old/1')).toBe(false);
      expect(state.getSensorByTopic('plantio/old/1')).toBeUndefined();
      expect(state.getSensorByTopic('plantio/new/2')).toEqual(s2);
    });

    it('retains freshly MQTT-discovered sensors (<5 min) not yet present in the API list', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-24T06:00:00.000Z'));

      useSensorStore.getState().registerDiscovery({
        id: 'mqtt-fresh-ph',
        name: 'Reservoir pH',
        type: 'sensor',
        data_type: 'number',
        unit: 'pH',
        topic: 'plantio/water/ph',
      });

      // Advance 4 minutes (within the 5-minute retention window)
      vi.advanceTimersByTime(4 * 60_000);

      const apiTemp = makeSensor({ id: 'api-temp-retained', topic: 'plantio/tent/temp' });
      useSensorStore.getState().setSensors([apiTemp]);

      const state = useSensorStore.getState();
      expect(state.sensors.size).toBe(2);
      expect(state.sensors.has('mqtt-fresh-ph')).toBe(true);
      expect(state.topicToId.get('plantio/water/ph')).toBe('mqtt-fresh-ph');
      expect(state.getSensorByTopic('plantio/water/ph')?.name).toBe('Reservoir pH');
      expect(state.getSensorByTopic('plantio/tent/temp')).toEqual(apiTemp);

      // Advance past the 5-minute retention window (total 6 minutes since discovery)
      vi.advanceTimersByTime(2 * 60_000);
      useSensorStore.getState().setSensors([apiTemp]);

      const afterExpiry = useSensorStore.getState();
      expect(afterExpiry.sensors.size).toBe(1);
      expect(afterExpiry.sensors.has('mqtt-fresh-ph')).toBe(false);
      expect(afterExpiry.topicToId.has('plantio/water/ph')).toBe(false);
      expect(afterExpiry.getSensorByTopic('plantio/water/ph')).toBeUndefined();
    });

    it('prefers the API record once an MQTT-discovered sensor is returned by the API', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-24T06:00:00.000Z'));

      useSensorStore.getState().registerDiscovery({
        id: 'mqtt-promoted-ec',
        name: 'Initial EC',
        type: 'sensor',
        topic: 'plantio/water/ec',
      });

      const persisted = makeSensor({
        id: 'mqtt-promoted-ec',
        name: 'Persisted EC',
        unit: 'mS/cm',
        topic: 'plantio/water/ec',
        last_value: 1.85,
      });

      useSensorStore.getState().setSensors([persisted]);

      const resolved = useSensorStore.getState().getSensorByTopic('plantio/water/ec');
      expect(resolved).toEqual(persisted);
    });
  });

  describe('registerDiscovery', () => {
    it('accepts valid sensor and actuator discovery payloads', () => {
      useSensorStore.getState().registerDiscovery({
        id: '  disc-ph  ',
        name: '  Water pH  ',
        type: 'sensor',
        data_type: 'number',
        unit: 'pH',
        icon: 'droplet',
        topic: '  plantio/water/ph  ',
        gauge: {
          min: 0,
          max: 14,
          segments: [
            { from: 0, color: '#ef4444' },
            { from: 5.5, color: '#22c55e' },
            { from: 7.0, color: '#f59e0b' },
          ],
        },
      });

      useSensorStore.getState().registerDiscovery({
        id: 'disc-fan',
        name: 'Exhaust Fan',
        type: 'actuator',
        data_type: 'binary',
        topic: 'plantio/actuators/fan/state',
        command_topic: '  plantio/actuators/fan/set  ',
      });

      const state = useSensorStore.getState();
      const ph = state.getSensorByTopic('plantio/water/ph');
      expect(ph).toBeDefined();
      expect(ph?.id).toBe('disc-ph');
      expect(ph?.name).toBe('Water pH');
      expect(ph?.type).toBe('sensor');
      expect(ph?.data_type).toBe('number');
      expect(ph?.unit).toBe('pH');
      expect(ph?.command_topic).toBeNull();
      expect(ph?.gauge_config).toEqual({
        min: 0,
        max: 14,
        segments: [
          { from: 0, color: '#ef4444' },
          { from: 5.5, color: '#22c55e' },
          { from: 7.0, color: '#f59e0b' },
        ],
      });

      const fan = state.getSensorByTopic('plantio/actuators/fan/state');
      expect(fan).toBeDefined();
      expect(fan?.id).toBe('disc-fan');
      expect(fan?.type).toBe('actuator');
      expect(fan?.data_type).toBe('binary');
      expect(fan?.command_topic).toBe('plantio/actuators/fan/set');
      expect(fan?.gauge_config).toBeNull();
    });

    it('updates topicToId and removes the stale topic when a sensor topic changes', () => {
      useSensorStore.getState().registerDiscovery({
        id: 'disc-relocated',
        name: 'Canopy Temp',
        type: 'sensor',
        topic: 'plantio/tent1/temp',
      });

      expect(useSensorStore.getState().getSensorByTopic('plantio/tent1/temp')?.id).toBe(
        'disc-relocated',
      );

      useSensorStore.getState().registerDiscovery({
        id: 'disc-relocated',
        name: 'Canopy Temp v2',
        type: 'sensor',
        topic: 'plantio/tent2/temp',
      });

      const state = useSensorStore.getState();
      expect(state.topicToId.has('plantio/tent1/temp')).toBe(false);
      expect(state.getSensorByTopic('plantio/tent1/temp')).toBeUndefined();
      expect(state.topicToId.get('plantio/tent2/temp')).toBe('disc-relocated');
      expect(state.getSensorByTopic('plantio/tent2/temp')?.name).toBe('Canopy Temp v2');
    });

    it('rejects malformed discovery payloads missing id, topic, name, or valid type', () => {
      const { registerDiscovery } = useSensorStore.getState();

      const invalidPayloads: unknown[] = [
        null,
        undefined,
        'not-an-object',
        42,
        [],
        { name: 'No ID', type: 'sensor', topic: 'plantio/a' },
        { id: '   ', name: 'Blank ID', type: 'sensor', topic: 'plantio/a' },
        { id: 'bad-1', type: 'sensor', topic: 'plantio/a' },
        { id: 'bad-2', name: '   ', type: 'sensor', topic: 'plantio/a' },
        { id: 'bad-3', name: 'No Topic', type: 'sensor' },
        { id: 'bad-4', name: 'Blank Topic', type: 'sensor', topic: '  ' },
        { id: 'bad-5', name: 'Bad Type', type: 'camera', topic: 'plantio/a' },
        { id: 'bad-6', name: 'Missing Type', topic: 'plantio/a' },
      ];

      for (const payload of invalidPayloads) {
        registerDiscovery(payload);
      }

      const state = useSensorStore.getState();
      expect(state.sensors.size).toBe(0);
      expect(state.topicToId.size).toBe(0);
    });

    it('handles missing, null, or malformed gauge.segments safely', () => {
      const { registerDiscovery } = useSensorStore.getState();

      // Malformed gauge configs must be rejected safely without throwing
      const badGaugePayloads: unknown[] = [
        {
          id: 'bad-gauge-missing-seg',
          name: 'Missing Segments',
          type: 'sensor',
          topic: 'plantio/bad/1',
          gauge: { min: 0, max: 100 },
        },
        {
          id: 'bad-gauge-non-array-seg',
          name: 'Non-Array Segments',
          type: 'sensor',
          topic: 'plantio/bad/2',
          gauge: { min: 0, max: 100, segments: 'not-an-array' },
        },
        {
          id: 'bad-gauge-object-seg',
          name: 'Object Segments',
          type: 'sensor',
          topic: 'plantio/bad/3',
          gauge: { min: 0, max: 100, segments: { from: 0, color: '#fff' } },
        },
        {
          id: 'bad-gauge-item',
          name: 'Invalid Segment Item',
          type: 'sensor',
          topic: 'plantio/bad/4',
          gauge: { min: 0, max: 100, segments: [{ from: NaN, color: '#22c55e' }] },
        },
        {
          id: 'bad-gauge-color',
          name: 'Empty Segment Color',
          type: 'sensor',
          topic: 'plantio/bad/5',
          gauge: { min: 0, max: 100, segments: [{ from: 10, color: '   ' }] },
        },
        {
          id: 'bad-gauge-bounds',
          name: 'Non-Finite Bounds',
          type: 'sensor',
          topic: 'plantio/bad/6',
          gauge: { min: 0, max: Infinity, segments: [] },
        },
        {
          id: 'bad-gauge-array',
          name: 'Array Gauge',
          type: 'sensor',
          topic: 'plantio/bad/7',
          gauge: [],
        },
      ];

      for (const payload of badGaugePayloads) {
        expect(() => registerDiscovery(payload)).not.toThrow();
      }
      expect(useSensorStore.getState().sensors.size).toBe(0);

      // Missing or null gauge is allowed and normalizes to gauge_config: null
      registerDiscovery({
        id: 'ok-null-gauge',
        name: 'No Gauge',
        type: 'sensor',
        topic: 'plantio/ok/null-gauge',
        gauge: null,
      });
      expect(useSensorStore.getState().sensors.get('ok-null-gauge')?.gauge_config).toBeNull();
    });
  });

  describe('updateLiveValue', () => {
    it('parses numeric strings and JSON telemetry envelopes and updates liveValues via topicToId', () => {
      vi.useFakeTimers();
      const wallClockMs = Date.UTC(2026, 11, 24, 6, 5, 0);
      vi.setSystemTime(wallClockMs);

      const ph = makeSensor({ id: 'live-ph', topic: 'plantio/water/ph' });
      const temp = makeSensor({ id: 'live-temp', topic: 'plantio/tent/temp' });
      const fan = makeSensor({
        id: 'live-fan',
        type: 'actuator',
        data_type: 'binary',
        topic: 'plantio/actuators/fan/state',
      });
      useSensorStore.getState().setSensors([ph, temp, fan]);

      // JSON envelope with explicit SQLite UTC event_time
      useSensorStore
        .getState()
        .updateLiveValue(
          'plantio/water/ph',
          '{"value": 6.42, "event_time": "2026-12-24 06:00:00"}',
        );

      // Plain numeric string without event_time
      useSensorStore.getState().updateLiveValue('plantio/tent/temp', '24.7');

      // Binary text payload
      useSensorStore.getState().updateLiveValue('plantio/actuators/fan/state', 'ON');

      const { liveValues } = useSensorStore.getState();
      expect(liveValues.get('live-ph')).toEqual({
        value: 6.42,
        timestamp: Date.UTC(2026, 11, 24, 6, 0, 0),
        receivedAt: wallClockMs,
      });
      expect(liveValues.get('live-temp')).toEqual({
        value: 24.7,
        timestamp: wallClockMs,
        receivedAt: wallClockMs,
      });
      expect(liveValues.get('live-fan')).toEqual({
        value: 'ON',
        timestamp: wallClockMs,
        receivedAt: wallClockMs,
      });
    });

    it('ignores unknown topics and stale topics safely', () => {
      useSensorStore.getState().registerDiscovery({
        id: 'live-moved',
        name: 'Moved Sensor',
        type: 'sensor',
        topic: 'plantio/old/topic',
      });
      useSensorStore.getState().registerDiscovery({
        id: 'live-moved',
        name: 'Moved Sensor',
        type: 'sensor',
        topic: 'plantio/new/topic',
      });

      const beforeMap = useSensorStore.getState().liveValues;

      useSensorStore.getState().updateLiveValue('plantio/does/not/exist', '99.9');
      useSensorStore.getState().updateLiveValue('plantio/old/topic', '12.3');

      expect(useSensorStore.getState().liveValues).toBe(beforeMap);
      expect(useSensorStore.getState().liveValues.size).toBe(0);

      useSensorStore.getState().updateLiveValue('plantio/new/topic', '21.5');
      expect(useSensorStore.getState().liveValues.get('live-moved')?.value).toBe(21.5);
    });
  });

  describe('setConnected', () => {
    it('toggles MQTT connection state', () => {
      expect(useSensorStore.getState().connected).toBe(false);
      useSensorStore.getState().setConnected(true);
      expect(useSensorStore.getState().connected).toBe(true);
      useSensorStore.getState().setConnected(false);
      expect(useSensorStore.getState().connected).toBe(false);
    });
  });
});
