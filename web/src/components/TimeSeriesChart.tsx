import { useState, useEffect, useCallback, useId, useMemo, useRef } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
} from 'recharts';
import { AlertTriangle, RefreshCw, X } from 'lucide-react';
import { api } from '../hooks/useApi';
import type { Sensor } from '../types';
import { useSensorStore } from '../stores/sensorStore';
import { parseApiTimestamp } from '../utils/time';
import { parseBinaryState } from '../utils/format';
import { getSegmentColor } from './SensorGauge';

export interface TimeSeriesChartProps {
  sensor: Sensor;
  height?: number;
  onClose?: () => void;
}

interface ChartPoint {
  value: number;
  timestamp: string;
  tsMs: number;
}

interface RangeConfig {
  label: string;
  seconds: number;
  refreshMs: number;
  resolution?: 'minute' | 'hour';
}

interface GlassTooltipProps {
  active?: boolean;
  label?: string | number;
  payload?: ReadonlyArray<{ value?: number | string }>;
  sensorName: string;
  unit: string;
  isBinary: boolean;
  color: string;
}

const DEFAULT_SENSOR_COLOR = '#10b981';
const BINARY_COLOR = '#38bdf8';

const RANGES: Record<string, RangeConfig> = {
  '30s': { label: '30s', seconds: 30, refreshMs: 2_000 },
  '1m': { label: '1m', seconds: 60, refreshMs: 3_000 },
  '5m': { label: '5m', seconds: 300, refreshMs: 5_000 },
  '15m': { label: '15m', seconds: 900, refreshMs: 10_000 },
  '1h': { label: '1h', seconds: 3_600, refreshMs: 30_000 },
  '6h': { label: '6h', seconds: 21_600, refreshMs: 60_000, resolution: 'minute' },
  '24h': { label: '24h', seconds: 86_400, refreshMs: 60_000, resolution: 'minute' },
  '7d': { label: '7d', seconds: 604_800, refreshMs: 120_000, resolution: 'hour' },
};

function computeDomain(data: ChartPoint[], isBinary: boolean): [number, number] | [string, string] {
  if (isBinary) return [-0.1, 1.1];
  const values = data.map((d) => d.value).filter((v) => Number.isFinite(v));
  if (values.length === 0) return ['auto', 'auto'];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const padding = Math.max((max - min) * 0.1, 0.5);
  return [
    Math.floor((min - padding) * 100) / 100,
    Math.ceil((max + padding) * 100) / 100,
  ];
}

function toBinaryNumber(raw: unknown): number | null {
  const parsed = parseBinaryState(raw);
  if (parsed === 'ON') return 1;
  if (parsed === 'OFF') return 0;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >= 0.5 ? 1 : 0;
  }
  return null;
}

function formatNumericStat(value: number): string {
  const abs = Math.abs(value);
  if (abs < 10) return value.toFixed(2);
  if (abs < 100) return value.toFixed(1);
  return String(Math.round(value));
}

function GlassTooltip({
  active,
  label,
  payload,
  sensorName,
  unit,
  isBinary,
  color,
}: GlassTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const rawVal = payload[0]?.value;
  const numVal = typeof rawVal === 'number' ? rawVal : Number(rawVal);
  const formattedVal = Number.isFinite(numVal)
    ? isBinary
      ? numVal >= 0.5
        ? 'ON'
        : 'OFF'
      : `${numVal.toFixed(2)}${unit ? ` ${unit}` : ''}`
    : String(rawVal ?? '--');

  const parsedDate = label !== undefined ? parseApiTimestamp(String(label)) : null;
  const formattedTime = parsedDate ? parsedDate.toLocaleString() : String(label ?? '');

  return (
    <div className="bg-[#0a111b]/95 border border-white/10 backdrop-blur-md rounded-xl px-3 py-2 shadow-[0_12px_32px_rgba(0,0,0,0.55)] text-xs">
      <div className="text-[10px] font-mono text-slate-400 mb-1">{formattedTime}</div>
      <div className="flex items-center gap-2">
        <span
          className="w-2 h-2 rounded-full shrink-0"
          style={{ backgroundColor: color, boxShadow: `0 0 8px ${color}` }}
        />
        <span className="text-slate-300 font-medium">{sensorName}</span>
        <span className="ml-auto font-mono font-semibold text-slate-100">{formattedVal}</span>
      </div>
    </div>
  );
}

export function TimeSeriesChart({ sensor, height = 220, onClose }: TimeSeriesChartProps) {
  const [data, setData] = useState<ChartPoint[]>([]);
  const [windowFromMs, setWindowFromMs] = useState<number>(
    () => Date.now() - RANGES['5m'].seconds * 1000,
  );
  const [range, setRange] = useState<string>('5m');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const live = useSensorStore((s) => s.liveValues.get(sensor.id));
  const isBinary = sensor.type === 'actuator' || sensor.data_type === 'binary';

  const rawId = useId();
  const gradientId = `pio-area-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const retryCounterRef = useRef(0);
  const [retryTrigger, setRetryTrigger] = useState(0);

  const handleRetry = useCallback(() => {
    retryCounterRef.current += 1;
    setRetryTrigger(retryCounterRef.current);
  }, []);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let activeController: AbortController | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const runFetch = async (initial: boolean) => {
      if (disposed) return;
      clearTimer();
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;

      if (initial) setLoading(true);

      const rangeConfig = RANGES[range] ?? RANGES['5m'];
      const fromMs = Date.now() - rangeConfig.seconds * 1000;
      const params: Record<string, string> = {
        from: new Date(fromMs).toISOString(),
        limit: '500',
      };
      if (rangeConfig.resolution) {
        params.resolution = rangeConfig.resolution;
      }

      try {
        const rows = await api.sensors.telemetry(sensor.id, params, controller.signal);
        if (disposed || controller.signal.aborted) return;

        const points: ChartPoint[] = [];
        for (const row of rows) {
          const parsedDate = parseApiTimestamp(row.timestamp);
          if (!parsedDate) continue;

          const numericValue = isBinary
            ? toBinaryNumber(
                row.value !== null && row.value !== undefined ? row.value : row.value_text,
              )
            : typeof row.value === 'number' && Number.isFinite(row.value)
              ? row.value
              : null;

          if (numericValue === null) continue;
          points.push({
            value: numericValue,
            timestamp: parsedDate.toISOString(),
            tsMs: parsedDate.getTime(),
          });
        }

        points.sort((a, b) => a.tsMs - b.tsMs);
        setWindowFromMs(fromMs);
        setData(points);
        setError(null);
      } catch (err) {
        if (disposed || (err instanceof DOMException && err.name === 'AbortError')) return;
        setError(err instanceof Error ? err.message : 'Failed to load telemetry');
      } finally {
        if (!disposed && !controller.signal.aborted) {
          setLoading(false);
          if (!document.hidden) {
            timer = setTimeout(() => void runFetch(false), rangeConfig.refreshMs);
          }
        }
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        clearTimer();
      } else {
        void runFetch(false);
      }
    };

    void runFetch(true);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      disposed = true;
      clearTimer();
      activeController?.abort();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [sensor.id, range, isBinary, retryTrigger]);

  const mergedPoints = useMemo(() => {
    const next = [...data];

    if (live && live.timestamp >= windowFromMs) {
      const lastDbTs = next.length > 0 ? next[next.length - 1].tsMs : -Infinity;
      if (live.timestamp > lastDbTs) {
        const liveVal = isBinary
          ? toBinaryNumber(live.value)
          : typeof live.value === 'number' && Number.isFinite(live.value)
            ? live.value
            : null;
        if (liveVal !== null) {
          next.push({
            value: liveVal,
            timestamp: new Date(live.timestamp).toISOString(),
            tsMs: live.timestamp,
          });
        }
      }
    }

    return next;
  }, [data, live, windowFromMs, isBinary]);

  const chartData = useMemo(() => {
    if (mergedPoints.length === 1) {
      const rangeConfig = RANGES[range] ?? RANGES['5m'];
      const pt = mergedPoints[0];
      const edgeMs = pt.tsMs - rangeConfig.seconds * 500;
      return [{ ...pt, tsMs: edgeMs, timestamp: new Date(edgeMs).toISOString() }, pt];
    }
    return mergedPoints;
  }, [mergedPoints, range]);

  const stats = useMemo(() => {
    if (mergedPoints.length === 0) return null;
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let count = 0;

    for (const pt of mergedPoints) {
      if (!Number.isFinite(pt.value)) continue;
      if (pt.value < min) min = pt.value;
      if (pt.value > max) max = pt.value;
      sum += pt.value;
      count += 1;
    }

    if (count === 0) return null;
    const latest = mergedPoints[mergedPoints.length - 1].value;
    const avg = sum / count;

    if (isBinary) {
      return {
        minLabel: min >= 0.5 ? 'ON' : 'OFF',
        avgLabel: `${Math.round(avg * 100)}% ON`,
        maxLabel: max >= 0.5 ? 'ON' : 'OFF',
        latestLabel: latest >= 0.5 ? 'RUNNING' : 'OFF',
        count,
      };
    }

    const suffix = sensor.unit ? ` ${sensor.unit}` : '';
    return {
      minLabel: `${formatNumericStat(min)}${suffix}`,
      avgLabel: `${formatNumericStat(avg)}${suffix}`,
      maxLabel: `${formatNumericStat(max)}${suffix}`,
      latestLabel: `${formatNumericStat(latest)}${suffix}`,
      count,
    };
  }, [mergedPoints, isBinary, sensor.unit]);

  const referenceSegments = useMemo(() => {
    if (isBinary || !Array.isArray(sensor.gauge_config?.segments)) return [];
    return [...sensor.gauge_config.segments].sort((a, b) => a.from - b.from).slice(1);
  }, [isBinary, sensor.gauge_config]);

  const chartColor = useMemo(() => {
    if (isBinary) return BINARY_COLOR;
    const latestNumeric =
      live && typeof live.value === 'number' && Number.isFinite(live.value)
        ? live.value
        : mergedPoints.length > 0
          ? mergedPoints[mergedPoints.length - 1].value
          : sensor.last_value;
    if (sensor.gauge_config && latestNumeric !== null && Number.isFinite(latestNumeric)) {
      return getSegmentColor(latestNumeric, sensor.gauge_config);
    }
    return DEFAULT_SENSOR_COLOR;
  }, [isBinary, live, mergedPoints, sensor.gauge_config, sensor.last_value]);

  const formatTime = useCallback(
    (ts: string) => {
      const d = parseApiTimestamp(ts);
      if (!d) return '';
      const r = RANGES[range] ?? RANGES['5m'];
      if (r.seconds <= 60) {
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      }
      if (r.seconds > 86_400) {
        return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit' });
      }
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    },
    [range],
  );

  const liveBinaryState = live ? parseBinaryState(live.value) : null;
  const liveDisplay = isBinary
    ? liveBinaryState
    : live && typeof live.value === 'number' && Number.isFinite(live.value)
      ? `${live.value.toFixed(2)}${sensor.unit ? ` ${sensor.unit}` : ''}`
      : null;

  return (
    <div className="pio-card relative overflow-hidden p-4 sm:p-5">
      {/* Subtle top ambient accent matching sensor color */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-16 opacity-[0.14]"
        style={{
          background: `radial-gradient(ellipse 65% 100% at 15% 0%, ${chartColor}, transparent 75%)`,
        }}
      />

      {/* Chart header */}
      <div className="relative flex flex-wrap items-center justify-between gap-2.5 mb-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            aria-hidden="true"
            className="w-2.5 h-2.5 rounded-full shrink-0"
            style={{
              backgroundColor: chartColor,
              boxShadow: `0 0 10px ${chartColor}`,
            }}
          />
          <h3 className="text-sm font-semibold text-slate-100 truncate">{sensor.name}</h3>
          {liveDisplay && (
            <span
              className="text-xs font-mono font-medium px-2 py-0.5 rounded-full bg-white/[0.05] border border-white/[0.08] shrink-0"
              style={{
                color: isBinary && liveBinaryState !== 'ON' ? '#94a3b8' : chartColor,
              }}
            >
              {liveDisplay}
            </span>
          )}
          {isBinary && (
            <span className="text-[10px] font-mono uppercase tracking-wider text-sky-300/80 bg-sky-500/10 border border-sky-500/20 px-1.5 py-0.5 rounded-full shrink-0">
              relay
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <div
            className="pio-panel inline-flex items-center gap-0.5 p-0.5 flex-wrap"
            role="group"
            aria-label="Time range"
          >
            {Object.entries(RANGES).map(([key, { label }]) => {
              const active = range === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setRange(key)}
                  className={`px-2 py-1 text-[11px] font-mono rounded-lg border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                    active
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/35 shadow-[0_0_12px_-4px_rgba(16,185,129,0.55)]'
                      : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={`Close ${sensor.name} chart`}
              className="p-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.1] border border-white/[0.07] text-slate-400 hover:text-slate-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {/* Min · Avg · Max · Latest telemetry stat pill strip */}
      {stats && (
        <div className="relative pio-panel px-3 py-1.5 mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono">
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-slate-500">Min</span>
            <span className="text-slate-300">{stats.minLabel}</span>
          </div>
          <span className="text-slate-700 select-none" aria-hidden="true">
            ·
          </span>
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-slate-500">
              {isBinary ? 'Duty' : 'Avg'}
            </span>
            <span className="text-slate-200">{stats.avgLabel}</span>
          </div>
          <span className="text-slate-700 select-none" aria-hidden="true">
            ·
          </span>
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-slate-500">Max</span>
            <span className="text-slate-300">{stats.maxLabel}</span>
          </div>
          <span className="text-slate-700 select-none" aria-hidden="true">
            ·
          </span>
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-slate-500">Latest</span>
            <span className="font-semibold" style={{ color: chartColor }}>
              {stats.latestLabel}
            </span>
          </div>
          <span className="ml-auto text-[10px] text-slate-500 hidden sm:inline">
            {stats.count} pts
          </span>
        </div>
      )}

      {/* Chart body */}
      {error && chartData.length === 0 ? (
        <div
          role="alert"
          className="flex flex-col items-center justify-center gap-2.5 text-center px-4"
          style={{ height }}
        >
          <div className="flex items-center gap-1.5 text-sm text-red-300">
            <AlertTriangle size={15} className="text-red-400" aria-hidden="true" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={handleRetry}
            className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
          >
            <RefreshCw size={12} aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : loading && chartData.length === 0 ? (
        <div
          className="pio-panel pio-shimmer flex items-center justify-center"
          style={{ height }}
          role="status"
          aria-label="Loading chart data"
        >
          <div className="w-5 h-5 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
        </div>
      ) : chartData.length === 0 ? (
        <div
          className="pio-panel flex items-center justify-center text-slate-400 text-sm"
          style={{ height }}
        >
          No telemetry recorded for this window
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={height}>
          <AreaChart data={chartData} margin={{ top: 8, right: 8, bottom: 4, left: 4 }}>
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={chartColor} stopOpacity={0.25} />
                <stop offset="100%" stopColor={chartColor} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid
              strokeDasharray="3 3"
              stroke="rgba(148, 163, 184, 0.1)"
              vertical={false}
            />
            <XAxis
              dataKey="timestamp"
              tickFormatter={formatTime}
              tick={{ fontSize: 10, fill: '#94a3b8' }}
              axisLine={{ stroke: 'rgba(148, 163, 184, 0.16)' }}
              tickLine={false}
              minTickGap={24}
            />
            <YAxis
              tick={{ fontSize: 10, fill: '#94a3b8' }}
              axisLine={false}
              tickLine={false}
              width={46}
              domain={computeDomain(chartData, isBinary)}
              allowDataOverflow={false}
              {...(isBinary
                ? {
                    ticks: [0, 1],
                    tickFormatter: (v: number) => (v === 1 ? 'ON' : 'OFF'),
                  }
                : {})}
            />
            <Tooltip
              cursor={{ stroke: 'rgba(148, 163, 184, 0.25)', strokeDasharray: '3 3' }}
              content={
                <GlassTooltip
                  sensorName={sensor.name}
                  unit={sensor.unit}
                  isBinary={isBinary}
                  color={chartColor}
                />
              }
            />
            {referenceSegments.map((seg, i) => (
              <ReferenceLine
                key={`${seg.from}-${i}`}
                y={seg.from}
                stroke={seg.color}
                strokeDasharray="4 4"
                strokeOpacity={0.38}
              />
            ))}
            <Area
              type={isBinary ? 'stepAfter' : 'monotone'}
              dataKey="value"
              stroke={chartColor}
              strokeWidth={2}
              fill={`url(#${gradientId})`}
              fillOpacity={1}
              dot={false}
              activeDot={{
                r: 4,
                fill: chartColor,
                stroke: '#050910',
                strokeWidth: 2,
              }}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
