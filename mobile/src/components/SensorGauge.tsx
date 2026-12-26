import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Svg, { Path, Circle } from 'react-native-svg';
import type { Sensor, GaugeConfig } from '../types';
import { colors, spacing } from '../theme';
import { parseSqliteUtc } from '../utils/time';

interface Props {
  sensor: Sensor;
  value?: number | string | null;
  timestamp?: number;
  lastReading?: string | null;
}

const STALE_THRESHOLD_MS = 120_000;
const STALENESS_TICK_MS = 15_000;

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function describeArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number): string {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArcFlag = endAngle - startAngle <= 180 ? 0 : 1;
  return `M ${start.x} ${start.y} A ${r} ${r} 0 ${largeArcFlag} 0 ${end.x} ${end.y}`;
}

function getSegmentColor(gauge: GaugeConfig | null, value: number | null): string {
  if (!gauge || value === null || !Array.isArray(gauge.segments) || gauge.segments.length === 0) {
    return colors.emerald;
  }
  const segments = gauge.segments
    .filter((seg) => seg && typeof seg.from === 'number' && Number.isFinite(seg.from) && typeof seg.color === 'string')
    .sort((a, b) => b.from - a.from);

  if (segments.length === 0) return colors.emerald;

  for (const seg of segments) {
    if (value >= seg.from) return seg.color;
  }
  return segments[segments.length - 1]?.color || colors.emerald;
}

export default function SensorGauge({ sensor, value, timestamp, lastReading }: Props) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, STALENESS_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const effectiveTimestamp = useMemo(() => {
    if (typeof timestamp === 'number' && Number.isFinite(timestamp)) {
      return timestamp;
    }
    const parsed = parseSqliteUtc(lastReading ?? sensor.last_reading);
    return parsed ? parsed.getTime() : null;
  }, [timestamp, lastReading, sensor.last_reading]);

  const gauge = sensor.gauge_config;
  const numValue = typeof value === 'number' && Number.isFinite(value) ? value : null;
  const isStale = effectiveTimestamp === null || now - effectiveTimestamp > STALE_THRESHOLD_MS;

  const size = 110;
  const cx = size / 2;
  const cy = size / 2;
  const r = 42;
  const startAngle = -135;
  const endAngle = 135;
  const totalAngle = endAngle - startAngle;

  const hasValidRange =
    gauge !== null &&
    typeof gauge.min === 'number' &&
    typeof gauge.max === 'number' &&
    Number.isFinite(gauge.min) &&
    Number.isFinite(gauge.max) &&
    gauge.max - gauge.min > 0;

  let fillAngle = startAngle;
  if (hasValidRange && numValue !== null) {
    const span = gauge.max - gauge.min;
    const pct = Math.max(0, Math.min(1, (numValue - gauge.min) / span));
    fillAngle = startAngle + pct * totalAngle;
  }

  const segmentColor = getSegmentColor(gauge, numValue);

  const displayValue =
    numValue !== null
      ? Math.abs(numValue) < 10
        ? numValue.toFixed(1)
        : Math.round(numValue).toString()
      : typeof value === 'string' && value.trim()
        ? value.trim()
        : '--';

  return (
    <View style={styles.container}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Path
          d={describeArc(cx, cy, r, startAngle, endAngle)}
          stroke={colors.surfaceLight}
          strokeWidth={6}
          fill="none"
          strokeLinecap="round"
        />
        {numValue !== null && hasValidRange && fillAngle > startAngle + 0.1 && (
          <Path
            d={describeArc(cx, cy, r, startAngle, fillAngle)}
            stroke={segmentColor}
            strokeWidth={6}
            fill="none"
            strokeLinecap="round"
          />
        )}
        <Circle
          cx={cx - 28}
          cy={cy + 28}
          r={3}
          fill={isStale ? colors.textMuted : colors.emerald}
          opacity={isStale ? 0.5 : 1}
        />
      </Svg>
      <View style={styles.valueContainer}>
        <Text style={styles.value} numberOfLines={1}>{displayValue}</Text>
        <Text style={styles.unit} numberOfLines={1}>{sensor.unit}</Text>
      </View>
      <Text style={styles.name} numberOfLines={1}>{sensor.name}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '48%',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
  },
  valueContainer: {
    position: 'absolute',
    top: 44,
    alignItems: 'center',
    width: '100%',
    paddingHorizontal: spacing.xs,
  },
  value: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  unit: {
    color: colors.textSecondary,
    fontSize: 10,
    marginTop: 1,
  },
  name: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 2,
    textAlign: 'center',
  },
});
