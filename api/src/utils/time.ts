const ISO_OR_SQLITE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i;

/**
 * Formats a Date into SQLite's canonical UTC timestamp format: 'YYYY-MM-DD HH:MM:SS'.
 */
export function formatSqliteUtc(date: Date): string {
  const ms = date.getTime();
  if (!Number.isFinite(ms)) {
    throw new RangeError('Invalid Date passed to formatSqliteUtc');
  }
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Returns the current UTC timestamp formatted as 'YYYY-MM-DD HH:MM:SS'.
 */
export function nowSqlite(): string {
  return formatSqliteUtc(new Date());
}

/**
 * Parses a SQLite UTC timestamp, date-only string, or ISO-8601 timestamp into epoch ms.
 * Strings without an explicit timezone offset are normalized as UTC (space -> 'T', append 'Z').
 * Returns NaN for null, undefined, empty, malformed, or out-of-range calendar inputs.
 */
export function parseUtcTimestamp(ts: string | null | undefined): number {
  if (typeof ts !== 'string') return NaN;
  const trimmed = ts.trim();
  if (!trimmed) return NaN;

  const match = ISO_OR_SQLITE_RE.exec(trimmed);
  if (!match) return NaN;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 0;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  const fracRaw = match[7];
  const tzRaw = match[8];

  if (month < 1 || month > 12 || day < 1 || day > 31) return NaN;
  if (hour > 23 || minute > 59 || second > 59) return NaN;

  // Verify calendar date doesn't roll over (e.g. Feb 30 -> Mar 2).
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return NaN;
  }

  let tz = 'Z';
  if (tzRaw) {
    const upperTz = tzRaw.toUpperCase();
    if (upperTz === 'Z') {
      tz = 'Z';
    } else {
      const sign = upperTz[0];
      const digits = upperTz.slice(1).replace(':', '');
      const tzHour = Number(digits.slice(0, 2));
      const tzMin = Number(digits.slice(2, 4));
      if (tzHour > 23 || tzMin > 59) return NaN;
      tz = `${sign}${digits.slice(0, 2)}:${digits.slice(2, 4)}`;
    }
  }

  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const ss = String(second).padStart(2, '0');
  const frac = fracRaw ? `.${fracRaw.slice(0, 3).padEnd(3, '0')}` : '';
  const iso = `${match[1]}-${match[2]}-${match[3]}T${hh}:${mm}:${ss}${frac}${tz}`;
  return Date.parse(iso);
}

/**
 * Normalizes a date-only ('YYYY-MM-DD'), SQLite UTC, or ISO-8601 timestamp (including timezone
 * offsets) into canonical SQLite UTC format 'YYYY-MM-DD HH:MM:SS'. Returns null if invalid.
 */
export function normalizeSqliteTimestamp(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  const ms = parseUtcTimestamp(raw);
  if (!Number.isFinite(ms)) {
    return null;
  }
  return formatSqliteUtc(new Date(ms));
}
