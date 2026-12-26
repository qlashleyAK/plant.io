import { useEffect, useRef, useCallback } from 'react';
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { api } from './useApi';
import { useAuthStore } from './useAuth';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

function getEasProjectId(): string | null {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: unknown } } | undefined;
  const candidate =
    typeof extra?.eas?.projectId === 'string'
      ? extra.eas.projectId
      : typeof Constants.easConfig?.projectId === 'string'
        ? Constants.easConfig.projectId
        : null;

  if (!candidate || !UUID_REGEX.test(candidate.trim())) {
    return null;
  }
  return candidate.trim();
}

export async function unregisterPushNotifications(): Promise<void> {
  const pushToken = useAuthStore.getState().pushToken;
  if (!pushToken) return;

  try {
    await api.push.unregister(pushToken);
  } catch (err) {
    console.warn('[Push] Failed to unregister push token:', err instanceof Error ? err.message : String(err));
  } finally {
    useAuthStore.getState().setPushToken(null);
  }
}

export function useNotifications() {
  const responseListener = useRef<Notifications.EventSubscription | null>(null);
  const token = useAuthStore((s) => s.token);
  const serverVersion = useAuthStore((s) => s.serverVersion);

  const registerForPushNotifications = useCallback(async () => {
    try {
      if (!Device.isDevice || !useAuthStore.getState().token) return;

      const { status: existing } = await Notifications.getPermissionsAsync();
      let finalStatus = existing;

      if (existing !== 'granted') {
        const { status } = await Notifications.requestPermissionsAsync();
        finalStatus = status;
      }

      if (finalStatus !== 'granted') return;

      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('default', {
          name: 'plant.io',
          importance: Notifications.AndroidImportance.HIGH,
          vibrationPattern: [0, 250, 250, 250],
          lightColor: '#10b981',
        });
      }

      const projectId = getEasProjectId();
      if (!projectId) {
        return;
      }

      const pushToken = await Notifications.getExpoPushTokenAsync({ projectId });
      await api.push.register(pushToken.data, Platform.OS);
      useAuthStore.getState().setPushToken(pushToken.data);
    } catch (err) {
      console.warn('[Push] Registration skipped:', err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (!token) return;
    void registerForPushNotifications();
  }, [token, serverVersion, registerForPushNotifications]);

  useEffect(() => {
    const handleNotificationResponse = (response: Notifications.NotificationResponse) => {
      const data = response.notification.request.content.data as Record<string, unknown> | undefined;
      if (data?.timepointId !== undefined && data.timepointId !== null) {
        router.push({
          pathname: '/(tabs)/notebook',
          params: { timepointId: String(data.timepointId) },
        });
      }
    };

    responseListener.current =
      Notifications.addNotificationResponseReceivedListener(handleNotificationResponse);

    return () => {
      responseListener.current?.remove();
      responseListener.current = null;
    };
  }, []);

  return { unregister: unregisterPushNotifications };
}
