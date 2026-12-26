import { create } from 'zustand';
import * as SecureStore from 'expo-secure-store';
import { useSensorStore } from '../stores/sensorStore';

const TOKEN_KEY = 'pio_auth_token';

const SECURE_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

interface AuthState {
  token: string | null;
  loading: boolean;
  pushToken: string | null;
  serverVersion: number;
  setToken: (token: string | null) => Promise<void>;
  setPushToken: (pushToken: string | null) => void;
  bumpServerVersion: () => void;
  loadToken: () => Promise<void>;
  logout: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  token: null,
  loading: true,
  pushToken: null,
  serverVersion: 0,

  loadToken: async () => {
    let token: string | null = null;
    try {
      token = await SecureStore.getItemAsync(TOKEN_KEY, SECURE_STORE_OPTIONS);
    } catch (err) {
      console.warn('[Auth] Failed to read stored token:', err instanceof Error ? err.message : String(err));
      token = null;
    } finally {
      set({ token, loading: false });
    }
  },

  setToken: async (token) => {
    try {
      if (token) {
        await SecureStore.setItemAsync(TOKEN_KEY, token, SECURE_STORE_OPTIONS);
      } else {
        await SecureStore.deleteItemAsync(TOKEN_KEY, SECURE_STORE_OPTIONS);
      }
    } catch (err) {
      console.warn('[Auth] Failed to persist token:', err instanceof Error ? err.message : String(err));
    }
    set({ token, loading: false });
  },

  setPushToken: (pushToken) => set({ pushToken }),

  bumpServerVersion: () => set((state) => ({ serverVersion: state.serverVersion + 1 })),

  logout: async () => {
    try {
      await SecureStore.deleteItemAsync(TOKEN_KEY, SECURE_STORE_OPTIONS);
    } catch (err) {
      console.warn('[Auth] Failed to delete stored token:', err instanceof Error ? err.message : String(err));
    }
    useSensorStore.getState().reset();
    set({ token: null, pushToken: null, loading: false });
  },
}));
