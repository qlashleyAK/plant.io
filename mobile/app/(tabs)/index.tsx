import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  type AppStateStatus,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSensorStore } from '../../src/stores/sensorStore';
import { api } from '../../src/hooks/useApi';
import SensorGauge from '../../src/components/SensorGauge';
import ActuatorTile from '../../src/components/ActuatorTile';
import { colors, spacing } from '../../src/theme';

const POLL_INTERVAL_MS = 30_000;

export default function DashboardTab() {
  const sensors = useSensorStore((s) => s.sensors);
  const liveValues = useSensorStore((s) => s.liveValues);
  const setSensors = useSensorStore((s) => s.setSensors);
  const connected = useSensorStore((s) => s.connected);

  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);

  const loadSensors = useCallback(async () => {
    try {
      const list = await api.sensors.list();
      setSensors(list);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sensors');
    }
  }, [setSensors]);

  useFocusEffect(
    useCallback(() => {
      let intervalId: ReturnType<typeof setInterval> | null = null;

      const startPolling = () => {
        if (intervalId !== null) return;
        void loadSensors();
        intervalId = setInterval(() => {
          void loadSensors();
        }, POLL_INTERVAL_MS);
      };

      const stopPolling = () => {
        if (intervalId !== null) {
          clearInterval(intervalId);
          intervalId = null;
        }
      };

      if (appStateRef.current === 'active') {
        startPolling();
      }

      const subscription = AppState.addEventListener('change', (nextState) => {
        appStateRef.current = nextState;
        if (nextState === 'active') {
          startPolling();
        } else {
          stopPolling();
        }
      });

      return () => {
        stopPolling();
        subscription.remove();
      };
    }, [loadSensors]),
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await loadSensors();
    setRefreshing(false);
  };

  const handleToggle = async (id: string, state: boolean) => {
    try {
      await api.sensors.command(id, state);
      const sensor = useSensorStore.getState().sensors.get(id);
      if (sensor?.topic) {
        useSensorStore.getState().updateLiveValue(sensor.topic, state ? 'ON' : 'OFF');
      }
    } catch (err) {
      Alert.alert(
        'Command Failed',
        err instanceof Error ? err.message : 'Could not toggle actuator',
      );
    }
  };

  const sensorList = useMemo(
    () => Array.from(sensors.values()).filter((s) => s.type === 'sensor'),
    [sensors],
  );
  const actuatorList = useMemo(
    () => Array.from(sensors.values()).filter((s) => s.type === 'actuator'),
    [sensors],
  );

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.emerald} />
      }
    >
      <View style={styles.statusRow}>
        <View style={[styles.dot, connected && styles.dotConnected]} />
        <Text style={styles.statusText}>
          {connected ? 'MQTT Connected' : 'Disconnected'}
        </Text>
      </View>

      {error && (
        <TouchableOpacity style={styles.errorBanner} onPress={() => void loadSensors()} activeOpacity={0.8}>
          <Text style={styles.errorText}>{error}</Text>
          <Text style={styles.errorAction}>Tap to retry</Text>
        </TouchableOpacity>
      )}

      {sensorList.length > 0 && (
        <>
          <Text style={styles.sectionTitle}>Sensors</Text>
          <View style={styles.gaugeGrid}>
            {sensorList.map((s) => {
              const live = liveValues.get(s.id);
              return (
                <SensorGauge
                  key={s.id}
                  sensor={s}
                  value={live?.value ?? s.last_value}
                  timestamp={live?.timestamp}
                  lastReading={s.last_reading}
                />
              );
            })}
          </View>
        </>
      )}

      {actuatorList.length > 0 && (
        <>
          <Text style={styles.sectionTitle}>Actuators</Text>
          <View style={styles.actuatorList}>
            {actuatorList.map((s) => {
              const live = liveValues.get(s.id);
              return (
                <ActuatorTile
                  key={s.id}
                  sensor={s}
                  value={live?.value ?? s.last_value_text ?? s.last_value}
                  onToggle={handleToggle}
                />
              );
            })}
          </View>
        </>
      )}

      {sensors.size === 0 && !error && (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>No sensors discovered yet</Text>
          <Text style={styles.emptyHint}>Pull to refresh or check MQTT connection</Text>
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.md, paddingBottom: spacing.xl * 2 },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginBottom: spacing.md,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.textMuted,
  },
  dotConnected: { backgroundColor: colors.emerald },
  statusText: { color: colors.textSecondary, fontSize: 12 },
  errorBanner: {
    backgroundColor: '#2a1215',
    borderColor: '#5c1f25',
    borderWidth: 1,
    borderRadius: 10,
    padding: spacing.sm,
    marginBottom: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  errorText: { color: '#fca5a5', fontSize: 13, flex: 1 },
  errorAction: { color: colors.red, fontSize: 12, fontWeight: '600' },
  sectionTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '600',
    marginBottom: spacing.sm,
    marginTop: spacing.md,
  },
  gaugeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: spacing.sm,
  },
  actuatorList: { gap: spacing.sm },
  empty: { alignItems: 'center', marginTop: spacing.xl * 3 },
  emptyText: { color: colors.textSecondary, fontSize: 16 },
  emptyHint: { color: colors.textMuted, fontSize: 13, marginTop: spacing.xs },
});
