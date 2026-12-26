export interface TelemetryPayloadResult {
  value: number | string;
  eventTimeMs?: number;
}

/**
 * Parses SQLite UTC timestamps ('YYYY-MM-DD HH:MM:SS' or offset-less ISO strings)
 * safely across Hermes / iOS / Android by normalizing to explicit UTC ('...Z').
 */
export function parseSqliteUtc(ts: string | null | undefined): Date | null {
  if (typeof ts !== 'string') return null;
  const trimmed = ts.trim();
  if (!trimmed) return null;

  let normalized = trimmed;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    normalized = `${trimmed}T00:00:00Z`;
  } else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(trimmed)) {
    normalized = `${trimmed.replace(' ', 'T')}Z`;
  } else if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(trimmed)) {
    normalized = trimmed.replace(' ', 'T');
  }

  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Formats a calendar date string ('YYYY-MM-DD' or ISO date prefix) as a local date
 * without UTC-to-local midnight shifting.
 */
export function formatLocalDateOnly(ymd: string | null | undefined): string {
  if (typeof ymd !== 'string') return '';
  const trimmed = ymd.trim();
  if (!trimmed) return '';

  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(trimmed);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const localDate = new Date(year, month - 1, day);
    if (
      !Number.isNaN(localDate.getTime()) &&
      localDate.getFullYear() === year &&
      localDate.getMonth() === month - 1 &&
      localDate.getDate() === day
    ) {
      return localDate.toLocaleDateString();
    }
  }

  const fallback = parseSqliteUtc(trimmed);
  return fallback ? fallback.toLocaleDateString() : '';
}

/**
 * Normalizes binary actuator/sensor states case-insensitively to match API & Web.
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
    const normalized = val.trim().toUpperCase();
    if (normalized === 'ON' || normalized === 'TRUE' || normalized === '1') {
      return 'ON';
    }
    if (normalized === 'OFF' || normalized === 'FALSE' || normalized === '0') {
      return 'OFF';
    }
  }

  return null;
}

function parseStrictFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function extractEventTimeMs(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // Support seconds or milliseconds epoch timestamps
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === 'string') {
    const parsed = parseSqliteUtc(raw);
    if (parsed) return parsed.getTime();
  }
  return undefined;
}

/**
 * Parses an MQTT telemetry payload supporting both JSON envelopes
 * ({ value, event_time, timestamp }) and legacy scalar payloads with strict finite numbers.
 */
export function parseTelemetryPayload(raw: string): TelemetryPayloadResult {
  const trimmed = raw.trim();

  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'value' in parsed) {
        const record = parsed as Record<string, unknown>;
        const rawVal = record.value;
        const eventTimeMs = extractEventTimeMs(record.event_time ?? record.timestamp);

        if (typeof rawVal === 'boolean') {
          return {
            value: rawVal ? 'ON' : 'OFF',
            ...(eventTimeMs !== undefined ? { eventTimeMs } : {}),
          };
        }
        if (typeof rawVal === 'number') {
          return {
            value: Number.isFinite(rawVal) ? rawVal : String(rawVal),
            ...(eventTimeMs !== undefined ? { eventTimeMs } : {}),
          };
        }
        if (typeof rawVal === 'string') {
          const num = parseStrictFiniteNumber(rawVal);
          return {
            value: num !== null ? num : rawVal.trim(),
            ...(eventTimeMs !== undefined ? { eventTimeMs } : {}),
          };
        }
      }
    } catch {
      // Fall through to scalar parsing for non-JSON payloads
    }
  }

  const num = parseStrictFiniteNumber(trimmed);
  return {
    value: num !== null ? num : trimmed,
  };
}
