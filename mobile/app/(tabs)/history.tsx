import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  RefreshControl,
  TouchableOpacity,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import Svg, { Circle, Line, Polyline } from 'react-native-svg';
import { api } from '../../src/hooks/useApi';
import { useSensorStore } from '../../src/stores/sensorStore';
import { colors, spacing } from '../../src/theme';
import { parseSqliteUtc } from '../../src/utils/time';
import type { TelemetryPoint } from '../../src/types';

const RANGES = [
  { key: '1h', label: '1H', hours: 1, resolution: 'minute' },
  { key: '6h', label: '6H', hours: 6, resolution: 'minute' },
  { key: '24h', label: '24H', hours: 24, resolution: 'hour' },
  { key: '7d', label: '7D', hours: 168, resolution: 'hour' },
  { key: '30d', label: '30D', hours: 720, resolution: 'day' },
] as const;

const MAX_PLOT_POINTS = 120;
const Y_AXIS_WIDTH = 44;
const CHART_HEIGHT = 180;
const CHART_PAD_Y = 8;

interface ValidTelemetryPoint {
  value: number;
  timestamp: string;
}

function downsamplePoints(points: ValidTelemetryPoint[], maxPoints: number): ValidTelemetryPoint[] {
  if (points.length <= maxPoints) return points;
  const result: ValidTelemetryPoint[] = [points[0]];
  const interiorSlots = maxPoints - 2;
  const bucketSize = (points.length - 2) / interiorSlots;

  for (let i = 0; i < interiorSlots; i++) {
    const start = 1 + Math.floor(i * bucketSize);
    const end = Math.min(points.length - 1, Math.max(start + 1, 1 + Math.floor((i + 1) * bucketSize)));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += points[j].value;
      count++;
    }
    const midIndex = Math.min(points.length - 2, Math.floor((start + end - 1) / 2));
    result.push({
      value: count > 0 ? sum / count : points[midIndex].value,
      timestamp: points[midIndex].timestamp,
    });
  }

  result.push(points[points.length - 1]);
  return result;
}

export default function HistoryTab() {
  const sensors = useSensorStore((s) => s.sensors);
  const setSensors = useSensorStore((s) => s.setSensors);
  const { width: windowWidth } = useWindowDimensions();

  const [range, setRange] = useState<(typeof RANGES)[number]>(RANGES[2]);
  const [selectedSensor, setSelectedSensor] = useState<string | null>(null);
  const [data, setData] = useState<TelemetryPoint[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (sensors.size > 0) return;
    let active = true;
    (async () => {
      try {
        const list = await api.sensors.list();
        if (active) {
          setSensors(list);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Failed to load sensors');
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [sensors.size, setSensors]);

  const sensorList = useMemo(
    () => Array.from(sensors.values()).filter((s) => s.type === 'sensor'),
    [sensors],
  );

  useEffect(() => {
    if (sensorList.length > 0 && (!selectedSensor || !sensors.has(selectedSensor))) {
      setSelectedSensor(sensorList[0].id);
    }
  }, [sensorList, selectedSensor, sensors]);

  const loadData = useCallback(async () => {
    if (!selectedSensor) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      const from = new Date(Date.now() - range.hours * 3_600_000).toISOString();
      const to = new Date().toISOString();
      const result = await api.analytics.history(
        {
          sensors: selectedSensor,
          from,
          to,
          resolution: range.resolution,
        },
        controller.signal,
      );

      if (controller.signal.aborted) return;
      setData(Array.isArray(result.telemetry) ? result.telemetry : []);
      setError(null);
    } catch (err) {
      if (controller.signal.aborted) return;
      setData([]);
      setError(err instanceof Error ? err.message : 'Failed to load history');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [selectedSensor, range]);

  useEffect(() => {
    void loadData();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadData]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  };

  const sensor = selectedSensor ? sensors.get(selectedSensor) : null;

  const { validPoints, minVal, maxVal, avgVal } = useMemo(() => {
    const filtered: ValidTelemetryPoint[] = [];
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;

    for (let i = 0; i < data.length; i++) {
      const pt = data[i];
      if (typeof pt.value === 'number' && Number.isFinite(pt.value)) {
        filtered.push({ value: pt.value, timestamp: pt.timestamp });
        if (pt.value < min) min = pt.value;
        if (pt.value > max) max = pt.value;
        sum += pt.value;
      }
    }

    if (filtered.length === 0) {
      return { validPoints: filtered, minVal: 0, maxVal: 0, avgVal: 0 };
    }

    return {
      validPoints: filtered,
      minVal: min,
      maxVal: max,
      avgVal: sum / filtered.length,
    };
  }, [data]);

  const plottedPoints = useMemo(
    () => downsamplePoints(validPoints, MAX_PLOT_POINTS),
    [validPoints],
  );

  // Card width = windowWidth - outer scroll padding (md*2) - card inner padding (md*2) - border (2)
  const plotWidth = Math.max(120, windowWidth - spacing.md * 4 - 2 - Y_AXIS_WIDTH);
  const valRange = maxVal - minVal;

  const svgCoords = useMemo(() => {
    if (plottedPoints.length === 0) return [];
    const usableHeight = CHART_HEIGHT - CHART_PAD_Y * 2;
    return plottedPoints.map((pt, i) => {
      const x =
        plottedPoints.length === 1
          ? plotWidth / 2
          : (i / (plottedPoints.length - 1)) * plotWidth;
      const y =
        valRange > 0
          ? CHART_PAD_Y + ((maxVal - pt.value) / valRange) * usableHeight
          : CHART_HEIGHT / 2;
      return { x, y };
    });
  }, [plottedPoints, plotWidth, valRange, maxVal]);

  const polylinePoints = useMemo(
    () => svgCoords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' '),
    [svgCoords],
  );

  const timeBounds = useMemo(() => {
    if (validPoints.length === 0) return { start: '', end: '' };
    const first = parseSqliteUtc(validPoints[0].timestamp);
    const last = parseSqliteUtc(validPoints[validPoints.length - 1].timestamp);
    const fmt = (d: Date | null) =>
      d
        ? range.hours > 24
          ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
          : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
        : '';
    return { start: fmt(first), end: fmt(last) };
  }, [validPoints, range.hours]);

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.emerald} />
      }
    >
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.sensorPicker}>
        {sensorList.map((s) => (
          <TouchableOpacity
            key={s.id}
            style={[styles.sensorChip, selectedSensor === s.id && styles.sensorChipActive]}
            onPress={() => setSelectedSensor(s.id)}
          >
            <Text
              style={[
                styles.sensorChipText,
                selectedSensor === s.id && styles.sensorChipTextActive,
              ]}
            >
              {s.name}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <View style={styles.rangeRow}>
        {RANGES.map((r) => (
          <TouchableOpacity
            key={r.key}
            style={[styles.rangeBtn, range.key === r.key && styles.rangeBtnActive]}
            onPress={() => setRange(r)}
          >
            <Text style={[styles.rangeBtnText, range.key === r.key && styles.rangeBtnTextActive]}>
              {r.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <View style={[styles.chartCard, { minHeight: CHART_HEIGHT + spacing.lg + 18 }]}>
        {loading && (
          <View style={styles.chartLoading}>
            <Text style={styles.chartLoadingText}>Loading...</Text>
          </View>
        )}
        {!loading && error && (
          <TouchableOpacity style={styles.chartLoading} onPress={() => void loadData()}>
            <Text style={styles.chartErrorText}>{error}</Text>
            <Text style={styles.chartRetryText}>Tap to retry</Text>
          </TouchableOpacity>
        )}
        {!loading && !error && validPoints.length === 0 && (
          <View style={styles.chartLoading}>
            <Text style={styles.chartLoadingText}>No data for this range</Text>
          </View>
        )}
        {!loading && !error && validPoints.length > 0 && (
          <>
            <View style={styles.chartRow}>
              <View style={styles.chartYAxis}>
                <Text style={styles.chartLabel} numberOfLines={1}>{maxVal.toFixed(1)}</Text>
                <Text style={styles.chartLabel} numberOfLines={1}>{((maxVal + minVal) / 2).toFixed(1)}</Text>
                <Text style={styles.chartLabel} numberOfLines={1}>{minVal.toFixed(1)}</Text>
              </View>
              <Svg width={plotWidth} height={CHART_HEIGHT}>
                <Line
                  x1={0}
                  y1={CHART_PAD_Y}
                  x2={plotWidth}
                  y2={CHART_PAD_Y}
                  stroke={colors.border}
                  strokeWidth={1}
                  strokeDasharray="3,3"
                />
                <Line
                  x1={0}
                  y1={CHART_HEIGHT / 2}
                  x2={plotWidth}
                  y2={CHART_HEIGHT / 2}
                  stroke={colors.border}
                  strokeWidth={1}
                  strokeDasharray="3,3"
                />
                <Line
                  x1={0}
                  y1={CHART_HEIGHT - CHART_PAD_Y}
                  x2={plotWidth}
                  y2={CHART_HEIGHT - CHART_PAD_Y}
                  stroke={colors.border}
                  strokeWidth={1}
                  strokeDasharray="3,3"
                />
                {svgCoords.length >= 2 ? (
                  <Polyline
                    points={polylinePoints}
                    fill="none"
                    stroke={colors.emerald}
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                ) : svgCoords.length === 1 ? (
                  <Circle
                    cx={svgCoords[0].x}
                    cy={svgCoords[0].y}
                    r={4}
                    fill={colors.emerald}
                  />
                ) : null}
              </Svg>
            </View>
            <View style={styles.chartXAxis}>
              <Text style={styles.chartLabel}>{timeBounds.start}</Text>
              <Text style={styles.chartLabel}>{timeBounds.end}</Text>
            </View>
          </>
        )}
      </View>

      {sensor && validPoints.length > 0 && (
        <View style={styles.statsRow}>
          <View style={styles.statCard}>
            <Text style={styles.statLabel}>Min</Text>
            <Text style={styles.statValue}>
              {minVal.toFixed(1)} {sensor.unit}
            </Text>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statLabel}>Avg</Text>
            <Text style={styles.statValue}>
              {avgVal.toFixed(1)} {sensor.unit}
            </Text>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statLabel}>Max</Text>
            <Text style={styles.statValue}>
              {maxVal.toFixed(1)} {sensor.unit}
            </Text>
          </View>
        </View>
      )}

      <Text style={styles.dataPoints}>
        {validPoints.length} data points
        {validPoints.length > plottedPoints.length ? ` (${plottedPoints.length} plotted)` : ''}
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.md, paddingBottom: spacing.xl * 2 },
  sensorPicker: { marginBottom: spacing.md },
  sensorChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: colors.surface,
    marginRight: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
  },
  sensorChipActive: { backgroundColor: colors.emeraldDark, borderColor: colors.emerald },
  sensorChipText: { color: colors.textSecondary, fontSize: 13 },
  sensorChipTextActive: { color: colors.text },
  rangeRow: { flexDirection: 'row', gap: spacing.xs, marginBottom: spacing.md },
  rangeBtn: {
    flex: 1,
    paddingVertical: 6,
    alignItems: 'center',
    borderRadius: 6,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  rangeBtnActive: { backgroundColor: colors.emeraldDark, borderColor: colors.emerald },
  rangeBtnText: { color: colors.textSecondary, fontSize: 12, fontWeight: '500' },
  rangeBtnTextActive: { color: colors.text },
  chartCard: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
  },
  chartRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    height: CHART_HEIGHT,
  },
  chartLoading: {
    height: CHART_HEIGHT,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
  },
  chartLoadingText: { color: colors.textMuted, fontSize: 13 },
  chartErrorText: { color: '#fca5a5', fontSize: 13, textAlign: 'center' },
  chartRetryText: { color: colors.emerald, fontSize: 12, marginTop: spacing.xs, fontWeight: '600' },
  chartYAxis: {
    width: Y_AXIS_WIDTH,
    justifyContent: 'space-between',
    paddingRight: spacing.xs,
    paddingVertical: 2,
  },
  chartXAxis: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginLeft: Y_AXIS_WIDTH,
    marginTop: spacing.xs,
  },
  chartLabel: {
    color: colors.textMuted,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  statsRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md },
  statCard: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: 10,
    padding: spacing.md,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.border,
  },
  statLabel: { color: colors.textMuted, fontSize: 11 },
  statValue: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  dataPoints: {
    color: colors.textMuted,
    fontSize: 12,
    textAlign: 'center',
    marginTop: spacing.md,
  },
});
