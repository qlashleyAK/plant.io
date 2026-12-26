import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  HardDrive,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { DataPolicy, PruneRequest, PruneResult, storageApi, StorageStatus } from '../hooks/useStorageApi';
import { toast } from '../stores/toastStore';
import { useConfirm } from './ConfirmDialog';
import { formatBytes } from '../utils/format';
import { formatLocalDateTime } from '../utils/time';

const POS_INT_RE = /^\d+$/;

interface PolicyFormState {
  telemetry_retention_days: string;
  media_retention_days: string;
  disk_warning_percent: string;
  disk_critical_percent: string;
  auto_prune_enabled: boolean;
  preserve_active_grow_media: boolean;
}

interface StorageSegment {
  key: 'db_main' | 'db_wal' | 'media' | 'other' | 'free';
  label: string;
  bytes: number;
  pct: number;
  widthPct: number;
  barClass: string;
  dotClass: string;
  pillClass: string;
}

function policyToForm(policy: DataPolicy): PolicyFormState {
  return {
    telemetry_retention_days: String(policy.telemetry_retention_days),
    media_retention_days: String(policy.media_retention_days),
    disk_warning_percent: String(policy.disk_warning_percent),
    disk_critical_percent: String(policy.disk_critical_percent),
    auto_prune_enabled: policy.auto_prune_enabled,
    preserve_active_grow_media: policy.preserve_active_grow_media,
  };
}

function parseIntInRange(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!POS_INT_RE.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < min || num > max) return null;
  return num;
}

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

function computeBarSegments(status: StorageStatus): StorageSegment[] {
  const total = Math.max(status.filesystem.total_bytes, 1);
  const dbMain = Math.max(0, status.database.main_bytes);
  const dbWal = Math.max(0, status.database.wal_bytes);
  const media = Math.max(0, status.media.bytes);
  const used = Math.max(0, status.filesystem.used_bytes);
  const otherUsed = Math.max(0, used - (dbMain + dbWal + media));
  const free = Math.max(0, total - (dbMain + dbWal + media + otherUsed));

  const raw: Array<Omit<StorageSegment, 'widthPct'>> = [
    {
      key: 'db_main',
      label: 'Database Main',
      bytes: dbMain,
      pct: (dbMain / total) * 100,
      barClass: 'bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.45)]',
      dotClass: 'bg-emerald-400',
      pillClass: 'border-emerald-500/25 bg-emerald-500/[0.08] text-emerald-200',
    },
    {
      key: 'db_wal',
      label: 'WAL',
      bytes: dbWal,
      pct: (dbWal / total) * 100,
      barClass: 'bg-cyan-400 shadow-[0_0_10px_rgba(34,211,238,0.45)]',
      dotClass: 'bg-cyan-400',
      pillClass: 'border-cyan-500/25 bg-cyan-500/[0.08] text-cyan-200',
    },
    {
      key: 'media',
      label: 'Media S3',
      bytes: media,
      pct: (media / total) * 100,
      barClass: 'bg-violet-400 shadow-[0_0_10px_rgba(167,139,250,0.45)]',
      dotClass: 'bg-violet-400',
      pillClass: 'border-violet-500/25 bg-violet-500/[0.08] text-violet-200',
    },
    {
      key: 'other',
      label: 'Other Used',
      bytes: otherUsed,
      pct: (otherUsed / total) * 100,
      barClass: 'bg-slate-400/75',
      dotClass: 'bg-slate-400',
      pillClass: 'border-white/[0.1] bg-white/[0.04] text-slate-300',
    },
    {
      key: 'free',
      label: 'Free Space',
      bytes: free,
      pct: (free / total) * 100,
      barClass: 'bg-white/[0.04]',
      dotClass: 'bg-slate-700 border border-white/25',
      pillClass: 'border-white/[0.07] bg-black/30 text-slate-400',
    },
  ];

  const visual = raw.map((seg) => ({
    ...seg,
    visualPct: seg.bytes > 0 ? Math.max(seg.pct, seg.key === 'free' ? seg.pct : 1.2) : 0,
  }));
  const visualSum = visual.reduce((acc, seg) => acc + seg.visualPct, 0);

  return visual.map((seg) => ({
    key: seg.key,
    label: seg.label,
    bytes: seg.bytes,
    pct: seg.pct,
    widthPct: visualSum > 0 ? (seg.visualPct / visualSum) * 100 : 0,
    barClass: seg.barClass,
    dotClass: seg.dotClass,
    pillClass: seg.pillClass,
  }));
}

function formatPercentTiny(pct: number): string {
  if (pct <= 0) return '0%';
  if (pct < 0.1) return '<0.1%';
  if (pct < 10) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

function NumberField({
  label,
  hint,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  hint?: string;
  value: string;
  min: number;
  max: number;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-300">{label}</span>
        {hint && <span className="font-mono text-[10px] text-slate-500">{hint}</span>}
      </div>
      <input
        type="number"
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="pio-input w-full px-3 py-2 text-sm font-mono"
      />
    </label>
  );
}

export function StorageManagement() {
  const { confirm, dialog } = useConfirm();

  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [policyForm, setPolicyForm] = useState<PolicyFormState | null>(null);
  const [policyDirty, setPolicyDirty] = useState(false);

  const [olderThanDaysInput, setOlderThanDaysInput] = useState('30');
  const [includeTelemetry, setIncludeTelemetry] = useState(true);
  const [includeMedia, setIncludeMedia] = useState(false);
  const [preserveActiveGrowMedia, setPreserveActiveGrowMedia] = useState(true);

  const [preview, setPreview] = useState<PruneResult | null>(null);
  const [previewedRequest, setPreviewedRequest] = useState<PruneRequest | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  const mountedRef = useRef(true);
  const policyDirtyRef = useRef(false);
  const pruneInitializedRef = useRef(false);

  policyDirtyRef.current = policyDirty;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const invalidatePreview = useCallback(() => {
    setPreview(null);
    setPreviewedRequest(null);
  }, []);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const [nextStatus, nextPolicy] = await Promise.all([
        storageApi.status(signal),
        storageApi.policy(signal),
      ]);
      if (signal?.aborted || !mountedRef.current) return;

      setStatus(nextStatus);
      if (!policyDirtyRef.current) {
        setPolicyForm(policyToForm(nextPolicy));
      }
      if (!pruneInitializedRef.current) {
        setOlderThanDaysInput(String(nextPolicy.telemetry_retention_days));
        setPreserveActiveGrowMedia(nextPolicy.preserve_active_grow_media);
        pruneInitializedRef.current = true;
      }
    } catch (err) {
      if (signal?.aborted || isAbortError(err) || !mountedRef.current) return;
      const errMsg = getErrorMessage(err, 'Failed to load storage status.');
      setLoadError(errMsg);
      setMessage({ error: true, text: errMsg });
    } finally {
      if (!signal?.aborted && mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => {
      controller.abort();
    };
  }, [refresh]);

  const updatePolicyField = <K extends keyof PolicyFormState>(key: K, value: PolicyFormState[K]) => {
    setPolicyForm((prev) => (prev ? { ...prev, [key]: value } : prev));
    setPolicyDirty(true);
    if (key === 'preserve_active_grow_media') {
      invalidatePreview();
    }
  };

  const policyValidation = useMemo(() => {
    if (!policyForm) {
      return { valid: false, error: null as string | null, payload: null as DataPolicy | null };
    }
    const telemetryDays = parseIntInRange(policyForm.telemetry_retention_days, 1, 3650);
    const mediaDays = parseIntInRange(policyForm.media_retention_days, 1, 3650);
    const warningPct = parseIntInRange(policyForm.disk_warning_percent, 50, 95);
    const criticalPct = parseIntInRange(policyForm.disk_critical_percent, 51, 99);

    if (telemetryDays === null) {
      return {
        valid: false,
        error: 'Telemetry retention days must be a whole number between 1 and 3650.',
        payload: null,
      };
    }
    if (mediaDays === null) {
      return {
        valid: false,
        error: 'Media retention days must be a whole number between 1 and 3650.',
        payload: null,
      };
    }
    if (warningPct === null) {
      return {
        valid: false,
        error: 'Disk warning threshold must be a whole number between 50% and 95%.',
        payload: null,
      };
    }
    if (criticalPct === null) {
      return {
        valid: false,
        error: 'Disk critical threshold must be a whole number between 51% and 99%.',
        payload: null,
      };
    }
    if (warningPct >= criticalPct) {
      return {
        valid: false,
        error: 'Disk warning threshold must be lower than the critical threshold.',
        payload: null,
      };
    }

    return {
      valid: true,
      error: null,
      payload: {
        telemetry_retention_days: telemetryDays,
        media_retention_days: mediaDays,
        disk_warning_percent: warningPct,
        disk_critical_percent: criticalPct,
        auto_prune_enabled: policyForm.auto_prune_enabled,
        preserve_active_grow_media: policyForm.preserve_active_grow_media,
      },
    };
  }, [policyForm]);

  const pruneValidation = useMemo(() => {
    const days = parseIntInRange(olderThanDaysInput, 1, 3650);
    if (days === null) {
      return {
        valid: false,
        error: 'Days must be a whole number between 1 and 3650.',
        days: null as number | null,
      };
    }
    if (!includeTelemetry && !includeMedia) {
      return {
        valid: false,
        error: 'Select Telemetry, Media, or both to preview a prune.',
        days,
      };
    }
    return { valid: true, error: null as string | null, days };
  }, [olderThanDaysInput, includeTelemetry, includeMedia]);

  const savePolicy = async () => {
    if (!policyValidation.valid || !policyValidation.payload || busy !== null) return;
    setBusy('save');
    try {
      const saved = await storageApi.updatePolicy(policyValidation.payload);
      setPolicyForm(policyToForm(saved));
      setPolicyDirty(false);
      setMessage({ error: false, text: 'Storage policy saved.' });
      toast.success(
        'Retention policy saved',
        `Telemetry ${saved.telemetry_retention_days}d · Media ${saved.media_retention_days}d`,
      );
    } catch (error) {
      const errMsg = getErrorMessage(error, 'Failed to save storage policy.');
      setMessage({ error: true, text: errMsg });
      toast.error('Failed to save policy', errMsg);
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const previewPrune = async () => {
    if (!pruneValidation.valid || pruneValidation.days === null || busy !== null) return;
    const snapshot: PruneRequest = {
      older_than_days: pruneValidation.days,
      telemetry: includeTelemetry,
      media: includeMedia,
      preserve_active_grow_media: preserveActiveGrowMedia,
      dry_run: true,
    };

    setBusy('preview');
    try {
      const result = await storageApi.prune(snapshot);
      setPreview(result);
      setPreviewedRequest(snapshot);
      setMessage(null);
    } catch (error) {
      invalidatePreview();
      const errMsg = getErrorMessage(error, 'Failed to preview prune.');
      setMessage({ error: true, text: errMsg });
      toast.error('Prune preview failed', errMsg);
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const previewHasDeletions = Boolean(
    preview && previewedRequest && (preview.telemetry_rows > 0 || preview.media_rows > 0),
  );

  const executePrune = async () => {
    if (!preview || !previewedRequest || !previewHasDeletions || busy !== null) return;
    const accepted = await confirm({
      title: 'Delete previewed data permanently?',
      description: `This will permanently delete ${preview.telemetry_rows.toLocaleString()} telemetry row${preview.telemetry_rows !== 1 ? 's' : ''} and ${preview.media_rows.toLocaleString()} media object${preview.media_rows !== 1 ? 's' : ''} (${formatBytes(preview.media_bytes)}) older than ${previewedRequest.older_than_days} day${previewedRequest.older_than_days !== 1 ? 's' : ''}${previewedRequest.media ? (previewedRequest.preserve_active_grow_media ? ', preserving active grow media' : ', INCLUDING active grow media') : ''}. This cannot be undone.`,
      confirmLabel: 'Delete Data',
      variant: 'danger',
    });
    if (!accepted) return;

    setBusy('prune');
    try {
      const result = await storageApi.prune({
        ...previewedRequest,
        dry_run: false,
        confirm: 'PRUNE',
      });
      invalidatePreview();

      const failures = result.media_failures ?? [];
      if (failures.length > 0) {
        const firstDetail = failures[0]?.error || 'unknown error';
        const detail = `Deleted ${result.telemetry_rows.toLocaleString()} telemetry rows and ${result.media_rows.toLocaleString()} media objects, but ${failures.length} media deletion${failures.length !== 1 ? 's' : ''} failed (${firstDetail}).`;
        setMessage({ error: true, text: detail });
        toast.warning('Prune completed with media errors', detail);
      } else {
        const summary = `Deleted ${result.telemetry_rows.toLocaleString()} telemetry rows and ${result.media_rows.toLocaleString()} media objects.`;
        setMessage({ error: false, text: summary });
        toast.success('Prune completed', summary);
      }
      await refresh();
    } catch (error) {
      const errMsg = getErrorMessage(error, 'Prune failed.');
      setMessage({ error: true, text: errMsg });
      toast.error('Prune failed', errMsg);
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const compact = async () => {
    if (busy !== null) return;
    const accepted = await confirm({
      title: 'Compact SQLite database now?',
      description:
        'Running VACUUM reclaims unused disk space but may briefly block database writes while it finishes.',
      confirmLabel: 'Compact Database',
      variant: 'primary',
    });
    if (!accepted) return;

    setBusy('compact');
    try {
      const result = await storageApi.compact();
      const summary = `Compaction reclaimed ${formatBytes(result.reclaimed_bytes)}.`;
      setMessage({ error: false, text: summary });
      toast.success('Database compacted', summary);
      await refresh();
    } catch (error) {
      const errMsg = getErrorMessage(error, 'Compaction failed.');
      setMessage({ error: true, text: errMsg });
      toast.error('Compaction failed', errMsg);
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const segments = useMemo(() => (status ? computeBarSegments(status) : []), [status]);

  if (loading && !status) {
    return (
      <div className="pio-card p-5 space-y-4" role="status" aria-label="Loading storage telemetry">
        <div className="flex items-center gap-2 text-xs font-mono text-slate-400">
          <Loader2 size={14} className="animate-spin text-emerald-400" aria-hidden="true" />
          Loading storage telemetry…
        </div>
        <div className="h-4 rounded-full pio-shimmer" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-16 rounded-xl pio-shimmer" />
          ))}
        </div>
      </div>
    );
  }

  if (!status && loadError) {
    return (
      <div className="pio-card border-red-500/30 bg-red-500/[0.06] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-red-500/15 border border-red-500/30 flex items-center justify-center shrink-0">
            <AlertTriangle size={17} className="text-red-400" aria-hidden="true" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-red-200">Unable to load storage telemetry</h3>
            <p className="text-xs text-red-300/80 mt-0.5">{loadError}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="pio-btn-secondary inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium shrink-0"
        >
          <RefreshCw size={13} aria-hidden="true" /> Retry
        </button>
      </div>
    );
  }

  const level = status?.filesystem.level ?? 'ok';
  const statusBadge =
    level === 'critical'
      ? {
          label: 'CRITICAL',
          classes:
            'bg-red-500/15 border-red-500/35 text-red-300 shadow-[0_0_16px_-4px_rgba(239,68,68,0.55)]',
          dot: 'bg-red-400',
          numberColor: 'text-red-300',
        }
      : level === 'warning'
        ? {
            label: 'WARNING',
            classes:
              'bg-amber-500/15 border-amber-500/35 text-amber-300 shadow-[0_0_16px_-4px_rgba(245,158,11,0.5)]',
            dot: 'bg-amber-400',
            numberColor: 'text-amber-300',
          }
        : {
            label: 'OK',
            classes:
              'bg-emerald-500/[0.12] border-emerald-500/30 text-emerald-300 shadow-[0_0_16px_-4px_rgba(16,185,129,0.45)]',
            dot: 'bg-emerald-400',
            numberColor: 'text-emerald-300',
          };

  return (
    <div className="space-y-5">
      {dialog}

      {message && (
        <div
          role={message.error ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-sm backdrop-blur-md ${
            message.error
              ? 'border-red-500/30 bg-red-500/[0.08] text-red-200'
              : 'border-emerald-500/30 bg-emerald-500/[0.08] text-emerald-200'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {message.error ? (
              <AlertTriangle size={15} className="text-red-400 shrink-0" aria-hidden="true" />
            ) : (
              <CheckCircle2 size={15} className="text-emerald-400 shrink-0" aria-hidden="true" />
            )}
            <span className="break-words">{message.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setMessage(null)}
            aria-label="Dismiss message"
            className="p-1 rounded-lg opacity-80 hover:opacity-100 hover:bg-white/[0.06] shrink-0 transition-colors"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Visual Segmented Storage Breakdown Overview */}
      {status && (
        <section className="pio-card p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500/20 via-cyan-500/15 to-violet-500/15 border border-emerald-400/25 flex items-center justify-center shrink-0">
                <HardDrive size={18} className="text-emerald-300" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-100">Storage Telemetry &amp; Breakdown</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Live filesystem utilization across SQLite, WAL journal, MinIO object media, and free disk capacity.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <span
                className={`pio-badge font-mono text-[11px] uppercase tracking-wider ${statusBadge.classes}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dot}`} aria-hidden="true" />
                {statusBadge.label} · {status.filesystem.used_percent}%
              </span>
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={loading}
                aria-label="Refresh storage status"
                className="pio-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium"
              >
                <RefreshCw size={13} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
                <span className="hidden sm:inline">Refresh</span>
              </button>
            </div>
          </div>

          {/* Segmented Horizontal Storage Meter */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
              <div className="flex items-baseline gap-2">
                <span className={`text-2xl font-semibold font-mono tracking-tight ${statusBadge.numberColor}`}>
                  {status.filesystem.used_percent}%
                </span>
                <span className="text-slate-400 font-mono">
                  {formatBytes(status.filesystem.used_bytes)} used of{' '}
                  {formatBytes(status.filesystem.total_bytes)}
                </span>
              </div>
              <span className="font-mono text-slate-300">
                {formatBytes(status.filesystem.free_bytes)} available
              </span>
            </div>

            <div
              role="img"
              aria-label={`Disk usage ${status.filesystem.used_percent}%: Database Main ${formatBytes(status.database.main_bytes)}, WAL ${formatBytes(status.database.wal_bytes)}, Media S3 ${formatBytes(status.media.bytes)}, Free ${formatBytes(status.filesystem.free_bytes)}`}
              className="flex h-3.5 w-full overflow-hidden rounded-full bg-black/50 border border-white/[0.09] p-[2px] gap-[2px]"
            >
              {segments.map((seg) =>
                seg.widthPct > 0 ? (
                  <div
                    key={seg.key}
                    style={{ width: `${seg.widthPct}%` }}
                    title={`${seg.label}: ${formatBytes(seg.bytes)} (${formatPercentTiny(seg.pct)})`}
                    className={`h-full first:rounded-l-full last:rounded-r-full transition-all duration-500 ${seg.barClass}`}
                  />
                ) : null,
              )}
            </div>

            {/* Color-Coded Legend Pills */}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {segments.map((seg) => (
                <div
                  key={seg.key}
                  className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-xl border text-xs ${seg.pillClass}`}
                >
                  <span className={`w-2 h-2 rounded-full shrink-0 ${seg.dotClass}`} aria-hidden="true" />
                  <span className="font-medium">{seg.label}</span>
                  <span className="font-mono text-[11px] opacity-90">{formatBytes(seg.bytes)}</span>
                  <span className="font-mono text-[10px] opacity-65">
                    ({formatPercentTiny(seg.pct)})
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Plant.io Footprint KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
            <div className="pio-panel p-3">
              <div className="text-[11px] text-slate-400">SQLite Main DB</div>
              <div className="mt-1 font-mono text-sm font-semibold text-emerald-300">
                {formatBytes(status.database.main_bytes)}
              </div>
            </div>
            <div className="pio-panel p-3">
              <div className="text-[11px] text-slate-400">SQLite WAL Journal</div>
              <div className="mt-1 font-mono text-sm font-semibold text-cyan-300">
                {formatBytes(status.database.wal_bytes)}
              </div>
            </div>
            <div className="pio-panel p-3">
              <div className="text-[11px] text-slate-400">Media S3 Objects</div>
              <div className="mt-1 font-mono text-sm font-semibold text-violet-300">
                {status.media.count.toLocaleString()}{' '}
                <span className="text-xs font-normal text-slate-400">
                  ({formatBytes(status.media.bytes)})
                </span>
              </div>
            </div>
            <div className="pio-panel p-3">
              <div className="text-[11px] text-slate-400">Telemetry High-Water</div>
              <div className="mt-1 font-mono text-sm font-semibold text-slate-100">
                {status.database.telemetry_high_water.toLocaleString()}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Policy, Prune & Database Maintenance Console */}
      {policyForm && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Retention Policy & Disk Alert Thresholds */}
          <section className="pio-card p-5 flex flex-col justify-between space-y-5">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.07]">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/25 flex items-center justify-center shrink-0">
                    <SlidersHorizontal size={15} className="text-emerald-300" aria-hidden="true" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">Retention Policy &amp; Alerts</h3>
                    <p className="text-xs text-slate-400">
                      Automated pruning schedule and disk threshold alerts
                    </p>
                  </div>
                </div>
                {policyDirty && (
                  <span className="pio-badge bg-amber-500/[0.12] border-amber-500/30 text-amber-300 font-mono text-[10px] shrink-0">
                    Unsaved edits
                  </span>
                )}
              </div>

              <div className="pio-panel p-3.5 space-y-3">
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                  Retention Windows
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <NumberField
                    label="Telemetry days"
                    hint="1–3650d"
                    value={policyForm.telemetry_retention_days}
                    min={1}
                    max={3650}
                    onChange={(value) => updatePolicyField('telemetry_retention_days', value)}
                  />
                  <NumberField
                    label="Media days"
                    hint="1–3650d"
                    value={policyForm.media_retention_days}
                    min={1}
                    max={3650}
                    onChange={(value) => updatePolicyField('media_retention_days', value)}
                  />
                </div>
              </div>

              <div className="pio-panel p-3.5 space-y-3">
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                  Disk Alert Thresholds
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <NumberField
                    label="Warning %"
                    hint="50–95%"
                    value={policyForm.disk_warning_percent}
                    min={50}
                    max={95}
                    onChange={(value) => updatePolicyField('disk_warning_percent', value)}
                  />
                  <NumberField
                    label="Critical %"
                    hint="51–99%"
                    value={policyForm.disk_critical_percent}
                    min={51}
                    max={99}
                    onChange={(value) => updatePolicyField('disk_critical_percent', value)}
                  />
                </div>
              </div>

              <div className="space-y-2.5 pt-1">
                <label className="flex items-start gap-2.5 text-sm text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={policyForm.auto_prune_enabled}
                    onChange={(event) => updatePolicyField('auto_prune_enabled', event.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-white/20 bg-[#070c14] text-emerald-500 focus:ring-emerald-400/50 accent-emerald-500"
                  />
                  <span>
                    <span className="block text-xs font-medium text-slate-200">
                      Run retention pruning daily
                    </span>
                    <span className="block text-[11px] text-slate-500">
                      Automatically removes expired records beyond retention windows
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 text-sm text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={policyForm.preserve_active_grow_media}
                    onChange={(event) =>
                      updatePolicyField('preserve_active_grow_media', event.target.checked)
                    }
                    className="mt-0.5 h-4 w-4 rounded border-white/20 bg-[#070c14] text-emerald-500 focus:ring-emerald-400/50 accent-emerald-500"
                  />
                  <span>
                    <span className="block text-xs font-medium text-slate-200">
                      Preserve media linked to active grows
                    </span>
                    <span className="block text-[11px] text-slate-500">
                      Protects camera captures associated with active research cycles
                    </span>
                  </span>
                </label>
              </div>

              {policyValidation.error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/[0.08] px-3 py-2 text-xs text-red-300"
                >
                  <AlertTriangle size={14} className="shrink-0 mt-0.5 text-red-400" aria-hidden="true" />
                  <span>{policyValidation.error}</span>
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-white/[0.06] flex items-center justify-end">
              <button
                type="button"
                onClick={() => void savePolicy()}
                disabled={busy !== null || !policyValidation.valid}
                className="pio-btn-primary inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm"
              >
                {busy === 'save' ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Save size={14} aria-hidden="true" />
                )}
                {busy === 'save' ? 'Saving...' : 'Save Policy'}
              </button>
            </div>
          </section>

          {/* Right Column: Prune Data Now + Database Maintenance */}
          <div className="space-y-5 flex flex-col">
            {/* Prune Data Now */}
            <section className="pio-card p-5 space-y-4 flex-1">
              <div className="flex items-center gap-2.5 pb-3 border-b border-white/[0.07]">
                <div className="w-8 h-8 rounded-xl bg-red-500/15 border border-red-500/25 flex items-center justify-center shrink-0">
                  <Trash2 size={15} className="text-red-300" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">Prune Data Now</h3>
                  <p className="text-xs text-slate-400">
                    Dry-run preview required before deleting historical records
                  </p>
                </div>
              </div>

              <NumberField
                label="Delete data older than (days)"
                hint="1–3650d"
                value={olderThanDaysInput}
                min={1}
                max={3650}
                onChange={(value) => {
                  setOlderThanDaysInput(value);
                  invalidatePreview();
                }}
              />

              <div className="pio-panel p-3.5 space-y-2.5">
                <div className="flex flex-wrap gap-5 text-xs text-slate-200">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeTelemetry}
                      onChange={(event) => {
                        setIncludeTelemetry(event.target.checked);
                        invalidatePreview();
                      }}
                      className="h-4 w-4 rounded border-white/20 bg-[#070c14] accent-emerald-500"
                    />
                    <span className="font-medium">Telemetry rows</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeMedia}
                      onChange={(event) => {
                        setIncludeMedia(event.target.checked);
                        invalidatePreview();
                      }}
                      className="h-4 w-4 rounded border-white/20 bg-[#070c14] accent-emerald-500"
                    />
                    <span className="font-medium">Media objects (S3)</span>
                  </label>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none pt-1 border-t border-white/[0.06]">
                  <input
                    type="checkbox"
                    checked={preserveActiveGrowMedia}
                    onChange={(event) => {
                      setPreserveActiveGrowMedia(event.target.checked);
                      invalidatePreview();
                    }}
                    className="h-4 w-4 rounded border-white/20 bg-[#070c14] accent-emerald-500"
                  />
                  <span>Preserve media linked to active grows for this prune</span>
                </label>
              </div>

              {pruneValidation.error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/[0.08] px-3 py-2 text-xs text-red-300"
                >
                  <AlertTriangle size={14} className="shrink-0 mt-0.5 text-red-400" aria-hidden="true" />
                  <span>{pruneValidation.error}</span>
                </div>
              )}

              {preview && previewedRequest && (
                <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.06] p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-amber-200 flex items-center gap-1.5">
                      <ShieldCheck size={14} className="text-amber-300" aria-hidden="true" />
                      Locked Prune Preview
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      &gt;{previewedRequest.older_than_days}d old
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-0.5">
                    <div className="pio-panel px-2.5 py-2">
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">
                        Telemetry Rows
                      </div>
                      <div className="font-mono text-sm font-semibold text-slate-100 mt-0.5">
                        {preview.telemetry_rows.toLocaleString()}
                      </div>
                    </div>
                    <div className="pio-panel px-2.5 py-2">
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">
                        Media Objects
                      </div>
                      <div className="font-mono text-sm font-semibold text-slate-100 mt-0.5">
                        {preview.media_rows.toLocaleString()}{' '}
                        <span className="text-xs font-normal text-slate-400">
                          ({formatBytes(preview.media_bytes)})
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="font-mono text-[11px] text-slate-400">
                    Cutoff: {formatLocalDateTime(preview.cutoff) || preview.cutoff}
                    {previewedRequest.media && (
                      <span>
                        {' '}
                        ·{' '}
                        {previewedRequest.preserve_active_grow_media
                          ? 'active grow media preserved'
                          : 'includes active grow media'}
                      </span>
                    )}
                  </div>
                  {!previewHasDeletions && (
                    <div className="text-xs text-emerald-300 pt-0.5">
                      Nothing matches this prune criteria.
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => void previewPrune()}
                  disabled={busy !== null || !pruneValidation.valid}
                  className="pio-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium"
                >
                  {busy === 'preview' ? (
                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles size={13} aria-hidden="true" />
                  )}
                  {busy === 'preview' ? 'Checking…' : 'Preview Prune'}
                </button>
                <button
                  type="button"
                  onClick={() => void executePrune()}
                  disabled={!previewHasDeletions || busy !== null}
                  className="pio-btn-danger inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium"
                >
                  {busy === 'prune' ? (
                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Trash2 size={13} aria-hidden="true" />
                  )}
                  {busy === 'prune' ? 'Deleting…' : 'Delete Previewed Data'}
                </button>
              </div>
            </section>

            {/* Database Maintenance (Compact) */}
            <section className="pio-card p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-xl bg-cyan-500/15 border border-cyan-500/25 flex items-center justify-center shrink-0">
                    <Database size={15} className="text-cyan-300" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-slate-100">Database Maintenance</h3>
                    <p className="text-xs text-slate-400">
                      Run SQLite VACUUM to reclaim freed pages after large prunes
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void compact()}
                  disabled={busy !== null}
                  className="pio-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium shrink-0"
                >
                  {busy === 'compact' ? (
                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Database size={13} className="text-cyan-300" aria-hidden="true" />
                  )}
                  {busy === 'compact' ? 'Compacting…' : 'Compact SQLite'}
                </button>
              </div>
              {status && (
                <div className="pio-panel px-3 py-2 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-400">
                  <span>
                    Main: <span className="text-slate-200">{formatBytes(status.database.main_bytes)}</span>
                  </span>
                  <span>
                    WAL: <span className="text-slate-200">{formatBytes(status.database.wal_bytes)}</span>
                  </span>
                  <span>
                    SHM: <span className="text-slate-200">{formatBytes(status.database.shm_bytes)}</span>
                  </span>
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
