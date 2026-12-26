import { useEffect, useRef } from 'react';
import { Buffer } from 'buffer';
import mqtt from 'mqtt';
import { useSensorStore } from '../stores/sensorStore';
import { useAuthStore } from './useAuth';
import { getServerUrl, getMqttWsPath } from '../config';

const globalWithBuffer = globalThis as typeof globalThis & { Buffer?: typeof Buffer };
if (!globalWithBuffer.Buffer) {
  globalWithBuffer.Buffer = Buffer;
}

type ReactNativeWebSocketConstructor = new (
  url: string,
  protocols?: string | string[] | null,
  options?: { headers?: Record<string, string> },
) => WebSocket;

const ERROR_LOG_THROTTLE_MS = 15_000;

export function useMqtt() {
  const clientRef = useRef<mqtt.MqttClient | null>(null);
  const token = useAuthStore((s) => s.token);
  const serverVersion = useAuthStore((s) => s.serverVersion);

  useEffect(() => {
    if (!token) {
      useSensorStore.getState().setConnected(false);
      return;
    }

    let client: mqtt.MqttClient | null = null;
    let cancelled = false;
    let lastErrorLogAt = 0;

    (async () => {
      try {
        const serverUrl = await getServerUrl();
        const mqttUrl = getMqttWsPath(serverUrl);
        if (cancelled || !mqttUrl) {
          useSensorStore.getState().setConnected(false);
          return;
        }

        const activeToken = token;
        client = mqtt.connect(mqttUrl, {
          clientId: `pio-mobile-${Math.random().toString(16).slice(2, 10)}`,
          clean: true,
          reconnectPeriod: 5000,
          createWebsocket: (url, protocols) => {
            const RNWebSocket = WebSocket as unknown as ReactNativeWebSocketConstructor;
            return new RNWebSocket(url, protocols, {
              headers: {
                Authorization: `Bearer ${activeToken}`,
              },
            });
          },
        });

        clientRef.current = client;

        client.on('connect', () => {
          if (cancelled || !client) return;
          useSensorStore.getState().setConnected(true);
          client.subscribe('airoponic/telemetry/#');
          client.subscribe('pio/discovery/#');
        });

        client.on('message', (topic, payload) => {
          if (cancelled) return;
          const message = payload.toString('utf8');
          const store = useSensorStore.getState();

          if (topic.startsWith('pio/discovery/')) {
            try {
              store.registerDiscovery(JSON.parse(message));
            } catch {
              // Ignore malformed discovery payload
            }
          } else if (topic.startsWith('airoponic/telemetry/')) {
            store.updateLiveValue(topic, message);
          }
        });

        client.on('close', () => {
          useSensorStore.getState().setConnected(false);
        });

        client.on('offline', () => {
          useSensorStore.getState().setConnected(false);
        });

        client.on('error', (err) => {
          const now = Date.now();
          if (now - lastErrorLogAt >= ERROR_LOG_THROTTLE_MS) {
            lastErrorLogAt = now;
            console.warn('[MQTT] Connection error:', err?.message || String(err));
          }
        });
      } catch (err) {
        if (!cancelled) {
          console.warn('[MQTT] Failed to initialize client:', err instanceof Error ? err.message : String(err));
          useSensorStore.getState().setConnected(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      useSensorStore.getState().setConnected(false);
      if (client) {
        client.removeAllListeners();
        client.end(true);
      }
      clientRef.current = null;
    };
  }, [token, serverVersion]);

  return clientRef;
}
