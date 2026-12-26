const SQLITE_TS_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/;
const SQLITE_MINUTE_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/;
const YMD_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})/;

/**
 * Parses API / SQLite timestamps into a Date.
 * Offset-less SQLite timestamps ('YYYY-MM-DD HH:MM:SS' or 'YYYY-MM-DDTHH:MM:SS')
 * are normalized to UTC so western/eastern timezones never double-shift.
 */
export function parseApiTimestamp(ts: string | null | undefined): Date | null {
  if (!ts || typeof ts !== 'string') return null;
  const trimmed = ts.trim();
  if (!trimmed) return null;

  let normalized = trimmed;
  if (SQLITE_TS_RE.test(trimmed)) {
    normalized = `${trimmed.replace(' ', 'T')}Z`;
  } else if (SQLITE_MINUTE_RE.test(trimmed)) {
    normalized = `${trimmed.replace(' ', 'T')}:00Z`;
  }

  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Formats a date-only string ('YYYY-MM-DD') using local calendar components
 * so western timezones never shift the displayed date back by 1 day.
 */
export function formatLocalDateOnly(
  ymd: string | null | undefined,
  options?: Intl.DateTimeFormatOptions,
): string {
  if (!ymd || typeof ymd !== 'string') return '';
  const trimmed = ymd.trim();
  if (!trimmed) return '';

  const match = YMD_PREFIX_RE.exec(trimmed);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const localDate = new Date(year, month - 1, day);
    if (
      localDate.getFullYear() === year &&
      localDate.getMonth() === month - 1 &&
      localDate.getDate() === day
    ) {
      return options ? localDate.toLocaleDateString(undefined, options) : localDate.toLocaleDateString();
    }
    return '';
  }

  const fallback = parseApiTimestamp(trimmed);
  if (!fallback) return '';
  return options ? fallback.toLocaleDateString(undefined, options) : fallback.toLocaleDateString();
}

/**
 * Returns today's date in local calendar time as 'YYYY-MM-DD'.
 */
export function todayLocalYmd(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Formats a timestamp relative to nowMs ("just now", "Xm ago", "Xh ago", "Xd ago").
 * Handles negative/future deltas gracefully as "just now".
 */
export function formatRelativeTime(
  ts: string | null | undefined,
  nowMs: number = Date.now(),
): string {
  const parsed = parseApiTimestamp(ts);
  if (!parsed) return '';

  const diffMs = nowMs - parsed.getTime();
  if (diffMs < 60_000) return 'just now';

  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m ago`;

  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/**
 * Formats an API timestamp in the user's local date/time representation.
 */
export function formatLocalDateTime(
  ts: string | null | undefined,
  options?: Intl.DateTimeFormatOptions,
): string {
  const parsed = parseApiTimestamp(ts);
  if (!parsed) return '';
  return options ? parsed.toLocaleString(undefined, options) : parsed.toLocaleString();
}
