import { describe, it, expect } from 'vitest';
import {
  parseBinaryState,
  parseTelemetryPayload,
  safeParseArray,
  formatBytes,
} from './format';

describe('parseBinaryState', () => {
  it('parses booleans and binary numbers strictly', () => {
    expect(parseBinaryState(true)).toBe('ON');
    expect(parseBinaryState(false)).toBe('OFF');
    expect(parseBinaryState(1)).toBe('ON');
    expect(parseBinaryState(0)).toBe('OFF');
  });

  it('parses case-insensitive and padded binary strings', () => {
    expect(parseBinaryState('ON')).toBe('ON');
    expect(parseBinaryState('on')).toBe('ON');
    expect(parseBinaryState(' TRUE ')).toBe('ON');
    expect(parseBinaryState('true')).toBe('ON');
    expect(parseBinaryState('1')).toBe('ON');
    expect(parseBinaryState(' 1 ')).toBe('ON');

    expect(parseBinaryState('OFF')).toBe('OFF');
    expect(parseBinaryState('off')).toBe('OFF');
    expect(parseBinaryState('false')).toBe('OFF');
    expect(parseBinaryState(' FALSE ')).toBe('OFF');
    expect(parseBinaryState('0')).toBe('OFF');
    expect(parseBinaryState(' 0 ')).toBe('OFF');
  });

  it('returns null for nullish, empty, ambiguous, or out-of-range inputs', () => {
    expect(parseBinaryState(null)).toBeNull();
    expect(parseBinaryState(undefined)).toBeNull();
    expect(parseBinaryState('')).toBeNull();
    expect(parseBinaryState('   ')).toBeNull();
    expect(parseBinaryState('maybe')).toBeNull();
    expect(parseBinaryState('yes')).toBeNull();
    expect(parseBinaryState(2)).toBeNull();
    expect(parseBinaryState(-1)).toBeNull();
    expect(parseBinaryState(0.5)).toBeNull();
    expect(parseBinaryState(NaN)).toBeNull();
    expect(parseBinaryState(Infinity)).toBeNull();
    expect(parseBinaryState({})).toBeNull();
    expect(parseBinaryState([])).toBeNull();
  });
});

describe('parseTelemetryPayload', () => {
  it('parses plain numeric scalar strings', () => {
    expect(parseTelemetryPayload('23.5')).toEqual({ value: 23.5 });
    expect(parseTelemetryPayload('-4.2')).toEqual({ value: -4.2 });
    expect(parseTelemetryPayload('0')).toEqual({ value: 0 });
    expect(parseTelemetryPayload('  42  ')).toEqual({ value: 42 });
  });

  it('rejects partial and non-finite numeric strings instead of partially parsing them', () => {
    expect(parseTelemetryPayload('24C')).toEqual({ value: '24C' });
    expect(parseTelemetryPayload('1_ERROR')).toEqual({ value: '1_ERROR' });
    expect(parseTelemetryPayload('Infinity')).toEqual({ value: 'Infinity' });
    expect(parseTelemetryPayload('-Infinity')).toEqual({ value: '-Infinity' });
    expect(parseTelemetryPayload('NaN')).toEqual({ value: 'NaN' });
  });

  it('preserves plain text and empty scalar payloads', () => {
    expect(parseTelemetryPayload('ON')).toEqual({ value: 'ON' });
    expect(parseTelemetryPayload('  OFF  ')).toEqual({ value: 'OFF' });
    expect(parseTelemetryPayload('')).toEqual({ value: '' });
    expect(parseTelemetryPayload('   ')).toEqual({ value: '' });
  });

  it('unpacks JSON telemetry envelopes with numeric values and SQLite UTC event_time', () => {
    const result = parseTelemetryPayload(
      '{"value": 6.42, "event_time": "2026-12-24 06:00:00"}',
    );
    expect(result).toEqual({
      value: 6.42,
      eventTimeMs: Date.UTC(2026, 11, 24, 6, 0, 0),
    });
  });

  it('unpacks JSON telemetry envelopes with string, boolean, and epoch timestamp fields', () => {
    expect(
      parseTelemetryPayload('{"value": "23.8", "event_time": "2026-12-24T06:00:00Z"}'),
    ).toEqual({
      value: 23.8,
      eventTimeMs: Date.UTC(2026, 11, 24, 6, 0, 0),
    });

    expect(parseTelemetryPayload('{"value": "ON"}')).toEqual({ value: 'ON' });
    expect(parseTelemetryPayload('{"value": "24C"}')).toEqual({ value: '24C' });
    expect(parseTelemetryPayload('{"value": true}')).toEqual({ value: 'ON' });
    expect(parseTelemetryPayload('{"value": false}')).toEqual({ value: 'OFF' });

    // Epoch seconds (< 1e12) converted to milliseconds; epoch ms (> 1e12) kept as-is
    expect(parseTelemetryPayload('{"value": 55, "timestamp": 1798092000}')).toEqual({
      value: 55,
      eventTimeMs: 1798092000 * 1000,
    });
    expect(parseTelemetryPayload('{"value": 55, "timestamp": 1798092000000}')).toEqual({
      value: 55,
      eventTimeMs: 1798092000000,
    });
  });

  it('falls back to raw text on malformed JSON or envelopes missing a valid value', () => {
    expect(parseTelemetryPayload('{malformed json')).toEqual({ value: '{malformed json' });
    expect(parseTelemetryPayload('{"temp": 22}')).toEqual({ value: '{"temp": 22}' });
    expect(parseTelemetryPayload('{"value": null}')).toEqual({ value: '{"value": null}' });
    expect(parseTelemetryPayload('[1, 2, 3]')).toEqual({ value: '[1, 2, 3]' });
  });
});

describe('safeParseArray', () => {
  it('returns parsed array for valid JSON array strings', () => {
    expect(safeParseArray<number>('[1, 2, 3]')).toEqual([1, 2, 3]);
    expect(
      safeParseArray<{ from: number; color: string }>('[{"from": 0, "color": "#22c55e"}]'),
    ).toEqual([{ from: 0, color: '#22c55e' }]);
    expect(safeParseArray('[]')).toEqual([]);
  });

  it('returns [] for null, undefined, malformed JSON, or non-array JSON values', () => {
    expect(safeParseArray(null)).toEqual([]);
    expect(safeParseArray(undefined)).toEqual([]);
    expect(safeParseArray('')).toEqual([]);
    expect(safeParseArray('[1, 2')).toEqual([]);
    expect(safeParseArray('{}')).toEqual([]);
    expect(safeParseArray('"[]"')).toEqual([]);
    expect(safeParseArray('42')).toEqual([]);
    expect(safeParseArray('true')).toEqual([]);
    expect(safeParseArray('null')).toEqual([]);
  });
});

describe('formatBytes', () => {
  it('formats zero, negative, and non-finite inputs as "0 B"', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-512)).toBe('0 B');
    expect(formatBytes(null)).toBe('0 B');
    expect(formatBytes(undefined)).toBe('0 B');
    expect(formatBytes(NaN)).toBe('0 B');
    expect(formatBytes(Infinity)).toBe('0 B');
  });

  it('formats sub-kilobyte sizes cleanly in bytes without showing "0.0 MB"', () => {
    expect(formatBytes(1)).toBe('1 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(42.6)).toBe('43 B');
  });

  it('formats KB, MB, GB, and TB sizes accurately', () => {
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(500 * 1024)).toBe('500 KB');

    expect(formatBytes(1024 ** 2)).toBe('1.0 MB');
    expect(formatBytes(2.5 * 1024 ** 2)).toBe('2.5 MB');
    expect(formatBytes(250 * 1024 ** 2)).toBe('250 MB');

    expect(formatBytes(1024 ** 3)).toBe('1.0 GB');
    expect(formatBytes(3.25 * 1024 ** 3)).toBe('3.3 GB');

    expect(formatBytes(1024 ** 4)).toBe('1.0 TB');
  });
});
