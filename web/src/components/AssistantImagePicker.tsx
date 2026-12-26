import { useEffect, useId, useMemo, useState } from 'react';
import { AlertTriangle, Check, Filter, ImageIcon, RefreshCw, X } from 'lucide-react';
import { api } from '../hooks/useApi';
import { Modal } from './Modal';
import { formatLocalDateTime } from '../utils/time';
import type { Camera, Grow, Media } from '../types';

export interface AssistantImagePickerProps {
  initialGrowId?: string;
  onClose: () => void;
  onConfirm: (mediaIds: string[]) => void;
}

type Range = '24h' | '7d' | '30d' | 'all';

function toSqliteUtc(timestampMs: number): string {
  return new Date(timestampMs).toISOString().replace('T', ' ').slice(0, 19);
}

function rangeToFrom(range: Range): string | undefined {
  const now = Date.now();
  const dayMs = 86_400_000;
  if (range === '24h') return toSqliteUtc(now - dayMs);
  if (range === '7d') return toSqliteUtc(now - 7 * dayMs);
  if (range === '30d') return toSqliteUtc(now - 30 * dayMs);
  return undefined;
}

const SKELETON_COUNT = 10;

export function AssistantImagePicker({
  initialGrowId,
  onClose,
  onConfirm,
}: AssistantImagePickerProps) {
  const growSelectId = useId();
  const cameraSelectId = useId();
  const sourceSelectId = useId();
  const rangeSelectId = useId();

  const [growId, setGrowId] = useState<string>(initialGrowId || '');
  const [cameraId, setCameraId] = useState<string>('');
  const [source, setSource] = useState<string>('');
  const [range, setRange] = useState<Range>('7d');

  const [grows, setGrows] = useState<Grow[]>([]);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [media, setMedia] = useState<Media[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [selectedMap, setSelectedMap] = useState<Map<string, Media>>(() => new Map());

  useEffect(() => {
    const controller = new AbortController();
    api.grows
      .list(controller.signal)
      .then(setGrows)
      .catch(() => {
        if (!controller.signal.aborted) setGrows([]);
      });
    api.cameras
      .list(controller.signal)
      .then(setCameras)
      .catch(() => {
        if (!controller.signal.aborted) setCameras([]);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    const params: Record<string, string> = {
      limit: '60',
      mime_prefix: 'image/',
    };
    if (growId) params.grow_id = growId;
    if (cameraId) params.camera_id = cameraId;
    if (source) params.source = source;
    const from = rangeToFrom(range);
    if (from) params.from = from;

    api.media
      .list(params, controller.signal)
      .then((rows) => {
        if (controller.signal.aborted) return;
        setMedia(rows.filter((row) => row.mime_type?.startsWith('image/')));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setMedia([]);
        setError(err instanceof Error ? err.message : 'Failed to load images');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [growId, cameraId, source, range, reloadNonce]);

  const visibleIds = useMemo(() => new Set(media.map((m) => m.id)), [media]);
  const selectedItems = useMemo(() => Array.from(selectedMap.values()), [selectedMap]);
  const hiddenSelectedItems = useMemo(
    () => selectedItems.filter((item) => !visibleIds.has(item.id)),
    [selectedItems, visibleIds],
  );

  const toggle = (item: Media) => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(item.id)) {
        next.delete(item.id);
      } else {
        next.set(item.id, item);
      }
      return next;
    });
  };

  const removeSelected = (id: string) => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  };

  const clearHiddenSelections = () => {
    setSelectedMap((prev) => {
      const next = new Map<string, Media>();
      prev.forEach((item, id) => {
        if (visibleIds.has(id)) next.set(id, item);
      });
      return next;
    });
  };

  const clearAllSelections = () => {
    setSelectedMap(new Map());
  };

  const confirm = () => {
    onConfirm(Array.from(selectedMap.keys()));
  };

  const selectionLabel = useMemo(() => {
    const n = selectedMap.size;
    if (n === 0) return 'Select images';
    return `Attach ${n} image${n === 1 ? '' : 's'}`;
  }, [selectedMap.size]);

  return (
    <Modal
      open
      title="Attach captured images"
      description="Filter recent camera captures and uploads to analyze with your prompt"
      onClose={onClose}
      maxWidthClass="max-w-5xl"
    >
      <div className="space-y-4">
        <div className="pio-panel p-3.5 space-y-3">
          <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">
            <Filter size={12} className="text-emerald-400" aria-hidden="true" />
            <span>Capture Filters</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <label htmlFor={growSelectId} className="block text-[11px] font-medium text-slate-400 mb-1">
                Grow
              </label>
              <select
                id={growSelectId}
                value={growId}
                onChange={(e) => setGrowId(e.target.value)}
                className="pio-input w-full px-3 py-2 text-sm"
              >
                <option value="">All grows</option>
                {grows.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={cameraSelectId} className="block text-[11px] font-medium text-slate-400 mb-1">
                Camera
              </label>
              <select
                id={cameraSelectId}
                value={cameraId}
                onChange={(e) => setCameraId(e.target.value)}
                className="pio-input w-full px-3 py-2 text-sm"
              >
                <option value="">All cameras</option>
                {cameras.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={sourceSelectId} className="block text-[11px] font-medium text-slate-400 mb-1">
                Source
              </label>
              <select
                id={sourceSelectId}
                value={source}
                onChange={(e) => setSource(e.target.value)}
                className="pio-input w-full px-3 py-2 text-sm"
              >
                <option value="">Any source</option>
                <option value="auto_capture">Auto capture</option>
                <option value="manual">Manual</option>
                <option value="upload">Upload</option>
              </select>
            </div>
            <div>
              <label htmlFor={rangeSelectId} className="block text-[11px] font-medium text-slate-400 mb-1">
                Time range
              </label>
              <select
                id={rangeSelectId}
                value={range}
                onChange={(e) => setRange(e.target.value as Range)}
                className="pio-input w-full px-3 py-2 text-sm"
              >
                <option value="24h">Last 24h</option>
                <option value="7d">Last 7 days</option>
                <option value="30d">Last 30 days</option>
                <option value="all">All time</option>
              </select>
            </div>
          </div>
        </div>

        {selectedItems.length > 0 && (
          <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="pio-badge bg-emerald-500/15 border-emerald-500/30 text-emerald-300 font-mono text-[11px]">
                  {selectedItems.length} selected
                </span>
                {hiddenSelectedItems.length > 0 && (
                  <span className="pio-badge bg-amber-500/[0.12] border-amber-500/30 text-amber-300 text-[11px]">
                    {hiddenSelectedItems.length} outside current filter
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                {hiddenSelectedItems.length > 0 && (
                  <button
                    type="button"
                    onClick={clearHiddenSelections}
                    className="text-amber-300 hover:text-amber-200 underline underline-offset-2 transition-colors"
                  >
                    Remove off-filter
                  </button>
                )}
                <button
                  type="button"
                  onClick={clearAllSelections}
                  className="text-slate-400 hover:text-slate-200 transition-colors"
                >
                  Clear all
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {selectedItems.map((item) => {
                const isHidden = !visibleIds.has(item.id);
                const label =
                  item.original_name || formatLocalDateTime(item.captured_at) || item.id.slice(0, 8);
                return (
                  <div
                    key={item.id}
                    className={`inline-flex items-center gap-2 pl-1.5 pr-2 py-1 rounded-lg border text-xs transition-colors ${
                      isHidden
                        ? 'bg-amber-950/35 border-amber-500/35 text-amber-200'
                        : 'bg-[#070c14]/90 border-white/[0.1] text-slate-200'
                    }`}
                  >
                    <img
                      src={api.media.fileUrl(item.id)}
                      alt=""
                      className="w-6 h-6 rounded-md object-cover shrink-0 bg-slate-900 border border-white/[0.08]"
                    />
                    <span className="max-w-[140px] truncate">{label}</span>
                    {isHidden && <span className="text-[10px] font-mono text-amber-400">(hidden)</span>}
                    <button
                      type="button"
                      onClick={() => removeSelected(item.id)}
                      aria-label={`Remove selected image ${label}`}
                      className="p-0.5 rounded text-slate-400 hover:text-red-300 hover:bg-red-500/10 transition-colors"
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="min-h-[260px] max-h-[50vh] overflow-y-auto scrollbar-thin pr-1">
          {loading ? (
            <div
              role="status"
              aria-label="Loading images"
              className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3"
            >
              {Array.from({ length: SKELETON_COUNT }).map((_, i) => (
                <div
                  key={i}
                  className="aspect-square rounded-xl border border-white/[0.06] pio-shimmer"
                />
              ))}
            </div>
          ) : error ? (
            <div
              className="flex flex-col items-center justify-center py-14 text-center space-y-3 rounded-xl border border-red-500/25 bg-red-500/[0.06]"
              role="alert"
            >
              <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/25 flex items-center justify-center">
                <AlertTriangle size={18} className="text-red-400" aria-hidden="true" />
              </div>
              <div>
                <p className="text-sm text-red-200 font-medium">Failed to load images</p>
                <p className="text-xs text-slate-400 mt-0.5">{error}</p>
              </div>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
              >
                <RefreshCw size={12} aria-hidden="true" /> Retry
              </button>
            </div>
          ) : media.length === 0 ? (
            <div className="pio-panel flex flex-col items-center justify-center text-center py-16 px-4">
              <div className="w-11 h-11 rounded-2xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mb-3">
                <ImageIcon size={20} className="text-slate-500" aria-hidden="true" />
              </div>
              <p className="text-sm font-medium text-slate-300">No images match these filters</p>
              <p className="text-xs text-slate-500 mt-1">
                Try broadening the time range or switching camera / grow filters.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 p-0.5">
              {media.map((m) => {
                const isSelected = selectedMap.has(m.id);
                const formattedTime = formatLocalDateTime(m.captured_at) || m.captured_at;
                const accessibleName = m.original_name
                  ? `${isSelected ? 'Deselect' : 'Select'} ${m.original_name} captured ${formattedTime}`
                  : `${isSelected ? 'Deselect' : 'Select'} image captured ${formattedTime}`;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => toggle(m)}
                    aria-pressed={isSelected}
                    aria-label={accessibleName}
                    className={`group relative aspect-square rounded-xl overflow-hidden bg-[#050910] border transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80 ${
                      isSelected
                        ? 'border-emerald-400 ring-2 ring-emerald-400/45 shadow-[0_0_20px_-4px_rgba(16,185,129,0.55)]'
                        : 'border-white/[0.08] hover:border-emerald-500/45'
                    }`}
                  >
                    <img
                      src={api.media.fileUrl(m.id)}
                      alt={m.original_name || 'Captured image'}
                      loading="lazy"
                      className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                    />
                    {isSelected && (
                      <div
                        aria-hidden="true"
                        className="absolute inset-0 bg-emerald-500/10 pointer-events-none"
                      />
                    )}
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-2 py-1.5 font-mono text-[10px] text-slate-200 truncate text-left">
                      {formattedTime}
                    </div>
                    <div
                      aria-hidden="true"
                      className={`absolute top-2 right-2 w-6 h-6 rounded-full flex items-center justify-center transition-all ${
                        isSelected
                          ? 'bg-emerald-500 text-white shadow-[0_0_12px_rgba(16,185,129,0.8)] scale-100'
                          : 'bg-black/55 border border-white/25 text-transparent opacity-0 group-hover:opacity-100'
                      }`}
                    >
                      <Check size={13} strokeWidth={2.5} />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3.5 border-t border-white/[0.07]">
          <span className="font-mono text-xs text-slate-400">
            <span className="text-emerald-300 font-medium">{selectedMap.size}</span> selected ·{' '}
            {media.length} shown
          </span>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="pio-btn-secondary px-3.5 py-2 rounded-xl text-sm font-medium"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirm}
              disabled={selectedMap.size === 0}
              className="pio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm"
            >
              <Check size={14} aria-hidden="true" /> {selectionLabel}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
