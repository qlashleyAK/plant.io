import { describe, it, expect } from 'vitest';
import {
  parseApiTimestamp,
  formatLocalDateOnly,
  todayLocalYmd,
  formatRelativeTime,
  formatLocalDateTime,
} from './time';

describe('parseApiTimestamp', () => {
  it('parses SQLite space-separated UTC timestamps strictly as UTC', () => {
    const parsed = parseApiTimestamp('2026-12-24 06:00:00');
    expect(parsed).toBeInstanceOf(Date);
    expect(parsed?.getTime()).toBe(Date.UTC(2026, 11, 24, 6, 0, 0));
  });

  it('parses SQLite timestamps with fractional seconds and surrounding whitespace as UTC', () => {
    const parsed = parseApiTimestamp('  2026-12-24 06:00:00.250  ');
    expect(parsed?.getTime()).toBe(Date.UTC(2026, 11, 24, 6, 0, 0, 250));
  });

  it('parses minute-precision SQLite timestamps as UTC', () => {
    expect(parseApiTimestamp('2026-12-24 06:30')?.getTime()).toBe(
      Date.UTC(2026, 11, 24, 6, 30, 0),
    );
    expect(parseApiTimestamp('2026-12-24T06:30')?.getTime()).toBe(
      Date.UTC(2026, 11, 24, 6, 30, 0),
    );
  });

  it('parses offset-less ISO timestamps as UTC', () => {
    const parsed = parseApiTimestamp('2026-12-24T06:00:00');
    expect(parsed).toBeInstanceOf(Date);
    expect(parsed?.getTime()).toBe(Date.UTC(2026, 11, 24, 6, 0, 0));
  });

  it('preserves explicit Z suffix and ±HH:MM timezone offsets', () => {
    expect(parseApiTimestamp('2026-12-24T06:00:00Z')?.getTime()).toBe(
      Date.UTC(2026, 11, 24, 6, 0, 0),
    );
    expect(parseApiTimestamp('2026-12-24T06:00:00+02:00')?.getTime()).toBe(
      Date.UTC(2026, 11, 24, 4, 0, 0),
    );
    expect(parseApiTimestamp('2026-12-24T06:00:00-06:00')?.getTime()).toBe(
      Date.UTC(2026, 11, 24, 12, 0, 0),
    );
  });

  it('returns null for null, undefined, empty, or invalid timestamps', () => {
    expect(parseApiTimestamp(null)).toBeNull();
    expect(parseApiTimestamp(undefined)).toBeNull();
    expect(parseApiTimestamp('')).toBeNull();
    expect(parseApiTimestamp('   ')).toBeNull();
    expect(parseApiTimestamp('not-a-timestamp')).toBeNull();
    expect(parseApiTimestamp('2026-99-99 99:99:99')).toBeNull();
  });
});

describe('formatLocalDateOnly', () => {
  it('formats YYYY-MM-DD using local calendar components without UTC off-by-one shift', () => {
    const expectedLocal = new Date(2026, 11, 24).toLocaleDateString();
    expect(formatLocalDateOnly('2026-12-24')).toBe(expectedLocal);
    expect(formatLocalDateOnly('  2026-12-24  ')).toBe(expectedLocal);
  });

  it('supports Intl.DateTimeFormatOptions without off-by-one-day drift', () => {
    const options: Intl.DateTimeFormatOptions = {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    };
    const expected = new Date(2026, 11, 24).toLocaleDateString(undefined, options);
    expect(formatLocalDateOnly('2026-12-24', options)).toBe(expected);
  });

  it('uses the calendar prefix for ISO date-time strings and validates leap years', () => {
    expect(formatLocalDateOnly('2026-12-24T00:00:00Z')).toBe(
      new Date(2026, 11, 24).toLocaleDateString(),
    );
    expect(formatLocalDateOnly('2024-02-29')).toBe(
      new Date(2024, 1, 29).toLocaleDateString(),
    );
    expect(formatLocalDateOnly('2026-02-29')).toBe('');
  });

  it('handles invalid, rolled-over, and empty inputs gracefully', () => {
    expect(formatLocalDateOnly(null)).toBe('');
    expect(formatLocalDateOnly(undefined)).toBe('');
    expect(formatLocalDateOnly('')).toBe('');
    expect(formatLocalDateOnly('   ')).toBe('');
    expect(formatLocalDateOnly('invalid-date')).toBe('');
    expect(formatLocalDateOnly('2026-02-30')).toBe('');
    expect(formatLocalDateOnly('2026-13-01')).toBe('');
  });
});

describe('todayLocalYmd', () => {
  it('matches YYYY-MM-DD and equals the current local calendar date', () => {
    const before = new Date();
    const result = todayLocalYmd();
    const after = new Date();

    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const formatManual = (d: Date): string =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    expect([formatManual(before), formatManual(after)]).toContain(result);
  });

  it('zero-pads single-digit months and days using local calendar components', () => {
    expect(todayLocalYmd(new Date(2026, 0, 5, 23, 59, 59))).toBe('2026-01-05');
    expect(todayLocalYmd(new Date(2026, 11, 24, 0, 0, 1))).toBe('2026-12-24');
  });
});

describe('formatRelativeTime', () => {
  const baseTs = '2026-12-24 06:00:00';
  const baseMs = Date.UTC(2026, 11, 24, 6, 0, 0);

  it('computes "just now" accurately from SQLite UTC timestamps without timezone shift', () => {
    expect(formatRelativeTime(baseTs, baseMs)).toBe('just now');
    expect(formatRelativeTime(baseTs, baseMs + 30_000)).toBe('just now');
    expect(formatRelativeTime(baseTs, baseMs + 59_999)).toBe('just now');
  });

  it('computes minutes, hours, and days ago accurately', () => {
    expect(formatRelativeTime(baseTs, baseMs + 60_000)).toBe('1m ago');
    expect(formatRelativeTime(baseTs, baseMs + 45 * 60_000)).toBe('45m ago');
    expect(formatRelativeTime(baseTs, baseMs + 59 * 60_000 + 59_000)).toBe('59m ago');

    expect(formatRelativeTime(baseTs, baseMs + 60 * 60_000)).toBe('1h ago');
    expect(formatRelativeTime(baseTs, baseMs + 5 * 3600_000 + 30 * 60_000)).toBe('5h ago');
    expect(formatRelativeTime(baseTs, baseMs + 23 * 3600_000)).toBe('23h ago');

    expect(formatRelativeTime(baseTs, baseMs + 24 * 3600_000)).toBe('1d ago');
    expect(formatRelativeTime(baseTs, baseMs + 7 * 24 * 3600_000)).toBe('7d ago');
  });

  it('handles slightly-future clock skew gracefully as "just now"', () => {
    expect(formatRelativeTime(baseTs, baseMs - 5_000)).toBe('just now');
    expect(formatRelativeTime(baseTs, baseMs - 120_000)).toBe('just now');
  });

  it('respects explicit timezone offsets and returns empty string for invalid inputs', () => {
    expect(formatRelativeTime('2026-12-24T00:00:00-06:00', baseMs + 10 * 60_000)).toBe('10m ago');
    expect(formatRelativeTime(null, baseMs)).toBe('');
    expect(formatRelativeTime(undefined, baseMs)).toBe('');
    expect(formatRelativeTime('', baseMs)).toBe('');
    expect(formatRelativeTime('invalid', baseMs)).toBe('');
  });
});

describe('formatLocalDateTime', () => {
  it('formats valid API timestamps in local date/time representation and returns empty string on invalid input', () => {
    const expected = new Date(Date.UTC(2026, 11, 24, 6, 0, 0)).toLocaleString();
    expect(formatLocalDateTime('2026-12-24 06:00:00')).toBe(expected);

    const options: Intl.DateTimeFormatOptions = {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    };
    expect(formatLocalDateTime('2026-12-24 06:00:00', options)).toBe(
      new Date(Date.UTC(2026, 11, 24, 6, 0, 0)).toLocaleString(undefined, options),
    );

    expect(formatLocalDateTime(null)).toBe('');
    expect(formatLocalDateTime('invalid')).toBe('');
  });
});
