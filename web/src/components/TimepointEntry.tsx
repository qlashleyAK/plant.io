import { useState, useEffect, useCallback, useRef } from 'react';
import { api } from '../hooks/useApi';
import type { TimepointDetail, TimepointData, CheckField, Media } from '../types';
import { toast } from '../stores/toastStore';
import { safeParseArray } from '../utils/format';
import { formatLocalDateTime } from '../utils/time';
import {
  ArrowLeft,
  Plus,
  Save,
  Trash2,
  Sparkles,
  Eye,
  AlertTriangle,
  RefreshCw,
  Loader2,
  Upload,
  X,
  Clock,
  CalendarCheck2,
  Check,
  CheckCircle2,
  Image as ImageIcon,
  Film,
  FlaskConical,
} from 'lucide-react';

const ALLOWED_MEDIA_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm';
const ALLOWED_MEDIA_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
]);
const AI_FIELD_NAMES = new Set(['AI Review', 'AI Visual Assessment', 'AI Data Gaps']);

const STATUS_STYLE: Record<string, { badge: string; accent: string; dot: string }> = {
  completed: {
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
    accent: 'from-emerald-400 via-emerald-500 to-teal-400',
    dot: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]',
  },
  overdue: {
    badge: 'bg-red-500/15 text-red-300 border-red-500/35',
    accent: 'from-red-400 via-rose-500 to-orange-400',
    dot: 'bg-red-400 shadow-[0_0_8px_rgba(248,113,113,0.8)]',
  },
  pending: {
    badge: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    accent: 'from-cyan-400 via-sky-500 to-emerald-400',
    dot: 'bg-cyan-400',
  },
  skipped: {
    badge: 'bg-slate-500/15 text-slate-400 border-slate-500/25',
    accent: 'from-slate-500 to-slate-600',
    dot: 'bg-slate-500',
  },
};

interface Props {
  timepointId: string;
  onBack: () => void;
}

type EntryFieldType = CheckField['field_type'];

interface EntryForm {
  field_name: string;
  field_type: EntryFieldType;
  value_text: string;
  value_number: string;
  unit: string;
}

function checkToEntry(ck: CheckField): EntryForm {
  const normalizedType: EntryFieldType =
    ck.field_type === 'number' || ck.field_type === 'boolean' || ck.field_type === 'photo'
      ? ck.field_type
      : 'text';
  return {
    field_name: ck.field_name,
    field_type: normalizedType,
    value_text: '',
    value_number: '',
    unit: ck.unit || '',
  };
}

const EMPTY_ENTRY: EntryForm = {
  field_name: '',
  field_type: 'text',
  value_text: '',
  value_number: '',
  unit: '',
};

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/**
 * Preserves numeric 0 cleanly (never treats 0 as empty/falsy).
 */
function formatRecordedValue(row: TimepointData): string {
  if (row.value_number !== null && row.value_number !== undefined) {
    return String(row.value_number);
  }
  return row.value_text ?? '';
}

export function TimepointEntry({ timepointId, onBack }: Props) {
  const [tp, setTp] = useState<TimepointDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [entries, setEntries] = useState<EntryForm[]>([]);
  const [existingData, setExistingData] = useState<TimepointData[]>([]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [runningReview, setRunningReview] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.timepoints.get(timepointId, signal);
      if (signal?.aborted || !mountedRef.current) return;
      setTp(data);
      const rows = data.data || [];
      setExistingData(rows);

      const checks = safeParseArray<CheckField>(data.required_checks);
      const existingFields = new Set(rows.map((d) => d.field_name));
      const prefilled = checks.filter((ck) => !existingFields.has(ck.field_name)).map(checkToEntry);

      setEntries(prefilled.length > 0 ? prefilled : [{ ...EMPTY_ENTRY }]);
    } catch (err) {
      if (signal?.aborted || isAbortError(err) || !mountedRef.current) return;
      setLoadError(getErrorMessage(err, 'Failed to load timepoint details.'));
    } finally {
      if (!signal?.aborted && mountedRef.current) {
        setLoading(false);
      }
    }
  }, [timepointId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => {
      controller.abort();
    };
  }, [load]);

  const addRow = () => setEntries((prev) => [...prev, { ...EMPTY_ENTRY }]);
  const removeRow = (i: number) => setEntries((prev) => prev.filter((_, idx) => idx !== i));

  const updateRow = <K extends keyof EntryForm>(i: number, field: K, value: EntryForm[K]) => {
    setEntries((prev) => {
      const updated = [...prev];
      const next: EntryForm = { ...updated[i], [field]: value };
      if (field === 'field_type') {
        if (value === 'boolean' && next.value_text !== 'Yes' && next.value_text !== 'No') {
          next.value_text = '';
        }
        if (value !== 'number') {
          next.value_number = '';
        }
      }
      updated[i] = next;
      return updated;
    });
  };

  const handleSave = async () => {
    if (!tp || saving) return;
    setActionError(null);

    const attachedMedia: Media[] = tp.media ?? [];
    const payload: Array<{
      field_name: string;
      field_type: EntryFieldType;
      value_text: string | null;
      value_number: number | null;
      unit: string | null;
    }> = [];

    for (let idx = 0; idx < entries.length; idx += 1) {
      const e = entries[idx];
      const fieldName = e.field_name.trim();
      const hasRawValue =
        e.field_type === 'number' ? e.value_number.trim() !== '' : e.value_text.trim() !== '';

      if (!fieldName) {
        if (hasRawValue) {
          const msg = `Row #${idx + 1} has a value entered but is missing a field name.`;
          setActionError(msg);
          toast.error('Validation error', msg);
          return;
        }
        continue;
      }

      if (e.field_type === 'number') {
        const trimmed = e.value_number.trim();
        if (trimmed === '') {
          continue;
        }
        const parsed = Number(trimmed);
        if (!Number.isFinite(parsed)) {
          const msg = `"${fieldName}" must be a valid number.`;
          setActionError(msg);
          toast.error('Invalid numeric value', msg);
          return;
        }
        payload.push({
          field_name: fieldName,
          field_type: 'number',
          value_text: null,
          value_number: parsed,
          unit: e.unit.trim() || null,
        });
      } else if (e.field_type === 'boolean') {
        const val = e.value_text.trim();
        if (!val) continue;
        payload.push({
          field_name: fieldName,
          field_type: 'boolean',
          value_text: val,
          value_number: null,
          unit: null,
        });
      } else if (e.field_type === 'photo') {
        const val = e.value_text.trim();
        if (!val && attachedMedia.length === 0) {
          continue;
        }
        payload.push({
          field_name: fieldName,
          field_type: 'photo',
          value_text: val || attachedMedia.map((m) => m.original_name).join(', '),
          value_number: null,
          unit: null,
        });
      } else {
        const val = e.value_text.trim();
        if (!val) continue;
        payload.push({
          field_name: fieldName,
          field_type: 'text',
          value_text: val,
          value_number: null,
          unit: e.unit.trim() || null,
        });
      }
    }

    if (payload.length === 0 && !(tp.type === 'photo' && attachedMedia.length > 0)) {
      const msg = 'Enter at least one field value before saving and completing this timepoint.';
      setActionError(msg);
      toast.warning('Nothing to save', msg);
      return;
    }

    setSaving(true);
    try {
      if (payload.length > 0) {
        await api.timepoints.addData(timepointId, payload);
      }
      await api.timepoints.update(timepointId, {
        scheduled_at: tp.scheduled_at,
        title: tp.title,
        description: tp.description,
        type: tp.type,
        status: 'completed',
      });
      toast.success('Timepoint completed', `Saved ${payload.length} entry${payload.length === 1 ? '' : ' entries'} for "${tp.title}".`);
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to save timepoint entries.');
      setActionError(msg);
      toast.error('Save failed', msg);
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const uploadIncomingFiles = async (files: FileList | File[]) => {
    const allFiles = Array.from(files);
    if (allFiles.length === 0 || uploading) return;

    const acceptedFiles = allFiles.filter((file) => ALLOWED_MEDIA_TYPES.has(file.type));
    if (acceptedFiles.length === 0) {
      const msg = 'Unsupported file type. Upload JPEG, PNG, WebP, GIF, MP4, or WebM files.';
      setActionError(msg);
      toast.error('Unsupported media', msg);
      return;
    }

    const rejectedCount = allFiles.length - acceptedFiles.length;
    setUploading(true);
    if (rejectedCount > 0) {
      const warn = `Skipped ${rejectedCount} unsupported file${rejectedCount !== 1 ? 's' : ''}. Allowed: JPEG, PNG, WebP, GIF, MP4, WebM.`;
      setActionError(warn);
      toast.warning('Some files skipped', warn);
    } else {
      setActionError(null);
    }

    try {
      const meta: Record<string, string | undefined> = { timepoint_id: timepointId };
      if (tp?.grow_id) {
        meta.grow_id = tp.grow_id;
      }
      const uploaded = await api.media.upload(acceptedFiles, meta);
      if (!mountedRef.current) return;
      // Merge uploaded media into tp.media WITHOUT wiping unsaved form entries.
      setTp((prev) => {
        if (!prev) return prev;
        const existing = prev.media ?? [];
        const existingIds = new Set(existing.map((m) => m.id));
        const merged = [...existing, ...uploaded.filter((m) => !existingIds.has(m.id))];
        return { ...prev, media: merged };
      });
      toast.success(
        'Media attached',
        `Uploaded ${uploaded.length} file${uploaded.length === 1 ? '' : 's'} to this timepoint.`,
      );
    } catch (err) {
      if (mountedRef.current) {
        const msg = getErrorMessage(err, 'Media upload failed.');
        setActionError(msg);
        toast.error('Upload failed', msg);
      }
    } finally {
      if (mountedRef.current) {
        setUploading(false);
      }
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    try {
      if (files && files.length > 0) {
        await uploadIncomingFiles(files);
      }
    } finally {
      e.target.value = '';
    }
  };

  const handleMediaDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setDragActive(true);
  };

  const handleMediaDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleMediaDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragActive(false);
    }
  };

  const handleMediaDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void uploadIncomingFiles(e.dataTransfer.files);
    }
  };

  const runAiReview = async () => {
    if (runningReview) return;
    setRunningReview(true);
    setActionError(null);
    try {
      await api.ai.review(timepointId);
      const fresh = await api.timepoints.get(timepointId);
      if (!mountedRef.current) return;
      // Update only timepoint metadata & recorded data without wiping user's unsaved entries.
      setTp((prev) =>
        prev
          ? {
              ...prev,
              status: fresh.status,
              completed_at: fresh.completed_at,
              data: fresh.data,
              media: fresh.media ?? prev.media,
            }
          : fresh,
      );
      setExistingData(fresh.data || []);
      toast.success('AI review complete', 'Fresh botanical insights added to this entry.');
    } catch (err) {
      if (mountedRef.current) {
        const msg = getErrorMessage(err, 'AI review failed.');
        setActionError(msg);
        toast.error('AI review failed', msg);
      }
    } finally {
      if (mountedRef.current) {
        setRunningReview(false);
      }
    }
  };

  if (loading && !tp) {
    return (
      <div className="space-y-6 pio-page-enter" aria-label="Loading timepoint">
        <div className="pio-card overflow-hidden">
          <div className="h-1 w-full pio-shimmer" />
          <div className="p-6 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="h-8 w-28 rounded-xl pio-shimmer" />
              <div className="flex gap-2">
                <div className="h-9 w-28 rounded-xl pio-shimmer" />
                <div className="h-9 w-36 rounded-xl pio-shimmer" />
              </div>
            </div>
            <div className="h-7 w-72 rounded-lg pio-shimmer" />
            <div className="h-4 w-96 max-w-full rounded pio-shimmer" />
          </div>
        </div>
        <div className="pio-card p-6 space-y-3">
          <div className="h-4 w-36 rounded pio-shimmer" />
          <div className="h-12 w-full rounded-xl pio-shimmer" />
          <div className="h-12 w-full rounded-xl pio-shimmer" />
        </div>
      </div>
    );
  }

  if (loadError && !tp) {
    return (
      <div className="space-y-6 pio-page-enter">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to grow"
            className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
          >
            <ArrowLeft size={14} aria-hidden="true" /> Back
          </button>
          <h2 className="text-lg font-semibold text-slate-100">Timepoint Entry</h2>
        </div>
        <div className="pio-card border-red-500/25 p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-red-500/15 border border-red-500/25 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6 text-red-400" aria-hidden="true" />
          </div>
          <p className="text-sm text-red-200 max-w-md mx-auto">{loadError}</p>
          <div className="flex items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={onBack}
              className="pio-btn-secondary px-4 py-2 rounded-xl text-sm font-medium"
            >
              Back
            </button>
            <button
              type="button"
              onClick={() => void load()}
              className="pio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm"
            >
              <RefreshCw size={14} aria-hidden="true" /> Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!tp) return null;

  const requiredChecks = safeParseArray<CheckField>(tp.required_checks);
  const completedChecksCount = requiredChecks.filter((ck) =>
    existingData.some((d) => d.field_name === ck.field_name),
  ).length;
  const hasAllChecks =
    requiredChecks.length > 0 && completedChecksCount === requiredChecks.length;

  const aiData = existingData.filter((d) => AI_FIELD_NAMES.has(d.field_name));
  const regularData = existingData.filter((d) => !AI_FIELD_NAMES.has(d.field_name));

  const reversedAiData = [...aiData].reverse();
  const aiReview = reversedAiData.find((d) => d.field_name === 'AI Review');
  const aiVisual = reversedAiData.find((d) => d.field_name === 'AI Visual Assessment');
  const aiGaps = reversedAiData.find((d) => d.field_name === 'AI Data Gaps');

  const hasAiConfig = Boolean(
    tp.ai_config &&
      (() => {
        try {
          const parsed: unknown = JSON.parse(tp.ai_config);
          return Boolean(
            parsed && typeof parsed === 'object' && (parsed as { enabled?: unknown }).enabled,
          );
        } catch {
          return false;
        }
      })(),
  );

  const attachedMedia = tp.media ?? [];

  const hasAnyFilledEntry = entries.some((e) => {
    if (!e.field_name.trim()) return false;
    if (e.field_type === 'number') return e.value_number.trim() !== '';
    if (e.field_type === 'photo') return e.value_text.trim() !== '' || attachedMedia.length > 0;
    return e.value_text.trim() !== '';
  });

  const canSave = !saving && (hasAnyFilledEntry || (tp.type === 'photo' && attachedMedia.length > 0));
  const statusMeta = STATUS_STYLE[tp.status] ?? STATUS_STYLE.pending;

  return (
    <div className="space-y-6 pio-page-enter">
      {/* Shared hidden file input so photo checks & media toolbar trigger cleanly */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => void handleFileUpload(e)}
        accept={ALLOWED_MEDIA_ACCEPT}
        disabled={uploading}
      />

      {/* Precision Electronic Lab Notebook Header Card */}
      <div className="pio-card relative overflow-hidden">
        <div
          aria-hidden="true"
          className={`h-1 w-full bg-gradient-to-r ${statusMeta.accent}`}
        />
        <div className="p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onBack}
                aria-label="Back to grow"
                className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
              >
                <ArrowLeft size={14} aria-hidden="true" />
                Back to Grow
              </button>
              <span className={`pio-badge uppercase tracking-wider text-[11px] ${statusMeta.badge}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${statusMeta.dot}`} aria-hidden="true" />
                {tp.status}
              </span>
              <span className="pio-badge bg-white/[0.04] border-white/[0.09] text-slate-300 uppercase tracking-wider text-[11px]">
                {tp.type}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void runAiReview()}
                disabled={runningReview}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium bg-gradient-to-r from-violet-500/20 via-purple-500/20 to-emerald-500/15 hover:from-violet-500/30 hover:to-emerald-500/25 text-violet-200 border border-violet-400/35 shadow-[0_0_20px_-8px_rgba(139,92,246,0.55)] transition-all disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/70"
              >
                {runningReview ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles size={14} className="text-violet-300" aria-hidden="true" />
                )}
                {runningReview ? 'Reviewing...' : aiData.length > 0 ? 'Re-run AI Review' : 'AI Review'}
              </button>

              {tp.status !== 'completed' && (
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={!canSave}
                  className="pio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs sm:text-sm"
                >
                  {saving ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Save size={14} aria-hidden="true" />
                  )}
                  {saving ? 'Saving...' : 'Save & Complete'}
                </button>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <h2 className="text-xl sm:text-2xl font-semibold text-slate-50 tracking-tight break-words">
              {tp.title}
            </h2>
            {tp.description && (
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed max-w-3xl">
                {tp.description}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-slate-300 font-mono">
                <Clock size={12} className="text-cyan-400" aria-hidden="true" />
                Scheduled: {formatLocalDateTime(tp.scheduled_at)}
              </span>
              {tp.completed_at && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-200 font-mono">
                  <CalendarCheck2 size={12} className="text-emerald-400" aria-hidden="true" />
                  Completed: {formatLocalDateTime(tp.completed_at)}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Inline Action Error Alert */}
      {actionError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-950/40 backdrop-blur-md px-4 py-3 text-sm text-red-200"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle size={15} className="shrink-0 text-red-400" aria-hidden="true" />
            <span className="break-words">{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="Dismiss error"
            className="p-1 rounded-lg opacity-70 hover:opacity-100 hover:bg-white/[0.06] shrink-0"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Elevated AI Review Insight Card */}
      {aiData.length > 0 && (
        <div className="relative rounded-2xl p-[1px] bg-gradient-to-br from-violet-500/55 via-purple-500/25 to-emerald-500/50 shadow-[0_14px_44px_-14px_rgba(139,92,246,0.35)]">
          <div className="rounded-[15px] bg-[#0b121c]/95 backdrop-blur-xl p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-violet-500/25 to-emerald-500/20 border border-violet-400/35 flex items-center justify-center">
                  <Sparkles size={16} className="text-violet-300" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">AI Research Review</h3>
                  <p className="text-[11px] text-slate-400">
                    Synthesized from sensor telemetry, logged checks, and visual snapshots
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void runAiReview()}
                disabled={runningReview}
                className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-violet-200 border-violet-400/30 hover:border-violet-400/50"
              >
                {runningReview ? (
                  <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw size={12} aria-hidden="true" />
                )}
                Re-run
              </button>
            </div>

            {aiGaps && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.07] p-4">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle size={15} className="text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0 space-y-1">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-amber-300">
                      Data Gaps Detected
                    </h4>
                    <p className="text-xs sm:text-sm text-amber-100/85 whitespace-pre-wrap leading-relaxed">
                      {aiGaps.value_text}
                    </p>
                  </div>
                </div>
              </div>
            )}

            <div className={`grid grid-cols-1 ${aiVisual && aiReview ? 'lg:grid-cols-2' : ''} gap-4`}>
              {aiVisual && (
                <div className="pio-panel border-violet-500/25 bg-violet-500/[0.05] p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Eye size={14} className="text-violet-400" aria-hidden="true" />
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-violet-200">
                        Visual Assessment
                      </h4>
                    </div>
                    <span className="text-[10px] font-mono text-slate-500">
                      {formatLocalDateTime(aiVisual.created_at)}
                    </span>
                  </div>
                  <div className="text-sm text-slate-200 whitespace-pre-wrap leading-relaxed">
                    {aiVisual.value_text}
                  </div>
                </div>
              )}

              {aiReview && (
                <div className="pio-panel border-emerald-500/25 bg-emerald-500/[0.04] p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sparkles size={14} className="text-emerald-400" aria-hidden="true" />
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-emerald-200">
                        Review Summary &amp; Recommendations
                      </h4>
                    </div>
                    <span className="text-[10px] font-mono text-slate-500">
                      {formatLocalDateTime(aiReview.created_at)}
                    </span>
                  </div>
                  <div className="text-sm text-slate-200 whitespace-pre-wrap leading-relaxed">
                    {aiReview.value_text}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Prompt to run AI Review when configured but not yet executed */}
      {!aiReview && aiData.length === 0 && hasAiConfig && (
        <div className="relative rounded-2xl p-[1px] bg-gradient-to-r from-violet-500/35 via-purple-500/20 to-emerald-500/35">
          <div className="rounded-[15px] bg-[#0b121c]/90 backdrop-blur-md p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-3 text-center sm:text-left">
              <div className="w-10 h-10 rounded-xl bg-violet-500/15 border border-violet-400/30 flex items-center justify-center shrink-0">
                <Sparkles size={18} className="text-violet-300" aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-100">AI Review Configured</h3>
                <p className="text-xs text-slate-400">
                  Run an automated plant health &amp; telemetry evaluation for this timepoint.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void runAiReview()}
              disabled={runningReview}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium bg-gradient-to-b from-violet-500 to-purple-600 hover:from-violet-400 hover:to-purple-500 text-white shadow-[0_0_20px_-6px_rgba(139,92,246,0.65)] transition-all disabled:opacity-50 shrink-0"
            >
              {runningReview ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles size={14} aria-hidden="true" />
              )}
              {runningReview ? 'Running AI Review...' : 'Run AI Review Now'}
            </button>
          </div>
        </div>
      )}

      {/* Required Checks Checklist */}
      {requiredChecks.length > 0 && (
        <div className="pio-card p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FlaskConical size={15} className="text-emerald-400" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-slate-100">Required Protocol Checks</h3>
            </div>
            <span
              className={`pio-badge font-mono text-[11px] ${
                hasAllChecks
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                  : 'bg-white/[0.04] border-white/[0.09] text-slate-300'
              }`}
            >
              {completedChecksCount} / {requiredChecks.length} complete
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {requiredChecks.map((ck, i) => {
              const filled = [...existingData].reverse().find((d) => d.field_name === ck.field_name);
              return (
                <div
                  key={i}
                  className={`pio-panel px-3.5 py-2.5 flex items-center gap-2.5 text-sm ${
                    filled ? 'border-emerald-500/25 bg-emerald-500/[0.04]' : ''
                  }`}
                >
                  <div
                    className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${
                      filled
                        ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300'
                        : 'border-white/15 bg-white/[0.03]'
                    }`}
                  >
                    {filled && <Check size={12} aria-hidden="true" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <span className={filled ? 'text-slate-300' : 'text-slate-100 font-medium'}>
                      {ck.field_name}
                    </span>
                    {ck.unit && (
                      <span className="text-slate-500 text-xs font-mono ml-1.5">({ck.unit})</span>
                    )}
                  </div>
                  {filled && (
                    <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-xs shrink-0">
                      {formatRecordedValue(filled)}
                      {filled.unit ? ` ${filled.unit}` : ''}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {hasAllChecks && (
            <p className="inline-flex items-center gap-1.5 text-xs text-emerald-400 font-medium">
              <CheckCircle2 size={13} aria-hidden="true" /> All required protocol checks recorded
            </p>
          )}
        </div>
      )}

      {/* Structured Data Entry Form (while not yet completed) */}
      {tp.status !== 'completed' && (
        <div className="pio-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                {requiredChecks.length > 0 ? 'Record Protocol Checks' : 'Log Observations & Measurements'}
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Enter numeric metrics, Yes/No inspections, or qualitative field observations.
              </p>
            </div>
            <button
              type="button"
              onClick={addRow}
              className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-emerald-300 border-emerald-500/25 hover:border-emerald-500/45"
            >
              <Plus size={13} aria-hidden="true" /> Add Field
            </button>
          </div>

          <div className="space-y-2.5">
            {entries.map((entry, i) => (
              <div
                key={i}
                className="pio-panel p-3 flex flex-wrap lg:flex-nowrap gap-2.5 items-center"
              >
                <input
                  aria-label={`Field ${i + 1} name`}
                  placeholder="Field name (e.g. EC, pH, Root color)"
                  value={entry.field_name}
                  onChange={(e) => updateRow(i, 'field_name', e.target.value)}
                  className="pio-input flex-1 min-w-[160px] px-3 py-2 text-sm"
                />

                <select
                  aria-label={`Field ${i + 1} type`}
                  value={entry.field_type}
                  onChange={(e) => updateRow(i, 'field_type', e.target.value as EntryFieldType)}
                  className="pio-input w-28 px-2.5 py-2 text-sm shrink-0"
                >
                  <option value="text">Text</option>
                  <option value="number">Number</option>
                  <option value="boolean">Yes / No</option>
                  <option value="photo">Photo</option>
                </select>

                {entry.field_type === 'number' ? (
                  <div className="flex items-center gap-2 flex-1 sm:flex-initial min-w-[200px]">
                    <input
                      aria-label={`${entry.field_name || `Field ${i + 1}`} value`}
                      type="number"
                      step="any"
                      placeholder="0.0"
                      value={entry.value_number}
                      onChange={(e) => updateRow(i, 'value_number', e.target.value)}
                      className="pio-input flex-1 sm:w-32 px-3 py-2 text-sm font-mono"
                    />
                    <input
                      aria-label={`${entry.field_name || `Field ${i + 1}`} unit`}
                      placeholder="Unit"
                      value={entry.unit}
                      onChange={(e) => updateRow(i, 'unit', e.target.value)}
                      className="pio-input w-20 px-2.5 py-2 text-sm font-mono"
                    />
                  </div>
                ) : entry.field_type === 'boolean' ? (
                  <div
                    role="group"
                    aria-label={`${entry.field_name || `Field ${i + 1}`} Yes or No`}
                    className="flex-1 min-w-[160px] inline-flex items-center gap-1.5 p-1 rounded-xl bg-[#070c14]/90 border border-white/[0.1]"
                  >
                    <button
                      type="button"
                      aria-pressed={entry.value_text === 'Yes'}
                      onClick={() =>
                        updateRow(i, 'value_text', entry.value_text === 'Yes' ? '' : 'Yes')
                      }
                      className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                        entry.value_text === 'Yes'
                          ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/50 shadow-[0_0_14px_-4px_rgba(16,185,129,0.55)]'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04] border border-transparent'
                      }`}
                    >
                      <Check size={12} aria-hidden="true" /> Yes
                    </button>
                    <button
                      type="button"
                      aria-pressed={entry.value_text === 'No'}
                      onClick={() =>
                        updateRow(i, 'value_text', entry.value_text === 'No' ? '' : 'No')
                      }
                      className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/70 ${
                        entry.value_text === 'No'
                          ? 'bg-rose-500/25 text-rose-200 border border-rose-400/50 shadow-[0_0_14px_-4px_rgba(244,63,94,0.45)]'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04] border border-transparent'
                      }`}
                    >
                      <X size={12} aria-hidden="true" /> No
                    </button>
                  </div>
                ) : entry.field_type === 'photo' ? (
                  <div className="flex-1 min-w-[200px] flex items-center gap-2">
                    {attachedMedia.length > 0 ? (
                      <select
                        aria-label={`${entry.field_name || `Field ${i + 1}`} attached photo`}
                        value={entry.value_text}
                        onChange={(e) => updateRow(i, 'value_text', e.target.value)}
                        className="pio-input flex-1 px-3 py-2 text-sm"
                      >
                        <option value="">All attached media ({attachedMedia.length})</option>
                        {attachedMedia.map((m) => (
                          <option key={m.id} value={m.original_name}>
                            {m.original_name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={uploading}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 bg-white/[0.03] hover:bg-emerald-500/10 border border-dashed border-white/20 hover:border-emerald-400/50 rounded-xl px-3 py-2 text-xs text-slate-300 transition-colors disabled:opacity-50"
                      >
                        {uploading ? (
                          <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Upload size={13} aria-hidden="true" />
                        )}
                        {uploading ? 'Uploading...' : 'Attach photo for this check'}
                      </button>
                    )}
                  </div>
                ) : (
                  <input
                    aria-label={`${entry.field_name || `Field ${i + 1}`} value`}
                    placeholder="Observation or note"
                    value={entry.value_text}
                    onChange={(e) => updateRow(i, 'value_text', e.target.value)}
                    className="pio-input flex-1 min-w-[160px] px-3 py-2 text-sm"
                  />
                )}

                {entries.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeRow(i)}
                    aria-label={`Remove field ${entry.field_name || i + 1}`}
                    className="p-2 rounded-xl text-slate-500 hover:text-red-400 hover:bg-red-500/10 transition-colors shrink-0"
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={addRow}
                className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
              >
                <Plus size={13} aria-hidden="true" /> Add Row
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
                className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
              >
                {uploading ? (
                  <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Upload size={13} aria-hidden="true" />
                )}
                {uploading ? 'Uploading...' : 'Attach Photo / Video'}
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!canSave}
              className="pio-btn-primary inline-flex items-center gap-1.5 px-5 py-2 rounded-xl text-sm"
            >
              {saving ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <Save size={14} aria-hidden="true" />
              )}
              {saving ? 'Saving...' : 'Save & Complete'}
            </button>
          </div>
        </div>
      )}

      {/* Polished Media Attachment Strip + Drop/Upload Zone */}
      <div
        onDragEnter={handleMediaDragEnter}
        onDragOver={handleMediaDragOver}
        onDragLeave={handleMediaDragLeave}
        onDrop={handleMediaDrop}
        className={`pio-card p-5 space-y-3.5 transition-all ${
          dragActive
            ? 'border-emerald-400/60 bg-emerald-950/20 shadow-[0_0_32px_-8px_rgba(16,185,129,0.45)]'
            : ''
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ImageIcon size={15} className="text-emerald-400" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-100">Attached Media</h3>
            <span className="pio-badge bg-white/[0.04] border-white/[0.08] text-slate-300 font-mono text-[11px]">
              {attachedMedia.length}
            </span>
          </div>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
          >
            {uploading ? (
              <Loader2 size={13} className="animate-spin" aria-hidden="true" />
            ) : (
              <Upload size={13} aria-hidden="true" />
            )}
            {uploading ? 'Uploading...' : 'Upload Media'}
          </button>
        </div>

        {dragActive && (
          <div className="rounded-xl border-2 border-dashed border-emerald-400/70 bg-emerald-500/10 py-4 px-4 text-center text-xs font-medium text-emerald-200">
            Drop images or videos here to attach to this timepoint
          </div>
        )}

        {attachedMedia.length === 0 ? (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="w-full rounded-xl border border-dashed border-white/[0.12] hover:border-emerald-400/45 bg-black/20 hover:bg-emerald-500/[0.04] py-6 px-4 flex flex-col items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <Upload size={18} className="text-slate-500" aria-hidden="true" />
            <span className="text-xs font-medium text-slate-300">
              Drag &amp; drop photos/videos or click to attach
            </span>
            <span className="text-[11px] text-slate-500">
              JPEG, PNG, WebP, GIF, MP4, WebM
            </span>
          </button>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5">
            {attachedMedia.map((m) => (
              <div
                key={m.id}
                className="group relative aspect-square rounded-xl overflow-hidden bg-black/40 border border-white/[0.08] hover:border-emerald-400/40 transition-colors"
              >
                {m.mime_type.startsWith('image/') ? (
                  <img
                    src={api.media.fileUrl(m.id)}
                    alt={m.original_name}
                    className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                    loading="lazy"
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center h-full px-2 text-center gap-1.5 text-slate-400">
                    <Film size={20} className="text-slate-500" aria-hidden="true" />
                    <span className="text-[11px] truncate max-w-full">{m.original_name}</span>
                  </div>
                )}
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-2.5 py-1.5">
                  <p className="text-[10px] text-slate-200 truncate">{m.original_name}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Recorded Data Table */}
      {regularData.length > 0 && (
        <div className="pio-card overflow-hidden">
          <div className="px-5 py-4 border-b border-white/[0.06] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">Recorded Lab Entries</h3>
            <span className="pio-badge bg-white/[0.04] border-white/[0.08] text-slate-400 font-mono text-[11px]">
              {regularData.length} {regularData.length === 1 ? 'record' : 'records'}
            </span>
          </div>
          <div className="overflow-x-auto scrollbar-thin">
            <table className="w-full text-sm min-w-[480px]">
              <thead>
                <tr className="border-b border-white/[0.06] bg-black/20">
                  <th className="text-left px-5 py-2.5 text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                    Field
                  </th>
                  <th className="text-left px-5 py-2.5 text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                    Value
                  </th>
                  <th className="text-left px-5 py-2.5 text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                    Unit
                  </th>
                  <th className="text-left px-5 py-2.5 text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                    Recorded
                  </th>
                </tr>
              </thead>
              <tbody>
                {regularData.map((d) => (
                  <tr
                    key={d.id}
                    className="border-b border-white/[0.04] last:border-0 hover:bg-white/[0.02] transition-colors"
                  >
                    <td className="px-5 py-3 text-slate-200 font-medium">{d.field_name}</td>
                    <td className="px-5 py-3">
                      <span className="inline-flex px-2.5 py-0.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-200 font-mono text-xs">
                        {formatRecordedValue(d)}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-slate-400 font-mono text-xs">{d.unit || '—'}</td>
                    <td className="px-5 py-3 text-slate-400 font-mono text-xs">
                      {formatLocalDateTime(d.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
