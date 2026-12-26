import { create } from 'zustand';

export type ToastVariant = 'success' | 'error' | 'info' | 'warning';

export interface ToastItem {
  id: string;
  variant: ToastVariant;
  title: string;
  message?: string;
  durationMs: number;
  createdAt: number;
}

export interface AddToastInput {
  variant?: ToastVariant;
  title: string;
  message?: string;
  durationMs?: number;
}

interface ToastState {
  toasts: ToastItem[];
  addToast: (input: AddToastInput) => string;
  removeToast: (id: string) => void;
  clearToasts: () => void;
}

const MAX_VISIBLE_TOASTS = 4;
const DEFAULT_DURATION_MS = 4_500;
const ERROR_DURATION_MS = 6_000;

let fallbackCounter = 0;
const dismissTimers = new Map<string, ReturnType<typeof setTimeout>>();

function generateToastId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  fallbackCounter += 1;
  return `toast-${Date.now()}-${fallbackCounter}`;
}

function clearTimer(id: string): void {
  const timer = dismissTimers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    dismissTimers.delete(id);
  }
}

export const useToastStore = create<ToastState>((set, get) => ({
  toasts: [],

  addToast: (input) => {
    const title = input.title.trim();
    const message = input.message?.trim() || undefined;
    const variant: ToastVariant = input.variant ?? 'info';
    const durationMs =
      typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
        ? Math.max(0, input.durationMs)
        : variant === 'error'
          ? ERROR_DURATION_MS
          : DEFAULT_DURATION_MS;

    const id = generateToastId();
    const item: ToastItem = {
      id,
      variant,
      title: title || 'Notification',
      message,
      durationMs,
      createdAt: Date.now(),
    };

    set((state) => {
      const combined = [...state.toasts, item];
      if (combined.length > MAX_VISIBLE_TOASTS) {
        const overflow = combined.length - MAX_VISIBLE_TOASTS;
        for (let i = 0; i < overflow; i += 1) {
          clearTimer(combined[i].id);
        }
        return { toasts: combined.slice(overflow) };
      }
      return { toasts: combined };
    });

    if (durationMs > 0) {
      const timer = setTimeout(() => {
        dismissTimers.delete(id);
        get().removeToast(id);
      }, durationMs);
      dismissTimers.set(id, timer);
    }

    return id;
  },

  removeToast: (id) => {
    clearTimer(id);
    set((state) => {
      if (!state.toasts.some((t) => t.id === id)) return state;
      return { toasts: state.toasts.filter((t) => t.id !== id) };
    });
  },

  clearToasts: () => {
    dismissTimers.forEach((timer) => clearTimeout(timer));
    dismissTimers.clear();
    set({ toasts: [] });
  },
}));

export const toast = {
  success: (title: string, message?: string, durationMs?: number) =>
    useToastStore.getState().addToast({ variant: 'success', title, message, durationMs }),
  error: (title: string, message?: string, durationMs?: number) =>
    useToastStore.getState().addToast({ variant: 'error', title, message, durationMs }),
  info: (title: string, message?: string, durationMs?: number) =>
    useToastStore.getState().addToast({ variant: 'info', title, message, durationMs }),
  warning: (title: string, message?: string, durationMs?: number) =>
    useToastStore.getState().addToast({ variant: 'warning', title, message, durationMs }),
};
