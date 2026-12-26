import { Router, Request, Response, RequestHandler } from 'express';
import crypto from 'crypto';
import { createRateLimiter } from '../middleware/rateLimit';

const router = Router();

export const COOKIE_NAME = 'pio_session';
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_FUTURE_SKEW_MS = 60_000; // 60 seconds
const MAX_REVOKED_TOKENS = 10_000;
const REVOKED_PRUNE_INTERVAL_MS = 15 * 60_000;

const TEST_FALLBACK_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const revokedTokens = new Map<string, number>();

const revokedPruneTimer = setInterval(() => {
  pruneRevokedTokens(Date.now());
}, REVOKED_PRUNE_INTERVAL_MS);
revokedPruneTimer.unref();

function isPlaceholderSecret(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower === 'change-me' ||
    lower === 'changeme' ||
    /^change-me(?:-|$)/i.test(trimmed) ||
    /^redacted_/i.test(trimmed) ||
    /^your[-_]/i.test(trimmed)
  );
}

function getAccessKey(): string {
  const raw = process.env.ACCESS_KEY;
  if (isPlaceholderSecret(raw)) {
    throw new Error('ACCESS_KEY must be set to a non-placeholder value (see .env.example)');
  }
  return raw!.trim();
}

function getSessionSecret(): string {
  const raw = process.env.SESSION_SECRET;
  if (raw === undefined && process.env.NODE_ENV === 'test') {
    return TEST_FALLBACK_SESSION_SECRET;
  }
  if (isPlaceholderSecret(raw)) {
    throw new Error('SESSION_SECRET must be set to a non-placeholder value (see .env.example)');
  }
  return raw!.trim();
}

// Fail fast on startup outside of test mode if secrets are missing or placeholders.
if (process.env.NODE_ENV !== 'test') {
  getAccessKey();
  getSessionSecret();
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function safeCompareStrings(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256Buffer(a), sha256Buffer(b));
}

function pruneRevokedTokens(now: number): void {
  for (const [hash, expiresAt] of revokedTokens) {
    if (expiresAt <= now) {
      revokedTokens.delete(hash);
    }
  }
}

function signPayload(payload: string, secret: string): Buffer {
  return crypto.createHmac('sha256', secret).update(payload, 'utf8').digest();
}

function createToken(secret: string): string {
  const ts = String(Date.now());
  const nonce = crypto.randomBytes(16).toString('hex');
  const payload = `${ts}.${nonce}`;
  const sig = signPayload(payload, secret).toString('hex');
  return `${payload}.${sig}`;
}

interface ParsedToken {
  ts: number;
  payload: string;
  sigHex: string;
}

function parseToken(token: string): ParsedToken | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > 512) {
    return null;
  }

  const parts = token.split('.');
  if (parts.length === 3) {
    const [tsStr, nonce, sigHex] = parts;
    if (!/^\d+$/.test(tsStr)) return null;
    if (!/^[0-9a-f]{16,64}$/i.test(nonce)) return null;
    if (!/^[0-9a-f]{64}$/i.test(sigHex)) return null;
    const ts = Number(tsStr);
    if (!Number.isSafeInteger(ts)) return null;
    return { ts, payload: `${tsStr}.${nonce}`, sigHex };
  }

  if (parts.length === 2) {
    const [tsStr, sigHex] = parts;
    if (!/^\d+$/.test(tsStr)) return null;
    if (!/^[0-9a-f]{64}$/i.test(sigHex)) return null;
    const ts = Number(tsStr);
    if (!Number.isSafeInteger(ts)) return null;
    return { ts, payload: tsStr, sigHex };
  }

  return null;
}

export function verifyToken(token: string): boolean {
  const parsed = parseToken(token);
  if (!parsed) return false;

  const now = Date.now();
  if (parsed.ts > now + MAX_FUTURE_SKEW_MS) return false;
  if (now - parsed.ts >= MAX_AGE_MS) return false;

  let secret: string;
  try {
    secret = getSessionSecret();
  } catch {
    return false;
  }

  const expectedBuf = signPayload(parsed.payload, secret);
  const actualBuf = Buffer.from(parsed.sigHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  if (!crypto.timingSafeEqual(actualBuf, expectedBuf)) return false;

  const hash = sha256Hex(token);
  const revokedUntil = revokedTokens.get(hash);
  if (revokedUntil !== undefined) {
    if (revokedUntil > now) {
      return false;
    }
    revokedTokens.delete(hash);
  }

  return true;
}

function revokeToken(token: string): void {
  const parsed = parseToken(token);
  if (!parsed) return;

  const now = Date.now();
  const expiresAt = parsed.ts + MAX_AGE_MS;
  if (expiresAt <= now) return;

  if (revokedTokens.size >= MAX_REVOKED_TOKENS) {
    pruneRevokedTokens(now);
    if (revokedTokens.size >= MAX_REVOKED_TOKENS) {
      const oldestKey = revokedTokens.keys().next().value;
      if (oldestKey !== undefined) {
        revokedTokens.delete(oldestKey);
      }
    }
  }

  revokedTokens.set(sha256Hex(token), expiresAt);
}

export function clearRevokedTokensForTest(): void {
  revokedTokens.clear();
}

function isSecureCookie(req: Request): boolean {
  const envVal = process.env.COOKIE_SECURE?.trim().toLowerCase();
  if (envVal === 'true') return true;
  if (envVal === 'false') return false;

  if (req.secure) return true;
  const rawProto = req.headers['x-forwarded-proto'];
  const firstProto = (Array.isArray(rawProto) ? rawProto[0] : rawProto || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return firstProto === 'https';
}

function getCookieBaseOptions(req: Request) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: isSecureCookie(req),
    path: '/',
  };
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    return token.length > 0 ? token : null;
  }
  return null;
}

const baseLoginRateLimiter = createRateLimiter({
  windowMs: 5 * 60_000,
  max: 10,
  message: 'Too many login attempts, please try again later.',
});

const loginRateLimiter: RequestHandler = (req, res, next) => {
  if (process.env.DISABLE_RATE_LIMIT === '1') {
    next();
    return;
  }
  baseLoginRateLimiter(req, res, next);
};

router.post('/login', loginRateLimiter, (req: Request, res: Response) => {
  let accessKey: string;
  let sessionSecret: string;
  try {
    accessKey = getAccessKey();
    sessionSecret = getSessionSecret();
  } catch (err) {
    console.error('[Auth] Configuration error:', err instanceof Error ? err.message : String(err));
    res.status(500).json({ error: 'Server authentication is not properly configured' });
    return;
  }

  const key = req.body?.key;
  if (typeof key !== 'string' || key.length === 0 || !safeCompareStrings(key, accessKey)) {
    res.status(401).json({ error: 'Invalid access key' });
    return;
  }

  const token = createToken(sessionSecret);
  res.cookie(COOKIE_NAME, token, {
    ...getCookieBaseOptions(req),
    maxAge: MAX_AGE_MS,
  });

  const authModeHeader = req.headers['x-auth-mode'];
  const headerMode = (Array.isArray(authModeHeader) ? authModeHeader[0] : authModeHeader || '')
    .trim()
    .toLowerCase();
  const bodyMode = typeof req.body?.mode === 'string' ? req.body.mode.trim().toLowerCase() : '';

  if (headerMode === 'token' || bodyMode === 'token') {
    res.json({ ok: true, token });
    return;
  }

  res.json({ ok: true });
});

router.get('/verify', (req: Request, res: Response) => {
  const cookieToken = req.cookies?.[COOKIE_NAME];
  if (typeof cookieToken === 'string' && verifyToken(cookieToken)) {
    res.status(200).json({ ok: true });
    return;
  }

  const bearerToken = extractBearerToken(req);
  if (bearerToken && verifyToken(bearerToken)) {
    res.status(200).json({ ok: true });
    return;
  }

  res.status(401).json({ error: 'Not authenticated' });
});

router.post('/logout', (req: Request, res: Response) => {
  const cookieToken = req.cookies?.[COOKIE_NAME];
  if (typeof cookieToken === 'string' && verifyToken(cookieToken)) {
    revokeToken(cookieToken);
  }

  const bearerToken = extractBearerToken(req);
  if (bearerToken && verifyToken(bearerToken)) {
    revokeToken(bearerToken);
  }

  res.clearCookie(COOKIE_NAME, getCookieBaseOptions(req));
  res.json({ ok: true });
});

export default router;
