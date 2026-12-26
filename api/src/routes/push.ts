import { Router, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { getDb } from '../database';
import { VAPID_PUBLIC_KEY, isWebPushConfigured } from '../push';
import { validatePushEndpoint } from '../utils/validation';

const router = Router();

const EXPO_TOKEN_RE = /^(ExponentPushToken|ExpoPushToken)\[[^\]]+\]$/;
const MAX_PUSH_TOKENS = 200;
const MAX_EXPO_TOKEN_LEN = 512;

router.get('/vapid-public-key', (_req: Request, res: Response) => {
  if (!isWebPushConfigured()) {
    res.status(503).json({ error: 'Web Push not configured', configured: false });
    return;
  }
  res.json({ publicKey: VAPID_PUBLIC_KEY, configured: true });
});

router.post('/register', (req: Request, res: Response) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json({ error: 'Request body must be a JSON object' });
    return;
  }

  const { subscription, token, platform } = body as {
    subscription?: unknown;
    token?: unknown;
    platform?: unknown;
  };

  let tokenValue: string;
  let platformValue: 'web' | 'ios' | 'android';
  let subJson: string | null = null;

  if (subscription !== undefined) {
    if (platform !== undefined && platform !== 'web') {
      res.status(400).json({ error: 'Web Push subscription requires platform "web"' });
      return;
    }

    if (!subscription || typeof subscription !== 'object' || Array.isArray(subscription)) {
      res.status(400).json({ error: 'Invalid push subscription' });
      return;
    }

    const sub = subscription as {
      endpoint?: unknown;
      expirationTime?: unknown;
      keys?: unknown;
    };

    const endpointCheck = validatePushEndpoint(sub.endpoint);
    if (!endpointCheck.ok) {
      res.status(400).json({ error: endpointCheck.error });
      return;
    }

    if (!sub.keys || typeof sub.keys !== 'object' || Array.isArray(sub.keys)) {
      res.status(400).json({ error: 'Push subscription must include keys.p256dh and keys.auth' });
      return;
    }

    const keys = sub.keys as { p256dh?: unknown; auth?: unknown };
    if (
      typeof keys.p256dh !== 'string' ||
      keys.p256dh.trim().length === 0 ||
      typeof keys.auth !== 'string' ||
      keys.auth.trim().length === 0
    ) {
      res.status(400).json({ error: 'Push subscription keys.p256dh and keys.auth must be non-empty strings' });
      return;
    }

    const normalizedSub: Record<string, unknown> = {
      endpoint: endpointCheck.url,
      keys: {
        p256dh: keys.p256dh.trim(),
        auth: keys.auth.trim(),
      },
    };
    if (sub.expirationTime === null || (typeof sub.expirationTime === 'number' && Number.isFinite(sub.expirationTime))) {
      normalizedSub.expirationTime = sub.expirationTime;
    }

    tokenValue = endpointCheck.url;
    platformValue = 'web';
    subJson = JSON.stringify(normalizedSub);
  } else if (token !== undefined) {
    if (platform !== 'ios' && platform !== 'android') {
      res.status(400).json({ error: 'Expo push token requires platform "ios" or "android"' });
      return;
    }
    if (typeof token !== 'string') {
      res.status(400).json({ error: 'Invalid Expo push token' });
      return;
    }
    const trimmedToken = token.trim();
    if (trimmedToken.length > MAX_EXPO_TOKEN_LEN || !EXPO_TOKEN_RE.test(trimmedToken)) {
      res.status(400).json({ error: 'Invalid Expo push token format' });
      return;
    }

    tokenValue = trimmedToken;
    platformValue = platform;
    subJson = null;
  } else {
    res.status(400).json({ error: 'Either subscription (Web Push) or token + platform (Expo Push) is required' });
    return;
  }

  const db = getDb();
  const upsert = db.transaction((): boolean => {
    const existing = db.prepare('SELECT id FROM push_tokens WHERE token = ?').get(tokenValue);
    if (!existing) {
      const countRow = db.prepare('SELECT COUNT(*) as count FROM push_tokens').get() as {
        count: number;
      };
      if (countRow.count >= MAX_PUSH_TOKENS) {
        return false;
      }
    }

    db.prepare(`
      INSERT INTO push_tokens (id, token, platform, subscription)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(token) DO UPDATE SET
        platform = excluded.platform,
        subscription = excluded.subscription
    `).run(randomUUID(), tokenValue, platformValue, subJson);
    return true;
  });

  if (!upsert()) {
    res.status(429).json({ error: 'Maximum number of registered push subscriptions reached' });
    return;
  }

  res.json({ ok: true });
});

router.delete('/unregister', (req: Request, res: Response) => {
  const rawTarget =
    req.body?.endpoint ?? req.body?.token ?? req.query?.endpoint ?? req.query?.token;

  let target = '';
  if (typeof rawTarget === 'string') {
    target = rawTarget.trim();
  } else if (Array.isArray(rawTarget) && typeof rawTarget[0] === 'string') {
    target = rawTarget[0].trim();
  }

  if (!target) {
    res.status(400).json({ error: 'endpoint or token is required' });
    return;
  }

  const db = getDb();
  db.prepare('DELETE FROM push_tokens WHERE token = ?').run(target);
  res.status(204).send();
});

export default router;
