import { create } from 'zustand';
import { api } from '../hooks/useApi';
import type { Notification } from '../types';

interface NotificationState {
  unreadCount: number;
  notifications: Notification[];
  loading: boolean;
  error: string | null;

  fetchCount: (signal?: AbortSignal) => Promise<void>;
  fetchNotifications: (signal?: AbortSignal) => Promise<void>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  dismiss: (id: string) => Promise<void>;
  dismissAll: () => Promise<void>;
  handleMqttNotification: (payload?: unknown) => void;
  clearError: () => void;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

function toNotificationFromMqtt(payload: unknown): Notification | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const raw = payload as Record<string, unknown>;
  if (typeof raw.id !== 'string' || typeof raw.title !== 'string' || typeof raw.message !== 'string') {
    return null;
  }

  const rawType = raw.type;
  const type: Notification['type'] =
    rawType === 'automation' || rawType === 'timepoint' || rawType === 'system' || rawType === 'ai_review'
      ? rawType
      : 'system';

  const rawSeverity = raw.severity;
  const severity: Notification['severity'] =
    rawSeverity === 'critical' || rawSeverity === 'warning' || rawSeverity === 'info'
      ? rawSeverity
      : 'info';

  return {
    id: raw.id,
    type,
    severity,
    title: raw.title,
    message: raw.message,
    automation_id: typeof raw.automation_id === 'string' ? raw.automation_id : null,
    timepoint_id: typeof raw.timepoint_id === 'string' ? raw.timepoint_id : null,
    sensor_id: typeof raw.sensor_id === 'string' ? raw.sensor_id : null,
    read: 0,
    dismissed: 0,
    created_at: typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
  };
}

export const useNotificationStore = create<NotificationState>((set, get) => ({
  unreadCount: 0,
  notifications: [],
  loading: false,
  error: null,

  fetchCount: async (signal) => {
    try {
      const { count } = await api.notifications.count(signal);
      set({ unreadCount: typeof count === 'number' && Number.isFinite(count) ? count : 0 });
    } catch (err) {
      if (isAbortError(err)) return;
      // Silent on background count polling; explicit panel actions surface errors.
    }
  },

  fetchNotifications: async (signal) => {
    set({ loading: true, error: null });
    try {
      const list = await api.notifications.list({ limit: '30' }, signal);
      const unread = list.filter((n) => !n.read && !n.dismissed).length;
      set((state) => ({
        notifications: list,
        unreadCount: Math.max(state.unreadCount, unread),
        loading: false,
      }));
    } catch (err) {
      if (isAbortError(err)) return;
      set({
        loading: false,
        error: err instanceof Error ? err.message : 'Failed to load notifications',
      });
    }
  },

  markRead: async (id) => {
    set({ error: null });
    try {
      await api.notifications.markRead(id);
      set((state) => {
        const target = state.notifications.find((n) => n.id === id);
        const wasUnread = target ? !target.read : false;
        return {
          notifications: state.notifications.map((n) => (n.id === id ? { ...n, read: 1 } : n)),
          unreadCount: wasUnread ? Math.max(0, state.unreadCount - 1) : state.unreadCount,
        };
      });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to mark notification as read' });
    }
  },

  markAllRead: async () => {
    set({ error: null });
    try {
      await api.notifications.markAllRead();
      set((state) => ({
        notifications: state.notifications.map((n) => ({ ...n, read: 1 })),
        unreadCount: 0,
      }));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to mark all as read' });
    }
  },

  dismiss: async (id) => {
    set({ error: null });
    try {
      await api.notifications.dismiss(id);
      set((state) => {
        const target = state.notifications.find((n) => n.id === id);
        const wasUnread = target ? !target.read : false;
        return {
          notifications: state.notifications.filter((n) => n.id !== id),
          unreadCount: wasUnread ? Math.max(0, state.unreadCount - 1) : state.unreadCount,
        };
      });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to dismiss notification' });
    }
  },

  dismissAll: async () => {
    set({ error: null });
    try {
      await api.notifications.dismissAll();
      set({ notifications: [], unreadCount: 0 });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to clear notifications' });
    }
  },

  handleMqttNotification: (payload) => {
    const incoming = toNotificationFromMqtt(payload);
    if (incoming) {
      set((state) => {
        if (state.notifications.some((n) => n.id === incoming.id)) {
          return state;
        }
        return {
          unreadCount: state.unreadCount + 1,
          notifications: [incoming, ...state.notifications].slice(0, 30),
        };
      });
    }
    void get().fetchCount();
  },

  clearError: () => set({ error: null }),
}));
