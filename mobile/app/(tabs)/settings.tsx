import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  ScrollView,
  RefreshControl,
  TouchableOpacity,
  TextInput,
  StyleSheet,
  Alert,
  Linking,
  Share,
} from 'react-native';
import Constants from 'expo-constants';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { api } from '../../src/hooks/useApi';
import { useAuthStore } from '../../src/hooks/useAuth';
import { unregisterPushNotifications } from '../../src/hooks/useNotifications';
import { useSensorStore } from '../../src/stores/sensorStore';
import { getServerUrl, normalizeServerUrl, setServerUrl } from '../../src/config';
import { colors, spacing } from '../../src/theme';
import { parseSqliteUtc } from '../../src/utils/time';
import type { Camera, ExportJob, HealthStatus } from '../../src/types';

const DOWNLOAD_TIMEOUT_MS = 15_000;

export default function SettingsTab() {
  const logout = useAuthStore((s) => s.logout);
  const bumpServerVersion = useAuthStore((s) => s.bumpServerVersion);
  const sensors = useSensorStore((s) => s.sensors);
  const connected = useSensorStore((s) => s.connected);

  const [refreshing, setRefreshing] = useState(false);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [exportsList, setExportsList] = useState<ExportJob[]>([]);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [savedServerUrl, setSavedServerUrl] = useState('');
  const [serverUrlInput, setServerUrlInput] = useState('');
  const [editingUrl, setEditingUrl] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const url = await getServerUrl();
      setSavedServerUrl(url);
      setServerUrlInput(url);
      const [h, e, c] = await Promise.all([
        api.health().catch(() => null),
        api.exports.list().catch(() => [] as ExportJob[]),
        api.cameras.list().catch(() => [] as Camera[]),
      ]);
      setHealth(h);
      setExportsList(e);
      setCameras(c);
    } catch (err) {
      Alert.alert(
        'Load Failed',
        err instanceof Error ? err.message : 'Failed to load settings',
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const handleLogout = async () => {
    await unregisterPushNotifications();
    await logout();
    router.replace('/login');
  };

  const cancelEditUrl = () => {
    setServerUrlInput(savedServerUrl);
    setEditingUrl(false);
  };

  const saveUrl = async () => {
    const validation = normalizeServerUrl(serverUrlInput);
    if (!validation.ok) {
      Alert.alert('Invalid Server URL', validation.error);
      return;
    }

    try {
      const persisted = await setServerUrl(validation.url);
      setSavedServerUrl(persisted);
      setServerUrlInput(persisted);
      setEditingUrl(false);
      bumpServerVersion();
      await load();
      Alert.alert('Saved', 'Server URL updated and connection refreshed.');
    } catch (err) {
      Alert.alert(
        'Save Failed',
        err instanceof Error ? err.message : 'Could not save server URL',
      );
    }
  };

  const createExport = async (type: string) => {
    try {
      await api.exports.create({ type });
      Alert.alert('Export Started', 'Check back in a moment for the download.');
      await load();
    } catch (err) {
      Alert.alert(
        'Export Error',
        err instanceof Error ? err.message : 'Could not start export',
      );
    }
  };

  const handleDownloadExport = async (job: ExportJob) => {
    if (downloadingId) return;
    setDownloadingId(job.id);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);

    try {
      const fileUrl = await api.exports.fileUrl(job.id);
      const token = useAuthStore.getState().token;
      const res = await fetch(fileUrl, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: controller.signal,
      });

      if (res.status === 401) {
        await logout();
        return;
      }

      if (res.ok) {
        const csvText = await res.text();
        await Share.share({
          title: `${job.type}-${job.id.slice(0, 8)}.csv`,
          message: csvText,
        });
        return;
      }

      // Fallback for servers exposing only presigned download URLs
      if (res.status === 404) {
        const { url } = await api.exports.downloadUrl(job.id);
        await Linking.openURL(url);
        return;
      }

      throw new Error(`Download failed (HTTP ${res.status})`);
    } catch (err) {
      Alert.alert(
        'Download Failed',
        err instanceof Error ? err.message : 'Unable to download export',
      );
    } finally {
      clearTimeout(timer);
      setDownloadingId(null);
    }
  };

  const { sensorCount, actuatorCount } = useMemo(() => {
    let sCount = 0;
    let aCount = 0;
    for (const s of sensors.values()) {
      if (s.type === 'sensor') sCount++;
      else if (s.type === 'actuator') aCount++;
    }
    return { sensorCount: sCount, actuatorCount: aCount };
  }, [sensors]);

  const completedExports = useMemo(
    () => exportsList.filter((e) => e.status === 'completed').slice(0, 3),
    [exportsList],
  );

  const appVersion = Constants.expoConfig?.version ?? '1.0.0';

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.emerald} />
      }
    >
      <Text style={styles.sectionTitle}>System Status</Text>
      <View style={styles.card}>
        <StatusRow label="API" value={health ? 'Online' : 'Offline'} ok={Boolean(health)} />
        <StatusRow label="MQTT" value={connected ? 'Connected' : 'Disconnected'} ok={connected} />
        <StatusRow
          label="Sensors"
          value={`${sensorCount} sensors, ${actuatorCount} actuators`}
          ok={sensorCount > 0}
        />
      </View>

      <Text style={styles.sectionTitle}>Connection</Text>
      <View style={styles.card}>
        {editingUrl ? (
          <View>
            <TextInput
              style={styles.urlInput}
              value={serverUrlInput}
              onChangeText={setServerUrlInput}
              placeholder="https://your-server.example.com"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />
            <View style={styles.urlActions}>
              <TouchableOpacity style={styles.cancelBtn} onPress={cancelEditUrl}>
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.saveBtn} onPress={() => void saveUrl()}>
                <Text style={styles.saveBtnText}>Save</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : (
          <TouchableOpacity style={styles.urlRow} onPress={() => setEditingUrl(true)}>
            <View style={{ flex: 1 }}>
              <Text style={styles.urlLabel}>Server URL</Text>
              <Text style={styles.urlValue}>{savedServerUrl || 'Not configured'}</Text>
            </View>
            <Ionicons name="pencil-outline" size={18} color={colors.textMuted} />
          </TouchableOpacity>
        )}
      </View>

      <Text style={styles.sectionTitle}>Cameras ({cameras.length})</Text>
      <View style={styles.card}>
        {cameras.map((c) => (
          <View key={c.id} style={styles.camRow}>
            <Ionicons
              name="videocam-outline"
              size={18}
              color={c.enabled ? colors.emerald : colors.textMuted}
            />
            <Text style={styles.camName}>{c.name}</Text>
            <Text style={styles.camType}>{c.type}</Text>
          </View>
        ))}
        {cameras.length === 0 && <Text style={styles.emptyText}>No cameras configured</Text>}
      </View>

      <Text style={styles.sectionTitle}>Data Exports</Text>
      <View style={styles.card}>
        <TouchableOpacity style={styles.exportBtn} onPress={() => void createExport('telemetry_csv')}>
          <Ionicons name="download-outline" size={18} color={colors.blue} />
          <Text style={styles.exportBtnText}>Export Telemetry CSV</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.exportBtn} onPress={() => void createExport('full_dataset')}>
          <Ionicons name="download-outline" size={18} color={colors.blue} />
          <Text style={styles.exportBtnText}>Export Full Dataset</Text>
        </TouchableOpacity>
        {completedExports.map((e) => {
          const completedDate = parseSqliteUtc(e.completed_at);
          const isDownloading = downloadingId === e.id;
          return (
            <TouchableOpacity
              key={e.id}
              style={styles.exportRow}
              onPress={() => void handleDownloadExport(e)}
              disabled={downloadingId !== null}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.exportName}>{e.type}</Text>
                <Text style={styles.exportMeta}>
                  {e.row_count ?? 0} rows · {completedDate ? completedDate.toLocaleDateString() : '--'}
                </Text>
              </View>
              <Ionicons
                name={isDownloading ? 'hourglass-outline' : 'share-outline'}
                size={18}
                color={colors.emerald}
              />
            </TouchableOpacity>
          );
        })}
      </View>

      <TouchableOpacity style={styles.logoutBtn} onPress={() => void handleLogout()}>
        <Ionicons name="log-out-outline" size={20} color={colors.red} />
        <Text style={styles.logoutText}>Sign Out</Text>
      </TouchableOpacity>

      <Text style={styles.version}>plant.io Mobile v{appVersion}</Text>
    </ScrollView>
  );
}

function StatusRow({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  return (
    <View style={srStyles.row}>
      <View style={[srStyles.dot, ok && srStyles.dotOk]} />
      <Text style={srStyles.label}>{label}</Text>
      <Text style={srStyles.value}>{value}</Text>
    </View>
  );
}

const srStyles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.red },
  dotOk: { backgroundColor: colors.emerald },
  label: { color: colors.textSecondary, fontSize: 13, width: 70 },
  value: { color: colors.text, fontSize: 13, flex: 1 },
});

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.md, paddingBottom: spacing.xl * 3 },
  sectionTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '600',
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  urlRow: { flexDirection: 'row', alignItems: 'center' },
  urlLabel: { color: colors.textSecondary, fontSize: 12 },
  urlValue: { color: colors.text, fontSize: 14, marginTop: 2 },
  urlInput: {
    backgroundColor: colors.bg,
    borderRadius: 8,
    padding: spacing.sm,
    color: colors.text,
    fontSize: 14,
    borderWidth: 1,
    borderColor: colors.border,
  },
  urlActions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  cancelBtn: {
    flex: 1,
    padding: 10,
    borderRadius: 8,
    alignItems: 'center',
    backgroundColor: colors.surfaceLight,
  },
  cancelBtnText: { color: colors.textSecondary },
  saveBtn: {
    flex: 1,
    padding: 10,
    borderRadius: 8,
    alignItems: 'center',
    backgroundColor: colors.emerald,
  },
  saveBtnText: { color: '#fff', fontWeight: '600' },
  camRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 6 },
  camName: { color: colors.text, fontSize: 14, flex: 1 },
  camType: { color: colors.textMuted, fontSize: 12, textTransform: 'uppercase' },
  exportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  exportBtnText: { color: colors.blue, fontSize: 14 },
  exportRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    gap: spacing.sm,
  },
  exportName: { color: colors.textSecondary, fontSize: 13 },
  exportMeta: { color: colors.textMuted, fontSize: 11, marginTop: 1 },
  emptyText: { color: colors.textMuted, fontSize: 13 },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    marginTop: spacing.xl,
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#4a1717',
  },
  logoutText: { color: colors.red, fontSize: 15, fontWeight: '500' },
  version: { color: colors.textMuted, fontSize: 12, textAlign: 'center', marginTop: spacing.md },
});
