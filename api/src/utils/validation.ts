import net from 'net';

const DEFAULT_INTERNAL_DOCKER_HOSTS = new Set([
  'minio',
  'api',
  'nodered',
  'mosquitto',
  'web',
  'cloudflared',
  'capture',
]);

const PUSH_BLOCKED_DOCKER_HOSTS = new Set([
  ...DEFAULT_INTERNAL_DOCKER_HOSTS,
  'camera-plants',
  'camera-roots',
  'ollama',
]);

const DEFAULT_ALLOWED_CAMERA_HOSTS = new Set([
  'camera-plants',
  'camera-roots',
]);

const CHECK_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const CSV_FORMULA_RE = /^[\s]*[=+\-@\t\r]/;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

/**
 * Parses and clamps a pagination/query limit to [1, maxVal].
 * Rejects NaN, non-numeric strings, booleans, objects, and values <= 0 by falling back to defaultVal.
 */
export function parseLimit(raw: unknown, defaultVal: number, maxVal: number): number {
  const safeMax = Math.max(1, Math.floor(maxVal));
  const safeDefault = Math.min(Math.max(1, Math.floor(defaultVal)), safeMax);

  if (raw === undefined || raw === null) {
    return safeDefault;
  }

  let parsed: number;
  if (typeof raw === 'number') {
    parsed = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return safeDefault;
    parsed = Number(trimmed);
  } else {
    return safeDefault;
  }

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return safeDefault;
  }

  const intVal = Math.floor(parsed);
  if (intVal < 1) {
    return safeDefault;
  }
  return Math.min(intVal, safeMax);
}

/**
 * Strictly parses a binary actuator state into 'ON' | 'OFF', returning null for invalid inputs.
 * Ensures strings like "false", "OFF", or "0" NEVER become 'ON'.
 */
export function parseBinaryState(raw: unknown): 'ON' | 'OFF' | null {
  if (typeof raw === 'boolean') {
    return raw ? 'ON' : 'OFF';
  }
  if (typeof raw === 'number') {
    if (raw === 1) return 'ON';
    if (raw === 0) return 'OFF';
    return null;
  }
  if (typeof raw === 'string') {
    const normalized = raw.trim().toUpperCase();
    if (normalized === 'ON' || normalized === 'TRUE' || normalized === '1') {
      return 'ON';
    }
    if (normalized === 'OFF' || normalized === 'FALSE' || normalized === '0') {
      return 'OFF';
    }
    return null;
  }
  return null;
}

/**
 * Safely converts a boolean, numeric, string, or undefined value to SQLite's 0 | 1 integer boolean.
 */
export function toSqliteBool(raw: unknown, defaultVal: 0 | 1 = 1): 0 | 1 {
  if (raw === undefined || raw === null) {
    return defaultVal;
  }
  if (typeof raw === 'boolean') {
    return raw ? 1 : 0;
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw === 0) return 0;
    return 1;
  }
  if (typeof raw === 'string') {
    const state = parseBinaryState(raw);
    if (state === 'ON') return 1;
    if (state === 'OFF') return 0;
  }
  return defaultVal;
}

function normalizeHostname(rawHost: string): string {
  let host = rawHost.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  while (host.endsWith('.')) {
    host = host.slice(0, -1);
  }
  return host;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return [parts[0], parts[1], parts[2], parts[3]];
    }
  }
  return null;
}

function extractMappedIpv4FromIpv6(ip: string): [number, number, number, number] | null {
  const lower = ip.toLowerCase();
  // Dotted-quad form: ::ffff:127.0.0.1
  const dottedMatch = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(lower);
  if (dottedMatch) {
    return parseIpv4Octets(dottedMatch[1]);
  }
  // Hex form produced by WHATWG URL parser: ::ffff:7f00:1 or ::ffff:7f00:0001
  const hexMatch = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16);
    const lo = parseInt(hexMatch[2], 16);
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
  }
  return null;
}

function isIpv4LoopbackOrLinkLocal(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  return false;
}

function isIpv4PrivateOrReserved(octets: [number, number, number, number]): boolean {
  if (isIpv4LoopbackOrLinkLocal(octets)) return true;
  const [a, b] = octets;
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true; // RFC1918 /16 private range
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

function expandFirstIpv6Hextet(ip: string): number | null {
  const normalized = ip.toLowerCase().split('%')[0];
  if (normalized === '::' || normalized === '::1') {
    return 0;
  }
  const firstPart = normalized.split(':')[0];
  if (!firstPart) return 0;
  const val = parseInt(firstPart, 16);
  return Number.isNaN(val) ? null : val;
}

function isIpv6LoopbackOrLinkLocal(ip: string): boolean {
  const clean = ip.toLowerCase().split('%')[0];
  if (clean === '::1' || clean === '::' || /^0(:0)*(:0*1)?$/.test(clean)) {
    return true;
  }
  const mapped = extractMappedIpv4FromIpv6(clean);
  if (mapped) {
    return isIpv4LoopbackOrLinkLocal(mapped);
  }
  const first = expandFirstIpv6Hextet(clean);
  if (first !== null && (first & 0xffc0) === 0xfe80) {
    return true; // fe80::/10 link-local
  }
  return false;
}

function isIpv6PrivateOrReserved(ip: string): boolean {
  if (isIpv6LoopbackOrLinkLocal(ip)) return true;
  const clean = ip.toLowerCase().split('%')[0];
  const mapped = extractMappedIpv4FromIpv6(clean);
  if (mapped) {
    return isIpv4PrivateOrReserved(mapped);
  }
  const first = expandFirstIpv6Hextet(clean);
  if (first !== null) {
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  }
  return false;
}

function getAllowedCameraHosts(): Set<string> {
  const allowed = new Set<string>(DEFAULT_ALLOWED_CAMERA_HOSTS);
  const envVal = process.env.ALLOWED_CAMERA_HOSTS;
  if (envVal) {
    for (const entry of envVal.split(',')) {
      const host = normalizeHostname(entry);
      if (host) allowed.add(host);
    }
  }
  return allowed;
}

/**
 * Validates a camera URL against protocol requirements, CLI-argument injection, and SSRF targets.
 */
export function validateCameraUrl(
  type: string,
  url: unknown,
): { ok: true; normalizedUrl: string | null } | { ok: false; error: string } {
  const normalizedType = typeof type === 'string' ? type.trim().toLowerCase() : '';

  if (normalizedType === 'usb') {
    return { ok: true, normalizedUrl: null };
  }

  if (normalizedType !== 'ip' && normalizedType !== 'mjpeg' && normalizedType !== 'rtsp') {
    return { ok: false, error: `Unsupported camera type: ${type}` };
  }

  if (typeof url !== 'string' || url.trim().length === 0) {
    return { ok: false, error: `Camera URL is required for type "${normalizedType}"` };
  }

  const trimmed = url.trim();
  if (trimmed.length > 2048) {
    return { ok: false, error: 'Camera URL exceeds maximum length' };
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, error: 'Camera URL must not start with "-"' };
  }
  if (CONTROL_CHARS_RE.test(trimmed)) {
    return { ok: false, error: 'Camera URL must not contain control characters' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid camera URL format' };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (normalizedType === 'rtsp') {
    if (protocol !== 'rtsp:' && protocol !== 'rtsps:') {
      return { ok: false, error: 'RTSP camera URL must use rtsp:// or rtsps://' };
    }
  } else {
    if (protocol !== 'http:' && protocol !== 'https:') {
      return { ok: false, error: `${normalizedType.toUpperCase()} camera URL must use http:// or https://` };
    }
  }

  const host = normalizeHostname(parsed.hostname);
  if (!host) {
    return { ok: false, error: 'Camera URL must include a valid hostname' };
  }

  const allowedHosts = getAllowedCameraHosts();
  if (!allowedHosts.has(host)) {
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === 'metadata.google.internal' ||
      DEFAULT_INTERNAL_DOCKER_HOSTS.has(host)
    ) {
      return { ok: false, error: `Camera host "${host}" is not allowed` };
    }

    const ipv4 = parseIpv4Octets(host);
    if (ipv4 && isIpv4LoopbackOrLinkLocal(ipv4)) {
      return { ok: false, error: `Camera host "${host}" points to a blocked loopback or link-local address` };
    }

    if (net.isIPv6(host) && isIpv6LoopbackOrLinkLocal(host)) {
      return { ok: false, error: `Camera host "${host}" points to a blocked loopback or link-local address` };
    }
  }

  const normalizedUrl = parsed.toString();
  if (normalizedUrl.startsWith('-')) {
    return { ok: false, error: 'Camera URL must not start with "-"' };
  }

  return { ok: true, normalizedUrl };
}

/**
 * Validates a Web Push subscription endpoint against SSRF (requires public HTTPS host).
 */
export function validatePushEndpoint(
  endpoint: unknown,
): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof endpoint !== 'string' || endpoint.trim().length === 0) {
    return { ok: false, error: 'Push endpoint is required' };
  }

  const trimmed = endpoint.trim();
  if (trimmed.length > 2048 || CONTROL_CHARS_RE.test(trimmed)) {
    return { ok: false, error: 'Invalid push endpoint' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid push endpoint URL' };
  }

  if (parsed.protocol.toLowerCase() !== 'https:') {
    return { ok: false, error: 'Push endpoint must use https://' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Push endpoint must not include credentials' };
  }

  const host = normalizeHostname(parsed.hostname);
  if (!host) {
    return { ok: false, error: 'Push endpoint must include a valid hostname' };
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    PUSH_BLOCKED_DOCKER_HOSTS.has(host)
  ) {
    return { ok: false, error: `Push endpoint host "${host}" is not allowed` };
  }

  const ipv4 = parseIpv4Octets(host);
  if (ipv4) {
    if (isIpv4PrivateOrReserved(ipv4)) {
      return { ok: false, error: 'Push endpoint must not target private or loopback IP addresses' };
    }
    return { ok: true, url: parsed.toString() };
  }

  if (net.isIPv6(host)) {
    if (isIpv6PrivateOrReserved(host)) {
      return { ok: false, error: 'Push endpoint must not target private or loopback IPv6 addresses' };
    }
    return { ok: true, url: parsed.toString() };
  }

  // Reject single-label hostnames (Docker service aliases, internal short names).
  if (!host.includes('.')) {
    return { ok: false, error: `Push endpoint host "${host}" must be a fully qualified public domain` };
  }

  return { ok: true, url: parsed.toString() };
}

/**
 * Validates telemetry review window hours: 1..10 finite integers in [1, 8760], defaulting to [1, 6, 24].
 */
export function validateTelemetryHours(raw: unknown): number[] {
  const defaultHours = [1, 6, 24];
  if (!Array.isArray(raw)) {
    return defaultHours;
  }

  const result: number[] = [];
  const seen = new Set<number>();
  for (const item of raw) {
    if (
      typeof item === 'number' &&
      Number.isInteger(item) &&
      item >= 1 &&
      item <= 8760 &&
      !seen.has(item)
    ) {
      seen.add(item);
      result.push(item);
      if (result.length >= 10) break;
    }
  }

  return result.length > 0 ? result : defaultHours;
}

/**
 * Validates an array of 1..48 daily check times matching HH:MM (24-hour clock).
 */
export function validateCheckTimes(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 48) {
    return null;
  }

  const valid: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !CHECK_TIME_RE.test(item)) {
      return null;
    }
    valid.push(item);
  }
  return valid;
}

/**
 * Formats a CSV cell safely: coerces null/undefined to '', neutralizes spreadsheet formula injection,
 * and quotes cells containing commas, quotes, or line breaks.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  let str = String(value);
  if (CSV_FORMULA_RE.test(str)) {
    str = `'${str}`;
  }

  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Sanitizes a filename by removing path separators, traversal segments, control chars, and limiting length.
 */
export function isSafeFilename(name: string): string {
  if (typeof name !== 'string') return 'file';

  // Take only the last segment if path separators are present, then strip unsafe characters.
  const segments = name.split(/[/\\]+/).filter((s) => s.length > 0 && s !== '.' && s !== '..');
  const base = segments.length > 0 ? segments[segments.length - 1] : '';

  let sanitized = base
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\.\.+/g, '.')
    .replace(/[<>:"|?*;/\\]/g, '_')
    .trim()
    .replace(/^\.+/, '');

  if (!sanitized) {
    return 'file';
  }

  const MAX_LEN = 200;
  if (sanitized.length > MAX_LEN) {
    const dotIdx = sanitized.lastIndexOf('.');
    if (dotIdx > 0 && sanitized.length - dotIdx <= 16) {
      const ext = sanitized.slice(dotIdx);
      sanitized = `${sanitized.slice(0, MAX_LEN - ext.length)}${ext}`;
    } else {
      sanitized = sanitized.slice(0, MAX_LEN);
    }
  }

  return sanitized || 'file';
}

/**
 * Safely parses JSON with a fallback value when raw is nullish, empty, or malformed.
 */
export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
