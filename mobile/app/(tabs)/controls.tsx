import { useEffect, useState, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  ScrollView,
  RefreshControl,
  TouchableOpacity,
  Switch,
  StyleSheet,
  Alert,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { api } from '../../src/hooks/useApi';
import { useSensorStore } from '../../src/stores/sensorStore';
import { colors, spacing } from '../../src/theme';
import { parseBinaryState } from '../../src/utils/time';
import type { ActuatorSchedule, Automation } from '../../src/types';

export default function ControlsTab() {
  const sensors = useSensorStore((s) => s.sensors);
  const liveValues = useSensorStore((s) => s.liveValues);
  const setSensors = useSensorStore((s) => s.setSensors);

  const [schedules, setSchedules] = useState<ActuatorSchedule[]>([]);
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<'actuators' | 'schedules' | 'automations'>('actuators');

  const load = useCallback(async () => {
    try {
      const [sensorList, scheduleList, automationList] = await Promise.all([
        api.sensors.list(),
        api.schedules.list(),
        api.automations.list(),
      ]);
      setSensors(sensorList);
      setSchedules(scheduleList);
      setAutomations(automationList);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load controls');
    }
  }, [setSensors]);

  useEffect(() => {
    void load();
  }, [load]);

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const actuators = useMemo(
    () => Array.from(sensors.values()).filter((s) => s.type === 'actuator'),
    [sensors],
  );

  const toggleActuator = async (id: string, state: boolean) => {
    try {
      await api.sensors.command(id, state);
      const actuator = useSensorStore.getState().sensors.get(id);
      if (actuator?.topic) {
        useSensorStore.getState().updateLiveValue(actuator.topic, state ? 'ON' : 'OFF');
      }
      const updated = await api.sensors.list().catch(() => null);
      if (updated) {
        setSensors(updated);
      }
    } catch (err) {
      Alert.alert(
        'Command Failed',
        err instanceof Error ? err.message : 'Could not toggle actuator',
      );
    }
  };

  const toggleSchedule = async (id: string) => {
    try {
      await api.schedules.toggle(id);
      await load();
    } catch (err) {
      Alert.alert(
        'Schedule Error',
        err instanceof Error ? err.message : 'Could not toggle schedule',
      );
    }
  };

  const tabs = [
    { key: 'actuators' as const, label: 'Actuators' },
    { key: 'schedules' as const, label: 'Schedules' },
    { key: 'automations' as const, label: 'Rules' },
  ];

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.emerald} />
      }
    >
      <View style={styles.tabRow}>
        {tabs.map((t) => (
          <TouchableOpacity
            key={t.key}
            style={[styles.tab, section === t.key && styles.tabActive]}
            onPress={() => setSection(t.key)}
          >
            <Text style={[styles.tabText, section === t.key && styles.tabTextActive]}>
              {t.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {error && (
        <TouchableOpacity style={styles.errorBanner} onPress={() => void load()} activeOpacity={0.8}>
          <Text style={styles.errorText}>{error}</Text>
          <Text style={styles.errorAction}>Retry</Text>
        </TouchableOpacity>
      )}

      {section === 'actuators' &&
        (actuators.length > 0 ? (
          actuators.map((a) => {
            const live = liveValues.get(a.id);
            const binaryState = parseBinaryState(live?.value ?? a.last_value_text ?? a.last_value);
            const isOn = binaryState === 'ON';
            return (
              <View key={a.id} style={styles.card}>
                <View style={styles.cardRow}>
                  <Ionicons
                    name={isOn ? 'power' : 'power-outline'}
                    size={20}
                    color={isOn ? colors.emerald : colors.textMuted}
                  />
                  <Text style={styles.cardTitle}>{a.name}</Text>
                  <Switch
                    value={isOn}
                    onValueChange={(v) => void toggleActuator(a.id, v)}
                    trackColor={{ false: colors.surfaceLight, true: colors.emeraldDark }}
                    thumbColor={isOn ? colors.emerald : colors.textMuted}
                  />
                </View>
              </View>
            );
          })
        ) : (
          <Text style={styles.emptyText}>No actuators discovered</Text>
        ))}

      {section === 'schedules' &&
        (schedules.length > 0 ? (
          schedules.map((s) => (
            <View key={s.id} style={styles.card}>
              <View style={styles.cardRow}>
                <Ionicons name="timer-outline" size={20} color={colors.blue} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>{s.name}</Text>
                  <Text style={styles.cardSub}>
                    {s.mode === 'duty_cycle'
                      ? `${s.on_seconds}s on / ${s.interval_seconds}s cycle`
                      : 'Continuous'}
                  </Text>
                </View>
                <Switch
                  value={Boolean(s.enabled)}
                  onValueChange={() => void toggleSchedule(s.id)}
                  trackColor={{ false: colors.surfaceLight, true: colors.emeraldDark }}
                  thumbColor={s.enabled ? colors.emerald : colors.textMuted}
                />
              </View>
            </View>
          ))
        ) : (
          <Text style={styles.emptyText}>No schedules configured</Text>
        ))}

      {section === 'automations' &&
        (automations.length > 0 ? (
          automations.map((a) => (
            <View key={a.id} style={styles.card}>
              <View style={styles.cardRow}>
                <Ionicons name="flash-outline" size={20} color={colors.yellow} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>{a.name}</Text>
                  <Text style={styles.cardSub}>
                    {a.sensor_name} {a.operator} {a.threshold}
                    {a.sensor_unit ? ` ${a.sensor_unit}` : ''}
                  </Text>
                  {a.trigger_count > 0 && (
                    <Text style={styles.cardMeta}>Triggered {a.trigger_count}x</Text>
                  )}
                </View>
                <View style={[styles.badge, a.enabled ? styles.badgeOn : styles.badgeOff]}>
                  <Text style={styles.badgeText}>{a.enabled ? 'ON' : 'OFF'}</Text>
                </View>
              </View>
            </View>
          ))
        ) : (
          <Text style={styles.emptyText}>No automation rules configured</Text>
        ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.md, paddingBottom: spacing.xl * 2 },
  tabRow: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md },
  tab: {
    flex: 1,
    paddingVertical: spacing.sm,
    alignItems: 'center',
    borderRadius: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  tabActive: { backgroundColor: colors.emeraldDark, borderColor: colors.emerald },
  tabText: { color: colors.textSecondary, fontSize: 13, fontWeight: '500' },
  tabTextActive: { color: colors.text },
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
  card: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: spacing.md,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cardRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  cardTitle: { flex: 1, color: colors.text, fontSize: 14, fontWeight: '500' },
  cardSub: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
  cardMeta: { color: colors.textMuted, fontSize: 11, marginTop: 2 },
  badge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 },
  badgeOn: { backgroundColor: colors.emeraldDark },
  badgeOff: { backgroundColor: colors.surfaceLight },
  badgeText: { color: colors.text, fontSize: 11, fontWeight: '600' },
  emptyText: {
    color: colors.textMuted,
    fontSize: 14,
    textAlign: 'center',
    marginTop: spacing.xl,
  },
});
