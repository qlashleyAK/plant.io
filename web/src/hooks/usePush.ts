import { useState, useEffect, useCallback } from 'react';
import { api } from './useApi';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const array = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    array[i] = raw.charCodeAt(i);
  }
  return array;
}

export interface UsePushResult {
  supported: boolean;
  subscribed: boolean;
  permission: NotificationPermission;
  loading: boolean;
  error: string | null;
  subscribe: () => Promise<void>;
  unsubscribe: () => Promise<void>;
}

export function usePush(): UsePushResult {
  const [supported, setSupported] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>('default');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const ok =
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window;

    setSupported(ok);
    if (!ok) return;

    setPermission(Notification.permission);

    navigator.serviceWorker
      .getRegistration()
      .then((reg) => (reg ? reg.pushManager.getSubscription() : null))
      .then((sub) => {
        if (active) setSubscribed(Boolean(sub));
      })
      .catch(() => {
        if (active) setSubscribed(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const subscribe = useCallback(async () => {
    if (!supported) return;
    setLoading(true);
    setError(null);

    try {
      const nextPerm = await Notification.requestPermission();
      setPermission(nextPerm);
      if (nextPerm !== 'granted') {
        setError(
          nextPerm === 'denied'
            ? 'Notifications are blocked in browser settings.'
            : 'Notification permission was not granted.',
        );
        return;
      }

      const existingReg = await navigator.serviceWorker.getRegistration();
      if (!existingReg) {
        throw new Error('Service worker is not active. Reload in production HTTPS mode.');
      }
      const reg = await navigator.serviceWorker.ready;

      const { publicKey } = await api.push.vapidPublicKey();
      if (!publicKey) {
        throw new Error('Push notifications are not configured on the server.');
      }

      const subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey).buffer as ArrayBuffer,
      });

      try {
        await api.push.register(subscription.toJSON());
      } catch (regErr) {
        await subscription.unsubscribe().catch(() => {});
        throw regErr;
      }

      setSubscribed(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to enable push notifications');
    } finally {
      setLoading(false);
    }
  }, [supported]);

  const unsubscribe = useCallback(async () => {
    if (!supported) return;
    setLoading(true);
    setError(null);

    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        let serverError: unknown = null;
        try {
          await api.push.unregister(sub.endpoint);
        } catch (err) {
          serverError = err;
        } finally {
          await sub.unsubscribe().catch(() => {});
        }
        setSubscribed(false);
        if (serverError) {
          setError(
            serverError instanceof Error
              ? serverError.message
              : 'Disabled on this device, but server unregister failed.',
          );
        }
      } else {
        setSubscribed(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disable push notifications');
    } finally {
      setLoading(false);
    }
  }, [supported]);

  return { supported, subscribed, permission, loading, error, subscribe, unsubscribe };
}
