import { useEffect, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Alert,
} from 'react-native';
import { router } from 'expo-router';
import { useAuthStore } from '../src/hooks/useAuth';
import { getServerUrl, normalizeServerUrl, setServerUrl } from '../src/config';
import { colors, spacing } from '../src/theme';
import type { LoginResponse } from '../src/types';

const LOGIN_TIMEOUT_MS = 15_000;

export default function LoginScreen() {
  const [serverUrl, setServerUrlInput] = useState('');
  const [key, setKey] = useState('');
  const [loading, setLoading] = useState(false);
  const setToken = useAuthStore((s) => s.setToken);
  const bumpServerVersion = useAuthStore((s) => s.bumpServerVersion);

  useEffect(() => {
    let active = true;
    (async () => {
      const saved = await getServerUrl();
      if (active && saved) {
        setServerUrlInput(saved);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleLogin = async () => {
    if (loading) return;

    const urlCheck = normalizeServerUrl(serverUrl);
    if (!urlCheck.ok) {
      Alert.alert('Invalid Server URL', urlCheck.error);
      return;
    }

    const trimmedKey = key.trim();
    if (!trimmedKey) {
      Alert.alert('Missing Access Key', 'Enter your server access key to sign in.');
      return;
    }

    setLoading(true);
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, LOGIN_TIMEOUT_MS);

    try {
      const persistedUrl = await setServerUrl(urlCheck.url);
      setServerUrlInput(persistedUrl);
      bumpServerVersion();

      const res = await fetch(`${persistedUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Auth-Mode': 'token',
        },
        body: JSON.stringify({ key: trimmedKey }),
        signal: controller.signal,
      });

      const data = (await res.json().catch(() => ({}))) as LoginResponse;

      if (!res.ok) {
        let message: string;
        if (res.status === 401) {
          message = data.error || 'Invalid access key.';
        } else if (res.status === 429) {
          message = data.error || 'Too many login attempts. Please wait and try again.';
        } else if (res.status >= 500) {
          message = data.error || `Server error (${res.status}). Please try again later.`;
        } else {
          message = data.error || `Login failed (HTTP ${res.status}).`;
        }
        Alert.alert('Login Failed', message);
        return;
      }

      if (!data.token) {
        Alert.alert('Login Failed', 'Server did not return a session token.');
        return;
      }

      await setToken(data.token);
      router.replace('/(tabs)');
    } catch (err) {
      if (timedOut) {
        Alert.alert('Connection Timed Out', 'The server did not respond within 15 seconds.');
      } else {
        const message = err instanceof Error ? err.message : 'Could not reach the server';
        Alert.alert('Connection Error', message);
      }
    } finally {
      clearTimeout(timer);
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <View style={styles.inner}>
        <Text style={styles.logo}>plant.io</Text>
        <Text style={styles.subtitle}>Aeroponic Monitoring System</Text>

        <Text style={styles.label}>Server URL</Text>
        <TextInput
          style={styles.input}
          placeholder="https://your-server.example.com"
          placeholderTextColor={colors.textMuted}
          value={serverUrl}
          onChangeText={setServerUrlInput}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          textContentType="URL"
          returnKeyType="next"
          editable={!loading}
        />

        <Text style={styles.label}>Access Key</Text>
        <TextInput
          style={styles.input}
          placeholder="Enter access key"
          placeholderTextColor={colors.textMuted}
          value={key}
          onChangeText={setKey}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
          returnKeyType="go"
          onSubmitEditing={handleLogin}
          editable={!loading}
        />

        <TouchableOpacity
          style={[styles.button, loading && styles.buttonDisabled]}
          onPress={handleLogin}
          disabled={loading}
        >
          <Text style={styles.buttonText}>
            {loading ? 'Connecting...' : 'Sign In'}
          </Text>
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  inner: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
  },
  logo: {
    fontSize: 40,
    fontWeight: '700',
    color: colors.emerald,
    textAlign: 'center',
    marginBottom: spacing.xs,
  },
  subtitle: {
    fontSize: 14,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.xl,
  },
  label: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '500',
    marginBottom: spacing.xs,
  },
  input: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    color: colors.text,
    fontSize: 16,
    paddingHorizontal: spacing.md,
    paddingVertical: 14,
    marginBottom: spacing.md,
  },
  button: {
    backgroundColor: colors.emerald,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: spacing.xs,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  buttonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
});
