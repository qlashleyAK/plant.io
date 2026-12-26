import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  FileSpreadsheet,
  Image,
  Layers,
  Loader2,
  RefreshCw,
  Sprout,
  X,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { api } from '../hooks/useApi';
import { toast } from '../stores/toastStore';
import { formatLocalDateTime, parseApiTimestamp, todayLocalYmd } from '../utils/time';
import type { ExportJob, Grow, Sensor } from '../types';

interface ExportTypeMeta {
  label: string;
  shortLabel: string;
  icon: LucideIcon;
  desc: string;
  formatTag: string;
  accentWrap: string;
  accentIcon: string;
  selectedRing: string;
}

const TYPE_CONFIG: Record<ExportJob['type'], ExportTypeMeta> = {
  telemetry_csv: {
    label: 'Telemetry CSV',
    shortLabel: 'Telemetry CSV',
    icon: FileSpreadsheet,
    desc: 'Time-aligned sensor readings with units, event timestamps, and quality flags for time-series modeling.',
    formatTag: 'CSV · Time-Series',
    accentWrap: 'bg-emerald-500/15 border-emerald-500/25',
    accentIcon: 'text-emerald-300',
    selectedRing:
      'border-emerald-400/70 bg-emerald-500/[0.08] ring-1 ring-emerald-400/35 shadow-[0_0_28px_-8px_rgba(16,185,129,0.45)]',
  },
  full_dataset: {
    label: 'Full ML Dataset',
    shortLabel: 'Full ML Dataset',
    icon: Layers,
    desc: 'Combined telemetry streams merged with manual timepoint measurements & observations for ML training.',
    formatTag: 'CSV · Telemetry + Labels',
    accentWrap: 'bg-cyan-500/15 border-cyan-500/25',
    accentIcon: 'text-cyan-300',
    selectedRing:
      'border-cyan-400/70 bg-cyan-500/[0.08] ring-1 ring-cyan-400/35 shadow-[0_0_28px_-8px_rgba(6,182,212,0.45)]',
  },
  media_manifest: {
    label: 'Media Manifest',
    shortLabel: 'Media Manifest',
    icon: Image,
    desc: 'Image & video inventory with S3 keys, camera metadata, dimensions, and SHA-256 integrity hashes.',
    formatTag: 'CSV · S3 Inventory',
    accentWrap: 'bg-violet-500/15 border-violet-500/25',
    accentIcon: 'text-violet-300',
    selectedRing:
      'border-violet-400/70 bg-violet-500/[0.08] ring-1 ring-violet-400/35 shadow-[0_0_28px_-8px_rgba(139,92,246,0.45)]',
  },
};

const POLL_INTERVAL_MS = 3_000;

function localDateBoundaryToIso(ymd: string, boundary: 'start' | 'end'): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt =
    boundary === 'start'
      ? new Date(year, month - 1, day, 0, 0, 0, 0)
      : new Date(year, month - 1, day, 23, 59, 59, 999);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) {
    return null;
  }
  return dt.toISOString();
}

function daysAgoLocalYmd(daysAgo: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() - daysAgo);
  return todayLocalYmd(dt);
}

interface ParsedJobParams {
  from?: string;
  to?: string;
  sensorCount?: number;
}

function parseJobParams(raw: string | null): ParsedJobParams {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    return {
      from: typeof record.from === 'string' && record.from ? record.from : undefined,
      to: typeof record.to === 'string' && record.to ? record.to : undefined,
      sensorCount: Array.isArray(record.sensor_ids) ? record.sensor_ids.length : undefined,
    };
  } catch {
    return {};
  }
}

function formatDuration(startedAt: string | null, completedAt: string | null): string | null {
  const start = parseApiTimestamp(startedAt);
  const end = parseApiTimestamp(completedAt);
  if (!start || !end) return null;
  const diffMs = Math.max(0, end.getTime() - start.getTime());
  if (diffMs < 1_000) return `${diffMs}ms`;
  if (diffMs < 60_000) return `${(diffMs / 1_000).toFixed(1)}s`;
  return `${Math.round(diffMs / 60_000)}m`;
}

export function ExportsPage() {
  const growSelectId = useId();
  const fromDateId = useId();
  const toDateId = useId();

  const [jobs, setJobs] = useState<ExportJob[]>([]);
  const [grows, setGrows] = useState<Grow[]>([]);
  const [sensors, setSensors] = useState<Sensor[]>([]);
  const [exportType, setExportType] = useState<ExportJob['type']>('telemetry_csv');
  const [growId, setGrowId] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [selectedSensorIds, setSelectedSensorIds] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadJobs = useCallback(async (opts?: { silent?: boolean; signal?: AbortSignal }) => {
    if (!opts?.silent) setRefreshing(true);
    try {
      const list = await api.exports.list(opts?.signal);
      setJobs(list);
      if (!opts?.silent) setError(null);
    } catch (err) {
      if (opts?.signal?.aborted) return;
      if (!opts?.silent) {
        setError(err instanceof Error ? err.message : 'Failed to load export history');
      }
    } finally {
      if (!opts?.silent) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    Promise.all([
      api.exports.list(controller.signal),
      api.grows.list(controller.signal).catch(() => [] as Grow[]),
      api.sensors.list(controller.signal).catch(() => [] as Sensor[]),
    ])
      .then(([jobList, growList, sensorList]) => {
        if (controller.signal.aborted) return;
        setJobs(jobList);
        setGrows(growList);
        setSensors(sensorList);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Failed to load exports');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, []);

  const hasActiveJobs = useMemo(
    () => jobs.some((job) => job.status === 'pending' || job.status === 'running'),
    [jobs],
  );

  useEffect(() => {
    if (!hasActiveJobs) return;

    let timer: ReturnType<typeof setInterval> | null = null;
    let activeController: AbortController | null = null;

    const pollOnce = () => {
      activeController?.abort();
      activeController = new AbortController();
      void loadJobs({ silent: true, signal: activeController.signal });
    };

    const start = () => {
      if (timer !== null) return;
      timer = setInterval(pollOnce, POLL_INTERVAL_MS);
    };

    const stop = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        pollOnce();
        start();
      }
    };

    if (!document.hidden) {
      start();
    }

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      stop();
      activeController?.abort();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [hasActiveJobs, loadJobs]);

  const growsById = useMemo(() => {
    const map = new Map<string, Grow>();
    for (const grow of grows) map.set(grow.id, grow);
    return map;
  }, [grows]);

  const dateValidationError = useMemo(() => {
    if (fromDate && toDate && fromDate > toDate) {
      return 'Start date must be on or before end date.';
    }
    return null;
  }, [fromDate, toDate]);

  const toggleSensor = (id: string) => {
    setSelectedSensorIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const applyDatePreset = (days: number | null) => {
    if (days === null) {
      setFromDate('');
      setToDate('');
      return;
    }
    setFromDate(daysAgoLocalYmd(days));
    setToDate(todayLocalYmd());
  };

  const handleExport = async () => {
    if (exporting || dateValidationError) return;
    setExporting(true);
    setError(null);

    const params: Record<string, unknown> = {};
    if (fromDate) {
      const iso = localDateBoundaryToIso(fromDate, 'start');
      if (iso) params.from = iso;
    }
    if (toDate) {
      const iso = localDateBoundaryToIso(toDate, 'end');
      if (iso) params.to = iso;
    }
    if (exportType === 'telemetry_csv' && selectedSensorIds.size > 0) {
      params.sensor_ids = Array.from(selectedSensorIds);
    }

    try {
      const created = await api.exports.create({
        type: exportType,
        grow_id: growId || undefined,
        params: Object.keys(params).length > 0 ? params : undefined,
      });
      const label = TYPE_CONFIG[exportType].label;
      if (created.status === 'completed') {
        const rowsText =
          created.row_count !== null && created.row_count !== undefined
            ? `${created.row_count.toLocaleString()} rows ready to download`
            : 'Export ready to download';
        toast.success(`${label} generated`, rowsText);
      } else {
        toast.info(`${label} queued`, 'Processing in background — history will update automatically.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Export failed';
      setError(msg);
      toast.error('Export failed', msg);
    } finally {
      await loadJobs({ silent: true });
      setExporting(false);
    }
  };

  const renderStatusPill = (status: ExportJob['status']) => {
    switch (status) {
      case 'completed':
        return (
          <span className="pio-badge bg-emerald-500/[0.12] border-emerald-500/30 text-emerald-300 font-mono text-[10px] uppercase tracking-wider shadow-[0_0_12px_-4px_rgba(16,185,129,0.5)]">
            <CheckCircle2 size={11} aria-hidden="true" />
            COMPLETED
          </span>
        );
      case 'failed':
        return (
          <span className="pio-badge bg-red-500/[0.12] border-red-500/30 text-red-300 font-mono text-[10px] uppercase tracking-wider shadow-[0_0_12px_-4px_rgba(239,68,68,0.45)]">
            <XCircle size={11} aria-hidden="true" />
            FAILED
          </span>
        );
      case 'running':
        return (
          <span className="pio-badge bg-amber-500/[0.12] border-amber-500/30 text-amber-300 font-mono text-[10px] uppercase tracking-wider shadow-[0_0_12px_-4px_rgba(245,158,11,0.45)]">
            <Loader2 size={11} className="animate-spin" aria-hidden="true" />
            RUNNING
          </span>
        );
      default:
        return (
          <span className="pio-badge bg-cyan-500/[0.12] border-cyan-500/30 text-cyan-300 font-mono text-[10px] uppercase tracking-wider">
            <Loader2 size={11} className="animate-spin" aria-hidden="true" />
            PENDING
          </span>
        );
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500/20 via-cyan-500/15 to-transparent border border-emerald-400/25 flex items-center justify-center shadow-[0_0_20px_-6px_rgba(16,185,129,0.5)] shrink-0">
            <Database size={18} className="text-emerald-300" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-slate-100 tracking-tight">
              ML Dataset &amp; Telemetry Export Studio
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Generate clean CSV telemetry tables, combined ML datasets, and S3 media manifests.
            </p>
          </div>
        </div>
        <div className="font-mono text-xs text-slate-400 px-3 py-1.5 rounded-xl bg-white/[0.03] border border-white/[0.07]">
          {jobs.length} {jobs.length === 1 ? 'export' : 'exports'} archived
        </div>
      </div>

      {/* Inline Error Alert */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-2xl border border-red-500/30 bg-red-500/[0.08] backdrop-blur-md px-4 py-3 text-sm text-red-200"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle size={16} className="shrink-0 text-red-400" aria-hidden="true" />
            <span className="break-words">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
            className="p-1 rounded-lg text-red-300 hover:text-red-100 hover:bg-red-500/15 shrink-0 transition-colors"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Step 1: 3 Visual Selectable Export Type Cards */}
      <div className="space-y-2.5">
        <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-400 px-0.5">
          1. Select Export Format
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {(Object.entries(TYPE_CONFIG) as Array<[ExportJob['type'], ExportTypeMeta]>).map(
            ([key, meta]) => {
              const Icon = meta.icon;
              const isSelected = exportType === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setExportType(key)}
                  className={`pio-card-interactive relative text-left p-5 flex flex-col justify-between gap-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                    isSelected ? meta.selectedRing : ''
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div
                        className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${meta.accentWrap}`}
                      >
                        <Icon size={18} className={meta.accentIcon} aria-hidden="true" />
                      </div>
                      <span
                        className={`w-5 h-5 rounded-full flex items-center justify-center border transition-all ${
                          isSelected
                            ? 'bg-emerald-500 border-emerald-400 text-white shadow-[0_0_12px_rgba(16,185,129,0.7)]'
                            : 'border-white/[0.14] bg-white/[0.03] text-transparent'
                        }`}
                        aria-hidden="true"
                      >
                        <Check size={12} strokeWidth={2.5} />
                      </span>
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-slate-100">{meta.label}</h2>
                      <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">{meta.desc}</p>
                    </div>
                  </div>
                  <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between text-[11px] font-mono">
                    <span className="text-slate-400">{meta.formatTag}</span>
                    {isSelected && <span className="text-emerald-300 font-medium">Selected</span>}
                  </div>
                </button>
              );
            },
          )}
        </div>
      </div>

      {/* Step 2: Configuration Panel */}
      <div className="pio-card p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/[0.07]">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">2. Configure Scope &amp; Filters</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Narrow your {TYPE_CONFIG[exportType].label.toLowerCase()} by grow, date window, or
              specific telemetry streams.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-500 mr-1 hidden sm:inline">Quick window:</span>
            {[
              { label: '24h', days: 1 },
              { label: '7d', days: 7 },
              { label: '30d', days: 30 },
              { label: 'All time', days: null },
            ].map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => applyDatePreset(preset.days)}
                className="pio-btn-secondary px-2.5 py-1 rounded-lg text-[11px] font-mono"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Grow Scope */}
          <div>
            <label
              htmlFor={growSelectId}
              className="flex items-center gap-1.5 text-xs font-medium text-slate-300 mb-1.5"
            >
              <Sprout size={13} className="text-emerald-400" aria-hidden="true" />
              Grow Scope
            </label>
            <select
              id={growSelectId}
              value={growId}
              onChange={(e) => setGrowId(e.target.value)}
              className="pio-input w-full px-3 py-2 text-sm"
            >
              <option value="">All grows (full archive)</option>
              {grows.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name} ({g.status})
                </option>
              ))}
            </select>
          </div>

          {/* Date Range: From */}
          <div>
            <label
              htmlFor={fromDateId}
              className="flex items-center gap-1.5 text-xs font-medium text-slate-300 mb-1.5"
            >
              <Calendar size={13} className="text-cyan-400" aria-hidden="true" />
              From Date (optional)
            </label>
            <input
              id={fromDateId}
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="pio-input w-full px-3 py-2 text-sm font-mono"
            />
          </div>

          {/* Date Range: To */}
          <div>
            <label
              htmlFor={toDateId}
              className="flex items-center gap-1.5 text-xs font-medium text-slate-300 mb-1.5"
            >
              <Calendar size={13} className="text-cyan-400" aria-hidden="true" />
              To Date (optional)
            </label>
            <input
              id={toDateId}
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="pio-input w-full px-3 py-2 text-sm font-mono"
            />
          </div>
        </div>

        {dateValidationError && (
          <p role="alert" className="text-xs text-red-300 flex items-center gap-1.5">
            <AlertTriangle size={13} className="text-red-400 shrink-0" aria-hidden="true" />
            {dateValidationError}
          </p>
        )}

        {/* Sensor Selector */}
        <div className="pio-panel p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu size={13} className="text-emerald-400" aria-hidden="true" />
              <span className="text-xs font-medium text-slate-200">Sensor Streams</span>
              <span className="font-mono text-[11px] text-slate-400">
                {exportType !== 'telemetry_csv'
                  ? 'All streams included automatically'
                  : selectedSensorIds.size === 0
                    ? `All ${sensors.length} streams`
                    : `${selectedSensorIds.size} of ${sensors.length} selected`}
              </span>
            </div>
            {exportType === 'telemetry_csv' && selectedSensorIds.size > 0 && (
              <button
                type="button"
                onClick={() => setSelectedSensorIds(new Set())}
                className="text-xs text-emerald-300 hover:text-emerald-200 transition-colors"
              >
                Reset to all sensors
              </button>
            )}
          </div>

          {exportType !== 'telemetry_csv' ? (
            <p className="text-xs text-slate-500">
              {exportType === 'full_dataset'
                ? 'Full ML Dataset exports combine every telemetry sensor with all timepoint records in the selected grow and date range.'
                : 'Media Manifest exports include all captured photos and videos matching the selected grow and date range.'}
            </p>
          ) : sensors.length === 0 ? (
            <p className="text-xs text-slate-500">
              No sensors discovered yet — export will include all available telemetry streams.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {sensors.map((sensor) => {
                const isSelected = selectedSensorIds.has(sensor.id);
                return (
                  <button
                    key={sensor.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => toggleSensor(sensor.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-xs transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                      isSelected
                        ? 'bg-emerald-500/15 border-emerald-400/45 text-emerald-200 shadow-[0_0_12px_-4px_rgba(16,185,129,0.5)]'
                        : 'bg-white/[0.03] border-white/[0.08] text-slate-300 hover:border-white/[0.18] hover:bg-white/[0.06]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`w-1.5 h-1.5 rounded-full ${
                        isSelected ? 'bg-emerald-400' : 'bg-slate-500'
                      }`}
                    />
                    <span>{sensor.name}</span>
                    {sensor.unit && (
                      <span className="font-mono text-[10px] text-slate-500">({sensor.unit})</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="text-xs text-slate-400">
            Ready to build{' '}
            <span className="text-slate-200 font-medium">{TYPE_CONFIG[exportType].label}</span>
            {growId && growsById.get(growId) ? (
              <>
                {' '}
                for <span className="text-emerald-300">{growsById.get(growId)?.name}</span>
              </>
            ) : (
              ' across all grows'
            )}
            {fromDate || toDate ? (
              <span className="font-mono text-slate-300">
                {' '}
                ({fromDate || 'start'} → {toDate || 'now'})
              </span>
            ) : null}
            .
          </div>
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={exporting || Boolean(dateValidationError)}
            className="pio-btn-primary inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm"
          >
            {exporting ? (
              <Loader2 size={15} className="animate-spin" aria-hidden="true" />
            ) : (
              <Download size={15} aria-hidden="true" />
            )}
            {exporting ? 'Generating Export...' : 'Generate Export'}
          </button>
        </div>
      </div>

      {/* Export History Table */}
      <div className="pio-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-b border-white/[0.07] bg-white/[0.015]">
          <div className="flex items-center gap-2.5">
            <h2 className="text-sm font-semibold text-slate-100">Export History</h2>
            {hasActiveJobs && (
              <span className="pio-badge bg-amber-500/[0.12] border-amber-500/30 text-amber-300 font-mono text-[10px]">
                <Loader2 size={10} className="animate-spin" aria-hidden="true" />
                Live polling
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void loadJobs()}
            disabled={refreshing || loading}
            aria-label="Refresh export history"
            className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
          >
            <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} aria-hidden="true" />
            Refresh
          </button>
        </div>

        {loading ? (
          <div className="p-5 space-y-2.5" role="status" aria-label="Loading exports">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="h-12 rounded-xl border border-white/[0.05] pio-shimmer" />
            ))}
          </div>
        ) : jobs.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <div className="w-11 h-11 mx-auto rounded-2xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mb-3">
              <FileSpreadsheet size={20} className="text-slate-500" aria-hidden="true" />
            </div>
            <p className="text-sm font-medium text-slate-300">No exports generated yet</p>
            <p className="text-xs text-slate-500 mt-1">
              Choose an export format above and click Generate Export to build your first archive.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto scrollbar-thin">
            <table className="w-full text-sm min-w-[700px]">
              <thead>
                <tr className="border-b border-white/[0.07] bg-black/20 text-[11px] uppercase tracking-[0.1em] text-slate-500">
                  <th className="text-left px-5 py-3 font-medium">Export</th>
                  <th className="text-left px-4 py-3 font-medium">Scope</th>
                  <th className="text-left px-4 py-3 font-medium">Status</th>
                  <th className="text-left px-4 py-3 font-medium">Metrics</th>
                  <th className="text-left px-4 py-3 font-medium">Created</th>
                  <th className="text-right px-5 py-3 font-medium">File</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {jobs.map((job) => {
                  const meta = TYPE_CONFIG[job.type];
                  const Icon = meta?.icon ?? FileSpreadsheet;
                  const typeLabel = meta?.label || job.type;
                  const growName = job.grow_id
                    ? growsById.get(job.grow_id)?.name || `Grow ${job.grow_id.slice(0, 8)}`
                    : null;
                  const parsedParams = parseJobParams(job.params);
                  const createdLabel = formatLocalDateTime(job.created_at) || job.created_at;
                  const durationLabel = formatDuration(job.started_at, job.completed_at);

                  return (
                    <tr key={job.id} className="hover:bg-white/[0.025] transition-colors">
                      <td className="px-5 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-2.5">
                          <div
                            className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${
                              meta?.accentWrap ?? 'bg-white/[0.05] border-white/[0.1]'
                            }`}
                          >
                            <Icon
                              size={14}
                              className={meta?.accentIcon ?? 'text-slate-300'}
                              aria-hidden="true"
                            />
                          </div>
                          <div>
                            <div className="text-xs font-medium text-slate-100">{typeLabel}</div>
                            <div className="font-mono text-[10px] text-slate-500">
                              #{job.id.slice(0, 8)}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {growName ? (
                            <span className="pio-badge bg-emerald-500/10 border-emerald-500/25 text-emerald-300 text-[11px]">
                              <Sprout size={11} aria-hidden="true" />
                              {growName}
                            </span>
                          ) : (
                            <span className="pio-badge bg-white/[0.04] border-white/[0.08] text-slate-300 text-[11px]">
                              All data
                            </span>
                          )}
                          {typeof parsedParams.sensorCount === 'number' && parsedParams.sensorCount > 0 && (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.07] text-slate-400">
                              {parsedParams.sensorCount} sensor{parsedParams.sensorCount === 1 ? '' : 's'}
                            </span>
                          )}
                          {(parsedParams.from || parsedParams.to) && (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.07] text-slate-400">
                              windowed
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <div>{renderStatusPill(job.status)}</div>
                        {job.error && (
                          <div className="text-[11px] text-red-300/90 mt-1 max-w-xs break-words">
                            {job.error}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-mono text-xs text-slate-200">
                          {job.row_count !== null && job.row_count !== undefined
                            ? `${job.row_count.toLocaleString()} rows`
                            : '—'}
                        </div>
                        <div className="font-mono text-[10px] text-slate-500 mt-0.5">
                          CSV{durationLabel ? ` · ${durationLabel}` : ''}
                        </div>
                      </td>

                      <td className="px-4 py-3 font-mono text-xs text-slate-400 whitespace-nowrap">
                        {createdLabel}
                      </td>

                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        {job.status === 'completed' && job.s3_key ? (
                          <a
                            href={api.exports.fileUrl(job.id)}
                            download={`${job.type}-${job.id.slice(0, 8)}.csv`}
                            aria-label={`Download ${typeLabel} export`}
                            className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-emerald-300 hover:text-emerald-200 hover:border-emerald-500/35"
                          >
                            <Download size={13} aria-hidden="true" />
                            <span>Download</span>
                          </a>
                        ) : (
                          <span className="font-mono text-xs text-slate-600">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
