import webpush from 'web-push';
import { getDb } from './database';
import { validatePushEndpoint } from './utils/validation';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_TOKEN_RE = /^(?:ExponentPushToken|ExpoPushToken)\[.+\]$/;
const PUSH_TIMEOUT_MS = 10_000;

function isPlaceholderValue(val: string | undefined): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower === 'change-me' ||
    lower === 'changeme' ||
    /^redacted_/i.test(trimmed) ||
    /^your[-_]/i.test(trimmed)
  );
}

const rawVapidPublic = (process.env.VAPID_PUBLIC_KEY || '').trim();
const rawVapidPrivate = (process.env.VAPID_PRIVATE_KEY || '').trim();
const rawVapidSubject = (process.env.VAPID_SUBJECT || '').trim();

export const VAPID_PUBLIC_KEY: string = !isPlaceholderValue(rawVapidPublic)
  ? rawVapidPublic
  : '';

let webPushInitialized = false;
let webPushConfigured = false;
let missingConfigWarned = false;

export function isWebPushConfigured(): boolean {
  if (webPushInitialized) {
    return webPushConfigured;
  }
  webPushInitialized = true;

  if (isPlaceholderValue(rawVapidPublic) || isPlaceholderValue(rawVapidPrivate)) {
    if (!missingConfigWarned) {
      missingConfigWarned = true;
      console.warn(
        '[PUSH] Web Push disabled: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not configured',
      );
    }
    webPushConfigured = false;
    return false;
  }

  const subject =
    !isPlaceholderValue(rawVapidSubject) &&
    (rawVapidSubject.startsWith('mailto:') || rawVapidSubject.startsWith('https://'))
      ? rawVapidSubject
      : 'mailto:admin@plantio.local';

  try {
    webpush.setVapidDetails(subject, rawVapidPublic, rawVapidPrivate);
    webPushConfigured = true;
  } catch (err) {
    if (!missingConfigWarned) {
      missingConfigWarned = true;
      console.warn(
        '[PUSH] Web Push disabled: invalid VAPID configuration:',
        err instanceof Error ? err.message : String(err),
      );
    }
    webPushConfigured = false;
  }

  return webPushConfigured;
}

interface PushTokenRow {
  id: string;
  token: string;
  platform: string;
  subscription: string | null;
}

interface WebPushErrorLike {
  statusCode?: number;
  message?: string;
}

interface ExpoTicket {
  status?: 'ok' | 'error';
  message?: string;
  details?: { error?: string };
}

interface ExpoPushResponse {
  data?: ExpoTicket[];
}

async function sendWebPushRow(
  row: PushTokenRow,
  payload: string,
  deleteToken: (id: string) => void,
): Promise<void> {
  if (!row.subscription) {
    deleteToken(row.id);
    console.warn(`[PUSH] Removed web subscription ${row.id} with missing subscription payload`);
    return;
  }

  let subscription: webpush.PushSubscription;
  try {
    const parsed = JSON.parse(row.subscription) as Partial<webpush.PushSubscription>;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.endpoint !== 'string') {
      deleteToken(row.id);
      console.warn(`[PUSH] Removed malformed web subscription ${row.id}`);
      return;
    }
    subscription = parsed as webpush.PushSubscription;
  } catch {
    deleteToken(row.id);
    console.warn(`[PUSH] Removed unparseable web subscription ${row.id}`);
    return;
  }

  const endpointCheck = validatePushEndpoint(subscription.endpoint);
  if (!endpointCheck.ok) {
    deleteToken(row.id);
    console.warn(
      `[PUSH] Blocked and removed unsafe web push endpoint for ${row.id}: ${endpointCheck.error}`,
    );
    return;
  }

  try {
    await webpush.sendNotification(subscription, payload, { timeout: PUSH_TIMEOUT_MS });
  } catch (err) {
    const pushErr = err as WebPushErrorLike;
    if (pushErr.statusCode === 410 || pushErr.statusCode === 404) {
      deleteToken(row.id);
      console.log(`[PUSH] Removed expired web subscription ${row.id}`);
    } else {
      console.error(`[PUSH] Web push send failed for ${row.id}:`, pushErr.message || String(err));
    }
  }
}

async function sendExpoPushBatch(
  rows: PushTokenRow[],
  title: string,
  body: string,
  data: Record<string, string>,
  deleteToken: (id: string) => void,
): Promise<void> {
  const validRows: PushTokenRow[] = [];
  for (const row of rows) {
    if (EXPO_TOKEN_RE.test(row.token)) {
      validRows.push(row);
    } else {
      deleteToken(row.id);
      console.warn(`[PUSH] Removed invalid Expo token ${row.id}`);
    }
  }

  if (validRows.length === 0) return;

  const CHUNK_SIZE = 100;
  const tasks: Promise<void>[] = [];

  for (let i = 0; i < validRows.length; i += CHUNK_SIZE) {
    const chunk = validRows.slice(i, i + CHUNK_SIZE);
    const messages = chunk.map((row) => ({
      to: row.token,
      title,
      body,
      data,
      sound: 'default',
    }));

    tasks.push(
      (async () => {
        try {
          const response = await fetch(EXPO_PUSH_URL, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify(messages),
            signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
          });

          if (!response.ok) {
            console.error(`[PUSH] Expo push API returned HTTP ${response.status}`);
            return;
          }

          const json = (await response.json()) as ExpoPushResponse;
          const tickets = Array.isArray(json.data) ? json.data : [];
          for (let idx = 0; idx < tickets.length && idx < chunk.length; idx++) {
            const ticket = tickets[idx];
            if (ticket?.status === 'error') {
              if (ticket.details?.error === 'DeviceNotRegistered') {
                deleteToken(chunk[idx].id);
                console.log(`[PUSH] Removed unregistered Expo device ${chunk[idx].id}`);
              } else {
                console.error(
                  `[PUSH] Expo push failed for ${chunk[idx].id}:`,
                  ticket.message || ticket.details?.error || 'unknown error',
                );
              }
            }
          }
        } catch (err) {
          console.error(
            '[PUSH] Expo push request failed:',
            err instanceof Error ? err.message : String(err),
          );
        }
      })(),
    );
  }

  await Promise.allSettled(tasks);
}

export async function sendPushNotifications(
  title: string,
  body: string,
  data?: Record<string, string>,
): Promise<void> {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, token, platform, subscription FROM push_tokens')
    .all() as PushTokenRow[];

  if (rows.length === 0) return;

  const deleteStmt = db.prepare('DELETE FROM push_tokens WHERE id = ?');
  const deleteToken = (id: string) => {
    try {
      deleteStmt.run(id);
    } catch (err) {
      console.error(`[PUSH] Failed to delete token ${id}:`, err);
    }
  };

  const payloadData = data || {};
  const webRows = rows.filter((r) => r.platform === 'web');
  const expoRows = rows.filter((r) => r.platform === 'ios' || r.platform === 'android');

  const tasks: Promise<void>[] = [];

  if (webRows.length > 0 && isWebPushConfigured()) {
    const payload = JSON.stringify({ title, body, data: payloadData });
    for (const row of webRows) {
      tasks.push(sendWebPushRow(row, payload, deleteToken));
    }
  }

  if (expoRows.length > 0) {
    tasks.push(sendExpoPushBatch(expoRows, title, body, payloadData, deleteToken));
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}
