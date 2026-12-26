import { memo, useId, useMemo } from 'react';
import type { Sensor, GaugeConfig } from '../types';
import { useSensorStore } from '../stores/sensorStore';
import { useNow } from '../hooks/useNow';
import { parseApiTimestamp } from '../utils/time';

export interface SensorGaugeProps {
  sensor: Sensor;
  selected?: boolean;
  onClick?: () => void;
}

const DEFAULT_IDLE_COLOR = '#64748b';
const DEFAULT_LIVE_COLOR = '#34d399';
const STALE_THRESHOLD_MS = 120_000;

export function getSegmentColor(value: number, config: GaugeConfig): string {
  if (!Array.isArray(config.segments) || config.segments.length === 0) {
    return DEFAULT_LIVE_COLOR;
  }
  const sorted = [...config.segments].sort((a, b) => b.from - a.from);
  for (const seg of sorted) {
    if (value >= seg.from) return seg.color;
  }
  return sorted[sorted.length - 1]?.color || DEFAULT_LIVE_COLOR;
}

export function classifySegmentColor(color: string): 'optimal' | 'warn' | 'alert' {
  const normalized = color.trim().toLowerCase();
  if (
    normalized === '#ef4444' ||
    normalized === '#dc2626' ||
    normalized === '#f87171' ||
    normalized === '#b91c1c' ||
    normalized.includes('red')
  ) {
    return 'alert';
  }
  if (
    normalized === '#eab308' ||
    normalized === '#f59e0b' ||
    normalized === '#fbbf24' ||
    normalized === '#f97316' ||
    normalized === '#d97706' ||
    normalized.includes('amber') ||
    normalized.includes('yellow') ||
    normalized.includes('orange')
  ) {
    return 'warn';
  }
  return 'optimal';
}

function buildGlowFilter(color: string): string {
  if (/^#[0-9a-fA-F]{6}$/.test(color)) {
    return `drop-shadow(0 0 7px ${color}66)`;
  }
  if (/^#[0-9a-fA-F]{3}$/.test(color)) {
    return `drop-shadow(0 0 7px ${color}9)`;
  }
  return `drop-shadow(0 0 7px color-mix(in srgb, ${color} 40%, transparent))`;
}

function formatReading(value: number): string {
  const abs = Math.abs(value);
  if (abs < 10) return value.toFixed(2);
  if (abs < 100) return value.toFixed(1);
  return String(Math.round(value));
}

function formatDelta(delta: number): { label: string; toneClass: string } {
  if (!Number.isFinite(delta) || Math.abs(delta) < 0.005) {
    return { label: '—', toneClass: 'text-slate-500' };
  }
  const mag = formatReading(Math.abs(delta));
  if (delta > 0) {
    return { label: `▲ +${mag}`, toneClass: 'text-emerald-300/90' };
  }
  return { label: `▼ -${mag}`, toneClass: 'text-sky-300/90' };
}

const OUTER_TICK_R = 45.5;
const OUTER_TICK_OFFSET = OUTER_TICK_R * Math.SQRT1_2;
const OUTER_TICK_PATH = `M ${(50 - OUTER_TICK_OFFSET).toFixed(2)} ${(50 + OUTER_TICK_OFFSET).toFixed(2)} A ${OUTER_TICK_R} ${OUTER_TICK_R} 0 1 1 ${(50 + OUTER_TICK_OFFSET).toFixed(2)} ${(50 + OUTER_TICK_OFFSET).toFixed(2)}`;

const MAIN_RADIUS = 38;
const MAIN_CIRCUMFERENCE = 2 * Math.PI * MAIN_RADIUS;
const MAIN_ARC_LENGTH = MAIN_CIRCUMFERENCE * 0.75;

const INNER_RADIUS = 31.5;
const INNER_CIRCUMFERENCE = 2 * Math.PI * INNER_RADIUS;
const INNER_ARC_LENGTH = INNER_CIRCUMFERENCE * 0.75;

export const SensorGauge = memo(function SensorGauge({
  sensor,
  selected = false,
  onClick,
}: SensorGaugeProps) {
  const live = useSensorStore((s) => s.liveValues.get(sensor.id));
  const history = useSensorStore((s) => s.liveHistory.get(sensor.id));
  const now = useNow(15_000);
  const rawId = useId();
  const sparkGradId = `pio-spark-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const liveNum = live
    ? typeof live.value === 'number'
      ? live.value
      : Number(live.value)
    : null;

  const value =
    liveNum !== null && Number.isFinite(liveNum)
      ? liveNum
      : sensor.last_value !== null && Number.isFinite(sensor.last_value)
        ? sensor.last_value
        : null;

  const displayValue = value !== null ? formatReading(value) : '--';

  const gauge = sensor.gauge_config;
  const pct = useMemo(() => {
    if (!gauge || value === null) return 0;
    const span = gauge.max - gauge.min;
    if (!Number.isFinite(span) || span <= 0) return 0;
    return Math.max(0, Math.min(1, (value - gauge.min) / span));
  }, [gauge, value]);

  const color =
    value !== null
      ? gauge
        ? getSegmentColor(value, gauge)
        : DEFAULT_LIVE_COLOR
      : DEFAULT_IDLE_COLOR;

  const offset = MAIN_ARC_LENGTH * (1 - pct);

  const lastReadingMs = useMemo(
    () => parseApiTimestamp(sensor.last_reading)?.getTime() ?? null,
    [sensor.last_reading],
  );
  const lastUpdatedMs = live ? (live.receivedAt ?? live.timestamp) : lastReadingMs;
  const stale = lastUpdatedMs === null || now - lastUpdatedMs > STALE_THRESHOLD_MS;

  const sparkline = useMemo(() => {
    if (!history || history.length < 2) return null;
    const clean = history.filter((v) => Number.isFinite(v));
    if (clean.length < 2) return null;

    const min = Math.min(...clean);
    const max = Math.max(...clean);
    const span = max - min;
    const lastIdx = clean.length - 1;

    const coords = clean.map((v, i) => {
      const x = (i / lastIdx) * 100;
      const y = span > 0 ? 20 - ((v - min) / span) * 16 : 12;
      return { x, y };
    });

    const linePoints = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const areaPath = `M 0,24 L ${coords
      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(' L ')} L 100,24 Z`;
    const delta = clean[clean.length - 1] - clean[0];

    return {
      linePoints,
      areaPath,
      delta: formatDelta(delta),
    };
  }, [history]);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      aria-label={`${selected ? 'Close' : 'Open'} ${sensor.name} chart (${displayValue}${sensor.unit ? ` ${sensor.unit}` : ''})`}
      className={`pio-card-interactive relative overflow-hidden flex flex-col items-center p-3.5 pt-4 text-center cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/75 focus-visible:ring-offset-2 focus-visible:ring-offset-[#050910] ${
        selected
          ? 'border-emerald-400/65 ring-2 ring-emerald-400/45 shadow-[0_12px_36px_rgba(0,0,0,0.45),0_0_28px_-6px_rgba(16,185,129,0.45)]'
          : ''
      }`}
    >
      {/* Ambient radial top glow matching active segment color */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-20 opacity-[0.18] group-hover:opacity-[0.28] transition-opacity duration-300"
        style={{
          background: `radial-gradient(ellipse 80% 75% at 50% 0%, ${color}, transparent 75%)`,
        }}
      />

      {/* Top-left active chart indicator */}
      {selected && (
        <span
          aria-hidden="true"
          className="absolute top-2.5 left-2.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-mono font-semibold uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-400/35"
        >
          Chart
        </span>
      )}

      {/* Top-right live beacon or STALE pill */}
      {stale ? (
        <span
          title="No recent reading (>2m)"
          className="absolute top-2.5 right-2.5 px-1.5 py-0.5 rounded-full text-[9px] font-mono font-medium uppercase tracking-wider bg-amber-500/10 text-amber-300/85 border border-amber-500/25"
        >
          STALE
        </span>
      ) : (
        <span
          title="Live telemetry"
          className="absolute top-3 right-3 flex h-2 w-2"
          aria-hidden="true"
        >
          <span
            className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-60 motion-reduce:hidden"
            style={{ backgroundColor: color }}
          />
          <span
            className="relative inline-flex rounded-full h-2 w-2"
            style={{
              backgroundColor: color,
              boxShadow: `0 0 8px ${color}`,
            }}
          />
        </span>
      )}

      {/* Precision double-track 270° SVG dial */}
      <div className="relative w-24 h-24 mt-1">
        <svg viewBox="0 0 100 100" className="w-full h-full" aria-hidden="true">
          {/* Outer dashed precision scale ring (270° sweep) */}
          <path
            d={OUTER_TICK_PATH}
            fill="none"
            stroke="rgba(148, 163, 184, 0.22)"
            strokeWidth="1.25"
            strokeDasharray="1.2 4.6"
            strokeLinecap="round"
          />

          <g transform="rotate(135 50 50)">
            {/* Inner subtle hairline ring */}
            <circle
              cx="50"
              cy="50"
              r={INNER_RADIUS}
              fill="none"
              stroke="rgba(148, 163, 184, 0.09)"
              strokeWidth="1.2"
              strokeDasharray={`${INNER_ARC_LENGTH} ${INNER_CIRCUMFERENCE}`}
              strokeLinecap="round"
            />
            {/* Main recessed track */}
            <circle
              cx="50"
              cy="50"
              r={MAIN_RADIUS}
              fill="none"
              stroke="rgba(148, 163, 184, 0.12)"
              strokeWidth="6.5"
              strokeDasharray={`${MAIN_ARC_LENGTH} ${MAIN_CIRCUMFERENCE}`}
              strokeLinecap="round"
            />
            {/* Luminous animated value arc */}
            <circle
              cx="50"
              cy="50"
              r={MAIN_RADIUS}
              fill="none"
              stroke={color}
              strokeWidth="6"
              strokeDasharray={`${MAIN_ARC_LENGTH} ${MAIN_CIRCUMFERENCE}`}
              strokeDashoffset={offset}
              strokeLinecap="round"
              className="gauge-ring"
              style={{ filter: buildGlowFilter(color) }}
            />
          </g>
        </svg>

        <div className="absolute inset-0 flex flex-col items-center justify-center pt-1">
          <span
            className="text-lg font-semibold font-mono tracking-tight leading-none"
            style={{ color }}
          >
            {displayValue}
          </span>
          {sensor.unit && (
            <span className="text-[10px] font-medium text-slate-400 mt-1 tracking-wide">
              {sensor.unit}
            </span>
          )}
        </div>
      </div>

      {/* Sensor name */}
      <span className="mt-0.5 text-xs font-medium text-slate-300 group-hover:text-white transition-colors truncate max-w-full">
        {sensor.name}
      </span>

      {/* Inline trend sparkline + delta readout */}
      <div className="mt-2 w-full flex items-center gap-2 pt-2 border-t border-white/[0.06]">
        <div className="flex-1 h-5 min-w-0">
          <svg
            viewBox="0 0 100 24"
            preserveAspectRatio="none"
            className="w-full h-full overflow-visible"
            aria-hidden="true"
          >
            {sparkline ? (
              <>
                <defs>
                  <linearGradient id={sparkGradId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={color} stopOpacity={0.3} />
                    <stop offset="100%" stopColor={color} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <path d={sparkline.areaPath} fill={`url(#${sparkGradId})`} />
                <polyline
                  points={sparkline.linePoints}
                  fill="none"
                  stroke={color}
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </>
            ) : (
              <line
                x1="0"
                y1="12"
                x2="100"
                y2="12"
                stroke="rgba(148, 163, 184, 0.18)"
                strokeWidth="1"
                strokeDasharray="2 3"
              />
            )}
          </svg>
        </div>
        <span
          className={`text-[10px] font-mono shrink-0 leading-none ${
            sparkline ? sparkline.delta.toneClass : 'text-slate-600'
          }`}
          title={sparkline ? 'Recent trend delta' : 'Awaiting trend samples'}
        >
          {sparkline ? sparkline.delta.label : '—'}
        </span>
      </div>
    </button>
  );
});
