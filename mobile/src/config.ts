import * as SecureStore from 'expo-secure-store';

const SERVER_URL_KEY = 'pio_server_url';
const DEFAULT_URL = (process.env.EXPO_PUBLIC_DEFAULT_SERVER_URL || '').trim();

const SECURE_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

let cachedBaseUrl: string | null = null;

export type ServerUrlValidationResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

export function normalizeServerUrl(raw: string): ServerUrlValidationResult {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ok: false, error: 'Server URL is required' };
  }

  if (!/^https?:\/\//i.test(trimmed)) {
    return { ok: false, error: 'Server URL must start with https:// or http://' };
  }

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== 'https:' && protocol !== 'http:') {
      return { ok: false, error: 'Only https:// and http:// URLs are supported' };
    }

    if (
      !parsed.hostname ||
      parsed.hostname === '.' ||
      parsed.hostname.includes('..') ||
      /\s/.test(parsed.hostname) ||
      parsed.username ||
      parsed.password
    ) {
      return { ok: false, error: 'Invalid server hostname' };
    }

    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const normalized = `${protocol}//${parsed.host}${cleanPath}`;
    return { ok: true, url: normalized };
  } catch {
    return { ok: false, error: 'Invalid server URL format' };
  }
}

export function resetBaseUrlCache(): void {
  cachedBaseUrl = null;
}

export async function getServerUrl(): Promise<string> {
  if (cachedBaseUrl !== null) {
    return cachedBaseUrl;
  }

  let stored: string | null = null;
  try {
    stored = await SecureStore.getItemAsync(SERVER_URL_KEY, SECURE_STORE_OPTIONS);
  } catch {
    stored = null;
  }

  const candidate = stored || DEFAULT_URL;
  if (!candidate) {
    return '';
  }

  const normalized = normalizeServerUrl(candidate);
  if (normalized.ok) {
    cachedBaseUrl = normalized.url;
    return normalized.url;
  }

  return '';
}

export async function setServerUrl(url: string): Promise<string> {
  const normalized = normalizeServerUrl(url);
  if (!normalized.ok) {
    throw new Error(normalized.error);
  }

  cachedBaseUrl = null;
  try {
    await SecureStore.setItemAsync(SERVER_URL_KEY, normalized.url, SECURE_STORE_OPTIONS);
  } catch (err) {
    console.warn('[Config] Failed to persist server URL:', err instanceof Error ? err.message : String(err));
  }
  cachedBaseUrl = normalized.url;
  return normalized.url;
}

export function getMqttWsPath(serverUrl: string): string {
  const normalized = normalizeServerUrl(serverUrl);
  if (!normalized.ok) {
    return '';
  }

  const parsed = new URL(normalized.url);
  const wsProto = parsed.protocol.toLowerCase() === 'https:' ? 'wss:' : 'ws:';
  const basePath = parsed.pathname.replace(/\/+$/, '');
  return `${wsProto}//${parsed.host}${basePath}/mqtt`;
}
