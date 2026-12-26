import { useState, useEffect, useMemo, useRef, useId, useCallback } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import {
  ResponsiveContainer,
  ComposedChart,
  LineChart,
  Line,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from 'recharts';
import { api } from '../hooks/useApi';
import { toast } from '../stores/toastStore';
import type { Sensor, TelemetryPoint, AnalyticsHistorySensorMeta } from '../types';
import { parseApiTimestamp, formatLocalDateTime } from '../utils/time';
import {
  History,
  Download,
  X,
  ChevronDown,
  Loader2,
  AlertTriangle,
  Layers,
  Search,
  BarChart3,
} from 'lucide-react';

const COLORS = [
  '#34d399',
  '#38bdf8',
  '#f59e0b',
  '#f43f5e',
  '#a78bfa',
  '#ec4899',
  '#22d3ee',
  '#fb923c',
];

const DAY_MS = 86_400_000;

const PRESETS: Record<string, { shortLabel: string; label: string; ms: number; resolution: string }> =
  {
    '1h': { shortLabel: '1h', label: '1 hour', ms: 3_600_000, resolution: 'minute' },
    '6h': { shortLabel: '6h', label: '6 hours', ms: 21_600_000, resolution: 'minute' },
    '24h': { shortLabel: '24h', label: '24 hours', ms: DAY_MS, resolution: 'hour' },
    '7d': { shortLabel: '7d', label: '7 days', ms: 7 * DAY_MS, resolution: 'hour' },
    '30d': { shortLabel: '30d', label: '30 days', ms: 30 * DAY_MS, resolution: 'day' },
    '90d': { shortLabel: '90d', label: '90 days', ms: 90 * DAY_MS, resolution: 'day' },
  };

interface MergedRow {
  timestamp: string;
  [key: string]: number | string | [number, number] | null | undefined;
}

interface SensorStatSummary {
  id: string;
  name: string;
  unit: string;
  color: string;
  min: number;
  avg: number;
  max: number;
  latest: number;
  count: number;
}

interface TooltipEntry {
  name?: string | number;
  value?: number | string | ReadonlyArray<number | string>;
  color?: string;
  stroke?: string;
  dataKey?: string | number;
}

interface HistoryTooltipProps {
  active?: boolean;
  label?: string | number;
  payload?: ReadonlyArray<TooltipEntry>;
  colorByKey?: Record<string, string>;
}

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

function formatMetric(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Number.isInteger(value)) return value.toLocaleString();
  const abs = Math.abs(value);
  if (abs >= 100) return value.toFixed(1);
  return Number(value.toFixed(2)).toString();
}

function HistoryTooltip({ active, label, payload, colorByKey }: HistoryTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;

  const formattedTime =
    label !== undefined ? formatLocalDateTime(String(label)) || String(label) : '';

  return (
    <div className="rounded-xl bg-[#070d16]/95 backdrop-blur-xl border border-white/[0.12] shadow-[0_16px_48px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.06)] px-3.5 py-2.5 text-xs min-w-[190px]">
      {formattedTime && (
        <div className="font-mono text-[11px] text-slate-400 pb-2 mb-2 border-b border-white/[0.07]">
          {formattedTime}
        </div>
      )}
      <div className="space-y-1.5">
        {payload.map((entry, idx) => {
          const val = entry.value;
          const isRange = Array.isArray(val) && val.length === 2;
          const formattedValue = isRange
            ? `${formatMetric(Number(val[0]))} – ${formatMetric(Number(val[1]))}`
            : typeof val === 'number'
              ? formatMetric(val)
              : String(val ?? '—');
          const keyStr = entry.dataKey !== undefined ? String(entry.dataKey) : '';
          const mappedColor = keyStr ? colorByKey?.[keyStr] : undefined;
          const rawColor =
            entry.stroke && entry.stroke !== 'none'
              ? entry.stroke
              : entry.color && !entry.color.startsWith('url(')
                ? entry.color
                : undefined;
          const swatch = mappedColor || rawColor || '#94a3b8';

          return (
            <div key={`${String(entry.dataKey ?? idx)}-${idx}`} className="flex items-center justify-between gap-4">
              <span className="inline-flex items-center gap-2 text-slate-300 truncate max-w-[190px]">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: swatch }}
                  aria-hidden="true"
                />
                <span className="truncate">{String(entry.name ?? '')}</span>
              </span>
              <span className="font-mono font-semibold text-slate-100 shrink-0">
                {formattedValue}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function HistoryPage() {
  const fromInputId = useId();
  const toInputId = useId();
  const selectorRef = useRef<HTMLDivElement>(null);

  const [searchParams] = useSearchParams();
  const location = useLocation();
  const sensorQueryParam = searchParams.get('sensor')?.trim() || '';

  const [allSensors, setAllSensors] = useState<Sensor[]>([]);
  const [sensorsError, setSensorsError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    sensorQueryParam ? [sensorQueryParam] : [],
  );
  const [preset, setPreset] = useState<string>('24h');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [useCustom, setUseCustom] = useState(false);

  const [chartData, setChartData] = useState<MergedRow[]>([]);
  const [sensorMeta, setSensorMeta] = useState<Record<string, { name: string; unit: string }>>({});
  const [loading, setLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [showBands, setShowBands] = useState(false);
  const [selectorOpen, setSelectorOpen] = useState(false);
  const [sensorFilter, setSensorFilter] = useState('');

  // Respond to deep-link navigation (?sensor=<id>) from Cmd+K Command Palette even while already on /history.
  const lastNavKeyRef = useRef(location.key);
  const lastSensorParamRef = useRef(sensorQueryParam);

  useEffect(() => {
    const paramChanged = sensorQueryParam !== lastSensorParamRef.current;
    const navChanged = location.key !== lastNavKeyRef.current;
    if (sensorQueryParam && (paramChanged || navChanged)) {
      lastNavKeyRef.current = location.key;
      lastSensorParamRef.current = sensorQueryParam;
      setSelectedIds([sensorQueryParam]);
    } else if (!sensorQueryParam && paramChanged) {
      lastNavKeyRef.current = location.key;
      lastSensorParamRef.current = '';
    }
  }, [sensorQueryParam, location.key]);

  useEffect(() => {
    const controller = new AbortController();
    api.sensors
      .list(controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) {
          setAllSensors(list);
          setSensorsError(null);
        }
      })
      .catch((err) => {
        if (!isAbortError(err)) {
          setSensorsError(getErrorMessage(err, 'Failed to load sensor list.'));
        }
      });
    return () => {
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (!selectorOpen) {
      setSensorFilter('');
      return;
    }

    const handleMouseDown = (event: MouseEvent) => {
      if (selectorRef.current && !selectorRef.current.contains(event.target as Node)) {
        setSelectorOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelectorOpen(false);
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [selectorOpen]);

  const sensorLookup = useMemo(() => {
    const map = new Map<string, Sensor>();
    for (const s of allSensors) {
      map.set(s.id, s);
    }
    return map;
  }, [allSensors]);

  const filteredSensors = useMemo(() => {
    const q = sensorFilter.trim().toLowerCase();
    if (!q) return allSensors;
    return allSensors.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.unit.toLowerCase().includes(q),
    );
  }, [allSensors, sensorFilter]);

  const getSensorInfo = useCallback(
    (id: string): { name: string; unit: string } => {
      const fromMeta = sensorMeta[id];
      if (fromMeta) return fromMeta;
      const fromList = sensorLookup.get(id);
      if (fromList) return { name: fromList.name, unit: fromList.unit || '' };
      return { name: id, unit: '' };
    },
    [sensorMeta, sensorLookup],
  );

  const formatSeriesName = (id: string): string => {
    const info = getSensorInfo(id);
    return info.unit ? `${info.name} (${info.unit})` : info.name;
  };

  const customRangeState = useMemo(() => {
    if (!useCustom) {
      return {
        valid: true,
        ready: true,
        error: null as string | null,
        fromDate: null as Date | null,
        toDate: null as Date | null,
      };
    }
    if (!customFrom.trim()) {
      return {
        valid: true,
        ready: false,
        error: null as string | null,
        fromDate: null as Date | null,
        toDate: null as Date | null,
      };
    }
    const fromDate = new Date(customFrom);
    if (Number.isNaN(fromDate.getTime())) {
      return {
        valid: false,
        ready: false,
        error: 'Invalid "From" date/time.',
        fromDate: null,
        toDate: null,
      };
    }
    let toDate: Date | null = null;
    if (customTo.trim()) {
      toDate = new Date(customTo);
      if (Number.isNaN(toDate.getTime())) {
        return {
          valid: false,
          ready: false,
          error: 'Invalid "To" date/time.',
          fromDate: null,
          toDate: null,
        };
      }
      if (fromDate.getTime() > toDate.getTime()) {
        return {
          valid: false,
          ready: false,
          error: '"From" date must be earlier than or equal to "To" date.',
          fromDate: null,
          toDate: null,
        };
      }
    }
    return { valid: true, ready: true, error: null as string | null, fromDate, toDate };
  }, [useCustom, customFrom, customTo]);

  useEffect(() => {
    if (selectedIds.length === 0) {
      setChartData([]);
      setHistoryError(null);
      setLoading(false);
      return;
    }

    if (useCustom && !customRangeState.ready) {
      setChartData([]);
      setHistoryError(customRangeState.error);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setHistoryError(null);

    const run = async () => {
      try {
        const params: Record<string, string> = { sensors: selectedIds.join(',') };
        if (useCustom && customRangeState.fromDate) {
          params.from = customRangeState.fromDate.toISOString();
          if (customRangeState.toDate) {
            params.to = customRangeState.toDate.toISOString();
          }
          const endMs = customRangeState.toDate ? customRangeState.toDate.getTime() : Date.now();
          const span = Math.max(0, endMs - customRangeState.fromDate.getTime());
          params.resolution = span > 7 * DAY_MS ? 'day' : span > DAY_MS ? 'hour' : 'minute';
        } else {
          const activePreset = PRESETS[preset] ?? PRESETS['24h'];
          params.from = new Date(Date.now() - activePreset.ms).toISOString();
          params.resolution = activePreset.resolution;
        }

        const result = await api.analytics.history(params, controller.signal);
        if (controller.signal.aborted) return;

        const telemetry: TelemetryPoint[] = result.telemetry || [];
        const sensors: AnalyticsHistorySensorMeta[] = result.sensors || [];

        const meta: Record<string, { name: string; unit: string }> = {};
        for (const s of sensors) {
          meta[s.id] = { name: s.name, unit: s.unit || '' };
        }
        setSensorMeta(meta);

        const byTs = new Map<string, MergedRow>();
        for (const point of telemetry) {
          if (!point.timestamp || !point.sensor_id) continue;
          const ts = point.timestamp;
          let row = byTs.get(ts);
          if (!row) {
            row = { timestamp: ts };
            byTs.set(ts, row);
          }
          const sid = point.sensor_id;
          row[`${sid}_val`] = point.value;
          if (point.value_min != null) row[`${sid}_min`] = point.value_min;
          if (point.value_max != null) row[`${sid}_max`] = point.value_max;
          if (point.value_min != null && point.value_max != null) {
            row[`${sid}_range`] = [point.value_min, point.value_max];
          }
        }

        const sorted = Array.from(byTs.values()).sort((a, b) => {
          const aMs = parseApiTimestamp(a.timestamp)?.getTime();
          const bMs = parseApiTimestamp(b.timestamp)?.getTime();
          if (aMs !== undefined && bMs !== undefined) return aMs - bMs;
          return a.timestamp.localeCompare(b.timestamp);
        });
        setChartData(sorted);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        setChartData([]);
        setHistoryError(getErrorMessage(err, 'Failed to load historical telemetry.'));
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    void run();
    return () => {
      controller.abort();
    };
  }, [selectedIds, preset, useCustom, customRangeState]);

  const sensorStats = useMemo<SensorStatSummary[]>(() => {
    if (selectedIds.length === 0 || chartData.length === 0) return [];
    const summaries: SensorStatSummary[] = [];

    selectedIds.forEach((id, idx) => {
      let count = 0;
      let sum = 0;
      let min = Infinity;
      let max = -Infinity;
      let latest = 0;

      const valKey = `${id}_val`;
      for (const row of chartData) {
        const raw = row[valKey];
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          count += 1;
          sum += raw;
          if (raw < min) min = raw;
          if (raw > max) max = raw;
          latest = raw;
        }
      }

      if (count > 0) {
        const info = getSensorInfo(id);
        summaries.push({
          id,
          name: info.name,
          unit: info.unit,
          color: COLORS[idx % COLORS.length],
          min,
          avg: sum / count,
          max,
          latest,
          count,
        });
      }
    });

    return summaries;
  }, [selectedIds, chartData, getSensorInfo]);

  const toggleSensor = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleExport = async () => {
    if (exporting || selectedIds.length === 0) return;
    if (useCustom && (!customRangeState.valid || !customRangeState.ready)) {
      const msg = customRangeState.error || 'Select a valid custom date range before exporting.';
      setExportError(msg);
      toast.error('Export unavailable', msg);
      return;
    }

    setExporting(true);
    setExportError(null);
    try {
      const exportParams: { sensor_ids: string[]; from?: string; to?: string } = {
        sensor_ids: selectedIds,
      };
      if (useCustom && customRangeState.fromDate) {
        exportParams.from = customRangeState.fromDate.toISOString();
        if (customRangeState.toDate) {
          exportParams.to = customRangeState.toDate.toISOString();
        }
      } else {
        const activePreset = PRESETS[preset] ?? PRESETS['24h'];
        exportParams.from = new Date(Date.now() - activePreset.ms).toISOString();
      }

      const job = await api.exports.create({ type: 'telemetry_csv', params: exportParams });
      if (job.status === 'failed') {
        throw new Error(job.error || 'CSV export failed.');
      }
      if (job.status !== 'completed' || !job.id) {
        throw new Error('Export job did not complete.');
      }

      const link = document.createElement('a');
      link.href = api.exports.fileUrl(job.id);
      link.download = `telemetry-${job.id}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      toast.success(
        'CSV export ready',
        `Downloading telemetry for ${selectedIds.length} sensor${selectedIds.length === 1 ? '' : 's'}.`,
      );
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to export CSV.');
      setExportError(msg);
      toast.error('CSV export failed', msg);
    } finally {
      setExporting(false);
    }
  };

  const effectiveSpanMs = useMemo(() => {
    if (chartData.length >= 2) {
      const firstMs = parseApiTimestamp(chartData[0].timestamp)?.getTime();
      const lastMs = parseApiTimestamp(chartData[chartData.length - 1].timestamp)?.getTime();
      if (firstMs !== undefined && lastMs !== undefined && lastMs > firstMs) {
        return lastMs - firstMs;
      }
    }
    if (useCustom && customRangeState.fromDate) {
      const endMs = customRangeState.toDate ? customRangeState.toDate.getTime() : Date.now();
      return Math.max(0, endMs - customRangeState.fromDate.getTime());
    }
    return (PRESETS[preset] ?? PRESETS['24h']).ms;
  }, [chartData, useCustom, customRangeState, preset]);

  const activeResolutionLabel = useMemo(() => {
    if (useCustom && customRangeState.fromDate) {
      const endMs = customRangeState.toDate ? customRangeState.toDate.getTime() : Date.now();
      const span = Math.max(0, endMs - customRangeState.fromDate.getTime());
      return span > 7 * DAY_MS ? 'daily' : span > DAY_MS ? 'hourly' : 'minute';
    }
    const res = (PRESETS[preset] ?? PRESETS['24h']).resolution;
    return res === 'day' ? 'daily' : res === 'hour' ? 'hourly' : 'minute';
  }, [useCustom, customRangeState, preset]);

  const formatTime = (ts: string) => {
    const parsed = parseApiTimestamp(ts);
    if (!parsed) return ts;
    if (effectiveSpanMs > 14 * DAY_MS) {
      return parsed.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    }
    if (effectiveSpanMs > DAY_MS) {
      return parsed.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
    return parsed.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  };

  const seriesColorMap = useMemo(() => {
    const map: Record<string, string> = {};
    selectedIds.forEach((id, i) => {
      const color = COLORS[i % COLORS.length];
      map[`${id}_val`] = color;
      map[`${id}_range`] = color;
    });
    return map;
  }, [selectedIds]);

  const exportDisabled =
    exporting ||
    selectedIds.length === 0 ||
    (useCustom && (!customRangeState.valid || !customRangeState.ready));

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="flex items-center justify-center w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500/20 to-cyan-500/15 border border-emerald-400/25 shadow-[0_0_24px_-6px_rgba(16,185,129,0.45)] shrink-0 mt-0.5">
            <History className="w-5 h-5 text-emerald-300" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-semibold text-slate-50 tracking-tight">
                Historical Analysis
              </h2>
              {selectedIds.length > 0 && (
                <span className="pio-badge font-mono text-[11px] bg-emerald-500/10 border-emerald-500/25 text-emerald-300">
                  {selectedIds.length} series
                </span>
              )}
              {chartData.length > 0 && !loading && (
                <span className="pio-badge font-mono text-[11px] bg-white/[0.04] border-white/[0.09] text-slate-300">
                  {chartData.length.toLocaleString()} samples · {activeResolutionLabel}
                </span>
              )}
            </div>
            <p className="text-sm text-slate-400 mt-1 max-w-2xl">
              Multi-sensor time-series inspection with min/max variance bands, summary statistics,
              and CSV dataset export.
            </p>
          </div>
        </div>
      </div>

      {sensorsError && (
        <div
          role="alert"
          className="flex items-center gap-2.5 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200 backdrop-blur-md"
        >
          <AlertTriangle size={16} className="shrink-0 text-red-400" aria-hidden="true" />
          <span>{sensorsError}</span>
        </div>
      )}

      {exportError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2.5 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200 backdrop-blur-md"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle size={16} className="shrink-0 text-red-400" aria-hidden="true" />
            <span>{exportError}</span>
          </div>
          <button
            type="button"
            onClick={() => setExportError(null)}
            aria-label="Dismiss export error"
            className="p-1 rounded-lg text-red-300 hover:text-red-100 hover:bg-red-500/15 transition-colors"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Control Bar */}
      <div className="pio-card p-4 sm:p-5 space-y-4">
        {/* Sensor Selector */}
        <div ref={selectorRef}>
          <div className="flex items-center justify-between gap-2 mb-2">
            <span className="text-[11px] font-mono text-slate-400 uppercase tracking-[0.14em]">
              Telemetry Series
            </span>
            {selectedIds.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="text-[11px] font-mono text-slate-400 hover:text-slate-200 transition-colors"
              >
                Clear all ({selectedIds.length})
              </button>
            )}
          </div>

          <div className="relative">
            <button
              type="button"
              aria-expanded={selectorOpen}
              aria-haspopup="listbox"
              onClick={() => setSelectorOpen((open) => !open)}
              className="pio-input w-full flex items-center justify-between px-3.5 py-2.5 text-sm text-slate-200 hover:border-white/[0.18]"
            >
              <span className="truncate">
                {selectedIds.length === 0
                  ? 'Select sensors or actuators to compare...'
                  : `${selectedIds.length} sensor${selectedIds.length === 1 ? '' : 's'} selected`}
              </span>
              <ChevronDown
                size={15}
                className={`text-slate-400 transition-transform duration-200 shrink-0 ${
                  selectorOpen ? 'rotate-180' : ''
                }`}
                aria-hidden="true"
              />
            </button>

            {selectorOpen && (
              <div
                role="listbox"
                aria-multiselectable="true"
                className="absolute z-30 mt-2 w-full rounded-2xl bg-[#0a111b]/98 backdrop-blur-xl border border-white/[0.12] shadow-[0_20px_64px_rgba(0,0,0,0.7)] overflow-hidden"
              >
                {allSensors.length > 5 && (
                  <div className="flex items-center gap-2 px-3 py-2.5 border-b border-white/[0.07] bg-black/25">
                    <Search size={13} className="text-slate-500 shrink-0" aria-hidden="true" />
                    <input
                      type="text"
                      value={sensorFilter}
                      onChange={(e) => setSensorFilter(e.target.value)}
                      placeholder="Filter sensors..."
                      aria-label="Filter sensors"
                      className="flex-1 bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
                    />
                    {sensorFilter && (
                      <button
                        type="button"
                        onClick={() => setSensorFilter('')}
                        aria-label="Clear filter"
                        className="text-slate-500 hover:text-slate-200"
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}

                <div className="max-h-64 overflow-y-auto scrollbar-thin py-1">
                  {filteredSensors.map((s) => {
                    const selIdx = selectedIds.indexOf(s.id);
                    const isSelected = selIdx !== -1;
                    const seriesColor = isSelected ? COLORS[selIdx % COLORS.length] : undefined;

                    return (
                      <label
                        key={s.id}
                        className={`flex items-center gap-2.5 px-3.5 py-2.5 cursor-pointer transition-colors ${
                          isSelected ? 'bg-emerald-500/[0.08]' : 'hover:bg-white/[0.04]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSensor(s.id)}
                          className="rounded border-slate-600 bg-black/40 text-emerald-500 focus:ring-emerald-500"
                        />
                        {seriesColor && (
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{
                              backgroundColor: seriesColor,
                              boxShadow: `0 0 8px ${seriesColor}`,
                            }}
                            aria-hidden="true"
                          />
                        )}
                        <span className="text-sm text-slate-200 truncate">{s.name}</span>
                        {s.type === 'actuator' && (
                          <span className="pio-badge text-[10px] px-1.5 py-0 bg-cyan-500/10 border-cyan-500/25 text-cyan-300">
                            actuator
                          </span>
                        )}
                        <span className="text-xs font-mono text-slate-500 ml-auto shrink-0">
                          {s.unit || (s.type === 'actuator' ? 'ON/OFF' : '')}
                        </span>
                      </label>
                    );
                  })}
                  {filteredSensors.length === 0 && (
                    <div className="px-3 py-6 text-xs text-slate-500 text-center">
                      {allSensors.length === 0 ? 'No sensors found' : 'No matching sensors'}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Selected Sensor Chips */}
          {selectedIds.length > 0 && (
            <div className="flex flex-wrap gap-2 mt-3">
              {selectedIds.map((id, i) => {
                const info = getSensorInfo(id);
                const color = COLORS[i % COLORS.length];
                return (
                  <span
                    key={id}
                    className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-xs font-medium border transition-colors"
                    style={{
                      backgroundColor: `${color}16`,
                      borderColor: `${color}45`,
                      color,
                    }}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: color, boxShadow: `0 0 8px ${color}` }}
                      aria-hidden="true"
                    />
                    <span>{info.name}</span>
                    {info.unit && <span className="font-mono text-[10px] opacity-80">{info.unit}</span>}
                    <button
                      type="button"
                      onClick={() => toggleSensor(id)}
                      aria-label={`Remove ${info.name}`}
                      className="ml-0.5 p-0.5 rounded-full hover:bg-white/10 transition-colors"
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </div>

        {/* Time Range + Bands + Export Row */}
        <div className="flex flex-wrap items-end justify-between gap-4 pt-2 border-t border-white/[0.06]">
          <div className="space-y-2">
            <span className="text-[11px] font-mono text-slate-400 uppercase tracking-[0.14em] block">
              Time Window
            </span>
            <div className="pio-panel p-1 inline-flex flex-wrap items-center gap-1">
              {Object.entries(PRESETS).map(([key, { shortLabel, label }]) => {
                const active = !useCustom && preset === key;
                return (
                  <button
                    key={key}
                    type="button"
                    title={label}
                    aria-pressed={active}
                    onClick={() => {
                      setPreset(key);
                      setUseCustom(false);
                    }}
                    className={`px-3 py-1.5 text-xs font-mono font-medium rounded-lg transition-all ${
                      active
                        ? 'bg-gradient-to-b from-emerald-500 to-emerald-600 text-white shadow-[0_0_14px_-4px_rgba(16,185,129,0.7)]'
                        : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.05]'
                    }`}
                  >
                    {shortLabel}
                  </button>
                );
              })}
              <button
                type="button"
                aria-pressed={useCustom}
                onClick={() => setUseCustom(true)}
                className={`px-3 py-1.5 text-xs font-mono font-medium rounded-lg transition-all ${
                  useCustom
                    ? 'bg-gradient-to-b from-emerald-500 to-emerald-600 text-white shadow-[0_0_14px_-4px_rgba(16,185,129,0.7)]'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.05]'
                }`}
              >
                Custom
              </button>
            </div>
          </div>

          {useCustom && (
            <div className="flex flex-wrap gap-2.5">
              <div>
                <label
                  htmlFor={fromInputId}
                  className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block mb-1"
                >
                  From
                </label>
                <input
                  id={fromInputId}
                  type="datetime-local"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="pio-input px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label
                  htmlFor={toInputId}
                  className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block mb-1"
                >
                  To
                </label>
                <input
                  id={toInputId}
                  type="datetime-local"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="pio-input px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5 ml-auto">
            <button
              type="button"
              aria-pressed={showBands}
              onClick={() => setShowBands((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 ${
                showBands
                  ? 'bg-emerald-500/15 border-emerald-400/45 text-emerald-200 shadow-[0_0_16px_-6px_rgba(16,185,129,0.5)]'
                  : 'bg-white/[0.04] border-white/[0.09] text-slate-400 hover:text-slate-200 hover:border-white/[0.16]'
              }`}
            >
              <Layers size={13} aria-hidden="true" />
              Min/Max Bands
            </button>

            <button
              type="button"
              onClick={() => void handleExport()}
              disabled={exportDisabled}
              className="pio-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs"
            >
              {exporting ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <Download size={13} aria-hidden="true" />
              )}
              {exporting ? 'Exporting...' : 'Export CSV'}
            </button>
          </div>
        </div>
      </div>

      {historyError && (
        <div
          role="alert"
          className="flex items-center gap-2.5 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200 backdrop-blur-md"
        >
          <AlertTriangle size={16} className="shrink-0 text-red-400" aria-hidden="true" />
          <span>{historyError}</span>
        </div>
      )}

      {/* Per-Sensor Analytics Summary Stat Cards */}
      {loading && selectedIds.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {selectedIds.slice(0, 4).map((id) => (
            <div key={id} className="pio-panel p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="h-3.5 w-28 rounded pio-shimmer" />
                <div className="h-3.5 w-14 rounded pio-shimmer" />
              </div>
              <div className="grid grid-cols-4 gap-2">
                {[0, 1, 2, 3].map((k) => (
                  <div key={k} className="h-9 rounded-lg pio-shimmer" />
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        sensorStats.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {sensorStats.map((stat) => (
              <div
                key={stat.id}
                className="pio-panel relative overflow-hidden p-4 bg-[#09101a]/80 border-white/[0.08]"
              >
                {/* Colored Series Accent Bar */}
                <div
                  aria-hidden="true"
                  className="absolute inset-x-0 top-0 h-[2px]"
                  style={{
                    backgroundColor: stat.color,
                    boxShadow: `0 0 12px ${stat.color}`,
                  }}
                />

                <div className="flex items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: stat.color }}
                      aria-hidden="true"
                    />
                    <span className="text-xs font-semibold text-slate-100 truncate">
                      {stat.name}
                    </span>
                    {stat.unit && (
                      <span className="text-[10px] font-mono text-slate-500 shrink-0">
                        {stat.unit}
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] font-mono text-slate-500 shrink-0">
                    {stat.count.toLocaleString()} pts
                  </span>
                </div>

                <div className="grid grid-cols-4 gap-2 font-mono">
                  <div className="rounded-lg bg-black/30 border border-white/[0.05] px-2 py-1.5">
                    <div className="text-[9px] uppercase tracking-wider text-slate-500">Min</div>
                    <div className="text-xs font-semibold text-slate-300 mt-0.5 truncate">
                      {formatMetric(stat.min)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-black/30 border border-white/[0.05] px-2 py-1.5">
                    <div className="text-[9px] uppercase tracking-wider text-slate-500">Avg</div>
                    <div className="text-xs font-semibold text-slate-200 mt-0.5 truncate">
                      {formatMetric(stat.avg)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-black/30 border border-white/[0.05] px-2 py-1.5">
                    <div className="text-[9px] uppercase tracking-wider text-slate-500">Max</div>
                    <div className="text-xs font-semibold text-slate-300 mt-0.5 truncate">
                      {formatMetric(stat.max)}
                    </div>
                  </div>
                  <div
                    className="rounded-lg border px-2 py-1.5"
                    style={{
                      backgroundColor: `${stat.color}12`,
                      borderColor: `${stat.color}30`,
                    }}
                  >
                    <div className="text-[9px] uppercase tracking-wider text-slate-400">Latest</div>
                    <div
                      className="text-xs font-semibold mt-0.5 truncate"
                      style={{ color: stat.color }}
                    >
                      {formatMetric(stat.latest)}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )
      )}

      {/* Chart Container */}
      {loading ? (
        <div className="pio-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="h-4 w-44 rounded pio-shimmer" />
            <div className="h-4 w-24 rounded pio-shimmer" />
          </div>
          <div className="h-[380px] w-full rounded-xl pio-shimmer" />
        </div>
      ) : chartData.length === 0 ? (
        <div className="pio-card flex flex-col items-center justify-center py-20 px-6 text-center">
          <div className="flex items-center justify-center w-14 h-14 rounded-2xl bg-white/[0.04] border border-white/[0.08] mb-4">
            <BarChart3 className="w-7 h-7 text-slate-500" aria-hidden="true" />
          </div>
          <p className="text-slate-200 font-medium">
            {selectedIds.length === 0
              ? 'Select sensors to plot telemetry trends'
              : useCustom && !customFrom
                ? 'Choose a start date to inspect custom range'
                : 'No telemetry recorded for this range'}
          </p>
          <p className="text-xs text-slate-500 mt-1.5 max-w-md">
            {selectedIds.length === 0
              ? 'Pick one or more sensors from the selector above or click a quick sensor below.'
              : 'Try widening the time window or choosing a different sensor.'}
          </p>

          {selectedIds.length === 0 && allSensors.length > 0 && (
            <div className="flex flex-wrap items-center justify-center gap-2 mt-5 max-w-xl">
              {allSensors.slice(0, 6).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => toggleSensor(s.id)}
                  className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                  {s.name}
                  {s.unit && <span className="font-mono text-[10px] text-slate-500">{s.unit}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="pio-card p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4 pb-3 border-b border-white/[0.06]">
            <div className="flex items-center gap-2 text-xs text-slate-300 font-medium">
              <BarChart3 size={14} className="text-emerald-400" aria-hidden="true" />
              <span>Multi-Sensor Telemetry Plot</span>
              {showBands && (
                <span className="pio-badge text-[10px] font-mono bg-emerald-500/12 border-emerald-500/25 text-emerald-300">
                  Min–Max Band Overlay
                </span>
              )}
            </div>
            <span className="text-[11px] font-mono text-slate-500">
              {chartData.length.toLocaleString()} timestamps · {activeResolutionLabel} aggregation
            </span>
          </div>

          <ResponsiveContainer width="100%" height={420}>
            {showBands ? (
              <ComposedChart data={chartData} margin={{ top: 8, right: 24, bottom: 8, left: 4 }}>
                <defs>
                  {selectedIds.map((id, i) => {
                    const color = COLORS[i % COLORS.length];
                    return (
                      <linearGradient
                        key={`${id}-band-grad`}
                        id={`pio-band-grad-${i}`}
                        x1="0"
                        y1="0"
                        x2="0"
                        y2="1"
                      >
                        <stop offset="0%" stopColor={color} stopOpacity={0.32} />
                        <stop offset="100%" stopColor={color} stopOpacity={0.04} />
                      </linearGradient>
                    );
                  })}
                </defs>
                <CartesianGrid strokeDasharray="3 4" stroke="rgba(148, 163, 184, 0.09)" />
                <XAxis
                  dataKey="timestamp"
                  tickFormatter={formatTime}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={{ stroke: 'rgba(148, 163, 184, 0.16)' }}
                  tickLine={{ stroke: 'rgba(148, 163, 184, 0.16)' }}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={{ stroke: 'rgba(148, 163, 184, 0.16)' }}
                  tickLine={{ stroke: 'rgba(148, 163, 184, 0.16)' }}
                />
                <Tooltip content={<HistoryTooltip colorByKey={seriesColorMap} />} />
                <Legend
                  wrapperStyle={{
                    paddingTop: '12px',
                    fontSize: '12px',
                    color: '#cbd5e1',
                  }}
                />
                {selectedIds.map((id, i) => {
                  const info = getSensorInfo(id);
                  return (
                    <Area
                      key={`${id}-band`}
                      type="monotone"
                      dataKey={`${id}_range`}
                      name={`${info.name} (min–max)`}
                      stroke="none"
                      fill={`url(#pio-band-grad-${i})`}
                      legendType="none"
                      connectNulls
                      isAnimationActive={false}
                    />
                  );
                })}
                {selectedIds.map((id, i) => (
                  <Line
                    key={`${id}-line`}
                    type="monotone"
                    dataKey={`${id}_val`}
                    name={formatSeriesName(id)}
                    stroke={COLORS[i % COLORS.length]}
                    strokeWidth={2.25}
                    dot={false}
                    activeDot={{ r: 4.5, strokeWidth: 2, stroke: '#050910' }}
                    isAnimationActive={false}
                  />
                ))}
              </ComposedChart>
            ) : (
              <LineChart data={chartData} margin={{ top: 8, right: 24, bottom: 8, left: 4 }}>
                <CartesianGrid strokeDasharray="3 4" stroke="rgba(148, 163, 184, 0.09)" />
                <XAxis
                  dataKey="timestamp"
                  tickFormatter={formatTime}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={{ stroke: 'rgba(148, 163, 184, 0.16)' }}
                  tickLine={{ stroke: 'rgba(148, 163, 184, 0.16)' }}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={{ stroke: 'rgba(148, 163, 184, 0.16)' }}
                  tickLine={{ stroke: 'rgba(148, 163, 184, 0.16)' }}
                />
                <Tooltip content={<HistoryTooltip colorByKey={seriesColorMap} />} />
                <Legend
                  wrapperStyle={{
                    paddingTop: '12px',
                    fontSize: '12px',
                    color: '#cbd5e1',
                  }}
                />
                {selectedIds.map((id, i) => (
                  <Line
                    key={id}
                    type="monotone"
                    dataKey={`${id}_val`}
                    name={formatSeriesName(id)}
                    stroke={COLORS[i % COLORS.length]}
                    strokeWidth={2.25}
                    dot={false}
                    activeDot={{ r: 4.5, strokeWidth: 2, stroke: '#050910' }}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
