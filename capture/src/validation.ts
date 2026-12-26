export type CameraType = 'usb' | 'ip' | 'rtsp' | 'mjpeg';

export interface CameraRecord {
  id: string;
  name: string;
  type: string;
  url?: string | null;
  device_index?: number | null;
  resolution_w?: number | null;
  resolution_h?: number | null;
  enabled?: number | boolean;
}

export type ValidatedCaptureSource =
  | {
      type: 'usb';
      devicePath: string;
      deviceIndex: number;
      resolutionW: number;
      resolutionH: number;
    }
  | {
      type: 'rtsp';
      url: string;
    }
  | {
      type: 'ip';
      url: string;
    }
  | {
      type: 'mjpeg';
      url: string;
    };

export type CaptureValidationResult =
  | { ok: true; source: ValidatedCaptureSource }
  | { ok: false; error: string };

export const MIN_INTERVAL_SECONDS = 10;
export const MAX_INTERVAL_SECONDS = 86_400 * 30;
export const DEFAULT_INTERVAL_SECONDS = 3600;

const MIN_USB_DEVICE_INDEX = 0;
const MAX_USB_DEVICE_INDEX = 64;
const MIN_RESOLUTION_W = 160;
const MAX_RESOLUTION_W = 7680;
const MIN_RESOLUTION_H = 120;
const MAX_RESOLUTION_H = 4320;

const BLOCKED_HOSTNAMES: ReadonlySet<string> = new Set([
  'localhost',
  'minio',
  'api',
  'nodered',
  'mosquitto',
  'web',
  'cloudflared',
  'capture',
  'pio-minio',
  'pio-api',
  'pio-nodered',
  'pio-mosquitto',
  'pio-web',
  'pio-cloudflared',
  'pio-capture',
  'metadata',
  'metadata.google.internal',
]);

function normalizeHostToken(raw: string): string {
  return raw.trim().replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
}

function parseAllowedHosts(allowedHostsEnv: string | undefined): Set<string> {
  const allowed = new Set<string>();
  if (!allowedHostsEnv) return allowed;
  for (const part of allowedHostsEnv.split(',')) {
    const normalized = normalizeHostToken(part);
    if (normalized.length > 0) {
      allowed.add(normalized);
    }
  }
  return allowed;
}

function canonicalizeHostname(rawHostname: string): string {
  let host = rawHostname;
  try {
    // Re-parse under http: so non-special schemes (rtsp/rtsps) still get
    // WHATWG IPv4/IPv6 canonicalization (e.g., 127.1, 0x7f000001 -> 127.0.0.1).
    host = new URL(`http://${rawHostname}/`).hostname;
  } catch {
    // Fall back to raw hostname if re-parsing fails.
  }
  return normalizeHostToken(host);
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  const octets = parts.map((p) => Number(p));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  return false;
}

function decodeIpv4MappedIpv6(host: string): string | null {
  if (!host.startsWith('::ffff:')) return null;
  const rest = host.slice('::ffff:'.length);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(rest)) {
    return rest;
  }
  const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
  if (!hexMatch) return null;
  const hi = Number.parseInt(hexMatch[1], 16);
  const lo = Number.parseInt(hexMatch[2], 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isBlockedHost(hostname: string, allowedHosts: ReadonlySet<string>): boolean {
  if (!hostname) return true;
  if (allowedHosts.has(hostname)) return false;

  if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.localhost')) {
    return true;
  }

  if (hostname === '::1' || hostname === '::' || /^fe[89ab][0-9a-f]:/.test(hostname)) {
    return true;
  }

  if (isBlockedIpv4(hostname)) {
    return true;
  }

  const mappedIpv4 = decodeIpv4MappedIpv6(hostname);
  if (mappedIpv4 && isBlockedIpv4(mappedIpv4)) {
    return true;
  }

  return false;
}

function validateNetworkUrl(
  rawUrl: string | null | undefined,
  allowedProtocols: readonly string[],
  allowedHosts: ReadonlySet<string>,
): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: 'Camera URL must be a non-empty string' };
  }
  if (/[\u0000-\u001f\u007f]/.test(rawUrl)) {
    return { ok: false, error: 'Camera URL contains invalid control characters' };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'Camera URL must not be empty' };
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, error: 'Camera URL must not start with "-"' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Camera URL is not a valid URL' };
  }

  if (!allowedProtocols.includes(parsed.protocol)) {
    return {
      ok: false,
      error: `Unsupported URL protocol "${parsed.protocol}" (allowed: ${allowedProtocols.join(', ')})`,
    };
  }

  if (!parsed.hostname) {
    return { ok: false, error: 'Camera URL must include a hostname' };
  }

  const canonicalHost = canonicalizeHostname(parsed.hostname);
  if (isBlockedHost(canonicalHost, allowedHosts)) {
    return {
      ok: false,
      error: `Camera host "${canonicalHost}" is blocked by security policy`,
    };
  }

  return { ok: true, url: parsed.href };
}

export function validateCaptureCamera(
  camera: CameraRecord,
  allowedHostsEnv: string | undefined = process.env.ALLOWED_CAMERA_HOSTS,
): CaptureValidationResult {
  if (!camera || typeof camera !== 'object') {
    return { ok: false, error: 'Invalid camera record' };
  }

  if (camera.type === 'usb') {
    const devIdx = camera.device_index;
    if (
      typeof devIdx !== 'number' ||
      !Number.isInteger(devIdx) ||
      devIdx < MIN_USB_DEVICE_INDEX ||
      devIdx > MAX_USB_DEVICE_INDEX
    ) {
      return {
        ok: false,
        error: `USB camera device_index must be an integer between ${MIN_USB_DEVICE_INDEX} and ${MAX_USB_DEVICE_INDEX}`,
      };
    }

    const resW = camera.resolution_w;
    if (
      typeof resW !== 'number' ||
      !Number.isInteger(resW) ||
      resW < MIN_RESOLUTION_W ||
      resW > MAX_RESOLUTION_W
    ) {
      return {
        ok: false,
        error: `USB camera resolution_w must be an integer between ${MIN_RESOLUTION_W} and ${MAX_RESOLUTION_W}`,
      };
    }

    const resH = camera.resolution_h;
    if (
      typeof resH !== 'number' ||
      !Number.isInteger(resH) ||
      resH < MIN_RESOLUTION_H ||
      resH > MAX_RESOLUTION_H
    ) {
      return {
        ok: false,
        error: `USB camera resolution_h must be an integer between ${MIN_RESOLUTION_H} and ${MAX_RESOLUTION_H}`,
      };
    }

    return {
      ok: true,
      source: {
        type: 'usb',
        devicePath: `/dev/video${devIdx}`,
        deviceIndex: devIdx,
        resolutionW: resW,
        resolutionH: resH,
      },
    };
  }

  const allowedHosts = parseAllowedHosts(allowedHostsEnv);

  if (camera.type === 'rtsp') {
    const result = validateNetworkUrl(camera.url, ['rtsp:', 'rtsps:'], allowedHosts);
    if (!result.ok) return result;
    return { ok: true, source: { type: 'rtsp', url: result.url } };
  }

  if (camera.type === 'ip' || camera.type === 'mjpeg') {
    const result = validateNetworkUrl(camera.url, ['http:', 'https:'], allowedHosts);
    if (!result.ok) return result;
    return { ok: true, source: { type: camera.type, url: result.url } };
  }

  return { ok: false, error: `Unsupported camera type: ${String(camera.type)}` };
}

export function isValidJpeg(buf: Buffer): boolean {
  return (
    Buffer.isBuffer(buf) &&
    buf.length >= 4 &&
    buf[0] === 0xff &&
    buf[1] === 0xd8 &&
    buf[2] === 0xff
  );
}

export function sanitizeFilenameSegment(name: string): string {
  const cleaned = String(name ?? '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[._]+/, '')
    .replace(/[._]+$/, '')
    .slice(0, 64)
    .replace(/[._]+$/, '');
  return cleaned.length > 0 ? cleaned : 'camera';
}

export function computeBackoffMs(consecutiveFailures: number, intervalSeconds: number): number {
  const failures = Math.max(
    1,
    Math.floor(Number.isFinite(consecutiveFailures) ? consecutiveFailures : 1),
  );
  const safeInterval = Number.isFinite(intervalSeconds) ? intervalSeconds : 30;
  return Math.min(
    Math.max(safeInterval, 30) * 1000,
    30_000 * Math.pow(2, Math.min(failures - 1, 6)),
  );
}

export function clampIntervalSeconds(raw: unknown): number {
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    num = Number(raw);
  } else {
    return DEFAULT_INTERVAL_SECONDS;
  }

  if (!Number.isFinite(num)) {
    return DEFAULT_INTERVAL_SECONDS;
  }

  const intVal = Math.floor(num);
  if (intVal < MIN_INTERVAL_SECONDS) return MIN_INTERVAL_SECONDS;
  if (intVal > MAX_INTERVAL_SECONDS) return MAX_INTERVAL_SECONDS;
  return intVal;
}

export function formatSqliteUtc(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

export function formatFilenameTimestamp(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
}
