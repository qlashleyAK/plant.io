import { parseApiTimestamp } from './time';

export interface ParsedTelemetry {
  value: number | string;
  eventTimeMs?: number;
}

/**
 * Parses binary actuator / boolean sensor states strictly into 'ON', 'OFF', or null.
 */
export function parseBinaryState(val: unknown): 'ON' | 'OFF' | null {
  if (val === null || val === undefined) return null;

  if (typeof val === 'boolean') {
    return val ? 'ON' : 'OFF';
  }

  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return null;
    if (val === 1) return 'ON';
    if (val === 0) return 'OFF';
    return null;
  }

  if (typeof val === 'string') {
    const upper = val.trim().toUpperCase();
    if (!upper) return null;
    if (upper === 'ON' || upper === 'TRUE' || upper === '1') return 'ON';
    if (upper === 'OFF' || upper === 'FALSE' || upper === '0') return 'OFF';
    return null;
  }

  return null;
}

function parseStrictNumericString(raw: string): number | string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : trimmed;
}

function parseEnvelopeTime(candidate: unknown): number | undefined {
  if (typeof candidate === 'number' && Number.isFinite(candidate)) {
    return candidate > 1e12 ? candidate : candidate * 1000;
  }
  if (typeof candidate === 'string') {
    const parsed = parseApiTimestamp(candidate);
    if (parsed) return parsed.getTime();
  }
  return undefined;
}

/**
 * Parses MQTT telemetry payloads supporting both legacy scalar messages and
 * JSON envelopes ({ value, event_time, timestamp }) matching api/src/mqtt.ts.
 */
export function parseTelemetryPayload(raw: string): ParsedTelemetry {
  const trimmed = raw.trim();

  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'value' in parsed) {
        const envelope = parsed as Record<string, unknown>;
        const rawVal = envelope.value;

        let value: number | string | null = null;
        if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
          value = rawVal;
        } else if (typeof rawVal === 'boolean') {
          value = rawVal ? 'ON' : 'OFF';
        } else if (typeof rawVal === 'string') {
          value = parseStrictNumericString(rawVal);
        }

        if (value !== null) {
          const eventTimeMs = parseEnvelopeTime(envelope.event_time ?? envelope.timestamp);
          return eventTimeMs !== undefined ? { value, eventTimeMs } : { value };
        }
      }
    } catch {
      // Fall through to legacy scalar parsing.
    }
  }

  return { value: parseStrictNumericString(raw) };
}

/**
 * Safely parses a JSON-encoded array string, returning [] on null, invalid JSON, or non-arrays.
 */
export function safeParseArray<T = unknown>(raw: string | null | undefined): T[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

/**
 * Formats a byte count cleanly into B / KB / MB / GB / TB without showing '0.0 MB' for small files.
 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }

  const units = ['KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes / 1024;
  let unitIdx = 0;

  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }

  const decimals = value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals)} ${units[unitIdx]}`;
}
