import { useEffect, useRef } from 'react';
import mqtt from 'mqtt';
import { API_BASE, redirectToLoginOnce } from './useApi';
import { useSensorStore } from '../stores/sensorStore';
import { useNotificationStore } from '../stores/notificationStore';
import { useToastStore, type ToastVariant } from '../stores/toastStore';

const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const AUTH_PROBE_THRESHOLD = 3;

export function getMqttUrl(): string {
  if (import.meta.env.VITE_MQTT_WS_URL) return import.meta.env.VITE_MQTT_WS_URL;
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/mqtt`;
}

function createClientId(): string {
  const randomSuffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(16).slice(2, 10);
  return `pio-web-${randomSuffix}`;
}

function extractNotificationToast(
  payload: unknown,
): { id?: string; variant: ToastVariant; title: string; message?: string } | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const raw = payload as Record<string, unknown>;
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title) return null;

  const message =
    typeof raw.message === 'string' && raw.message.trim() ? raw.message.trim() : undefined;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : undefined;

  const severity = raw.severity;
  const variant: ToastVariant =
    severity === 'critical' ? 'error' : severity === 'warning' ? 'warning' : 'info';

  return { id, variant, title, message };
}

export function useMqtt() {
  const clientRef = useRef<mqtt.MqttClient | null>(null);

  useEffect(() => {
    let disposed = false;
    let consecutiveFailures = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let authProbeInFlight = false;

    const clearReconnectTimer = () => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const client = mqtt.connect(getMqttUrl(), {
      clientId: createClientId(),
      clean: true,
      reconnectPeriod: 0,
    });

    clientRef.current = client;

    const probeAuth = async () => {
      if (authProbeInFlight || disposed) return;
      authProbeInFlight = true;
      try {
        const res = await fetch(`${API_BASE}/auth/verify`, { credentials: 'include' });
        if (res.status === 401) {
          disposed = true;
          clearReconnectTimer();
          redirectToLoginOnce();
        }
      } catch {
        // Network offline — keep retrying MQTT with backoff.
      } finally {
        authProbeInFlight = false;
      }
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer !== null) return;
      consecutiveFailures += 1;

      if (consecutiveFailures >= AUTH_PROBE_THRESHOLD) {
        void probeAuth();
      }

      const exp = Math.min(consecutiveFailures - 1, 5);
      const baseDelay = Math.min(INITIAL_BACKOFF_MS * 2 ** exp, MAX_BACKOFF_MS);
      const jitteredDelay = Math.round(baseDelay * (0.85 + Math.random() * 0.3));

      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!disposed) {
          client.reconnect();
        }
      }, jitteredDelay);
    };

    client.on('connect', () => {
      if (disposed) return;
      consecutiveFailures = 0;
      clearReconnectTimer();
      useSensorStore.getState().setConnected(true);
      client.subscribe('airoponic/telemetry/#');
      client.subscribe('pio/discovery/#');
      client.subscribe('pio/notifications');
    });

    client.on('message', (topic, payload) => {
      if (disposed) return;
      const message = payload.toString();

      if (topic.startsWith('pio/discovery/')) {
        try {
          useSensorStore.getState().registerDiscovery(JSON.parse(message));
        } catch {
          // Skip malformed discovery JSON.
        }
      } else if (topic.startsWith('airoponic/telemetry/')) {
        useSensorStore.getState().updateLiveValue(topic, message);
      } else if (topic === 'pio/notifications') {
        let parsed: unknown;
        try {
          parsed = JSON.parse(message);
        } catch {
          parsed = undefined;
        }
        const toastPayload = extractNotificationToast(parsed);
        const alreadyKnown =
          Boolean(toastPayload?.id) &&
          useNotificationStore.getState().notifications.some((n) => n.id === toastPayload?.id);

        useNotificationStore.getState().handleMqttNotification(parsed);

        if (toastPayload && !alreadyKnown) {
          useToastStore.getState().addToast({
            variant: toastPayload.variant,
            title: toastPayload.title,
            message: toastPayload.message,
          });
        }
      }
    });

    client.on('offline', () => {
      if (disposed) return;
      useSensorStore.getState().setConnected(false);
    });

    client.on('close', () => {
      if (disposed) return;
      useSensorStore.getState().setConnected(false);
      scheduleReconnect();
    });

    client.on('error', () => {
      // Handled via close + capped exponential backoff; listener prevents unhandled EventEmitter throws.
    });

    return () => {
      disposed = true;
      clearReconnectTimer();
      client.removeAllListeners();
      client.on('error', () => {});
      client.end(true);
      clientRef.current = null;
    };
  }, []);

  return clientRef;
}
