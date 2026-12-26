import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera as CameraIcon,
  ChevronRight,
  Clock,
  Image as ImageIcon,
  Loader2,
  Pencil,
  Plus,
  Power,
  PowerOff,
  Radio,
  RefreshCw,
  Sprout,
  Timer,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../hooks/useApi';
import { useNow } from '../hooks/useNow';
import { useConfirm } from './ConfirmDialog';
import { toast } from '../stores/toastStore';
import { formatBytes } from '../utils/format';
import { formatLocalDateTime, formatRelativeTime, parseApiTimestamp } from '../utils/time';
import type { Camera, CaptureSchedule, Grow, Media } from '../types';

interface CameraFormState {
  name: string;
  type: Camera['type'];
  url: string;
  device_index: string;
  resolution_w: string;
  resolution_h: string;
  enabled: number;
}

interface ScheduleFormState {
  grow_id: string;
  interval_seconds: string;
  enabled: number;
}

const EMPTY_CAMERA_FORM: CameraFormState = {
  name: '',
  type: 'ip',
  url: '',
  device_index: '',
  resolution_w: '1920',
  resolution_h: '1080',
  enabled: 1,
};

const EMPTY_SCHEDULE_FORM: ScheduleFormState = {
  grow_id: '',
  interval_seconds: '3600',
  enabled: 1,
};

const CAMERA_TYPE_BADGE: Record<Camera['type'], string> = {
  usb: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
  rtsp: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
  mjpeg: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  ip: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
};

function maskCameraUrl(rawUrl: string): string {
  return rawUrl.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s]+)@/, '$1***:***@');
}

function parseBoundedInt(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return null;
  if (parsed < min || parsed > max) return null;
  return parsed;
}

function formatInterval(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86400) return `${(seconds / 3600).toFixed(1)}h`;
  return `${(seconds / 86400).toFixed(1)}d`;
}

function formatCountdown(nextCaptureAt: string | null | undefined, nowMs: number): string | null {
  const parsed = parseApiTimestamp(nextCaptureAt);
  if (!parsed) return null;
  const diffSec = Math.round((parsed.getTime() - nowMs) / 1000);
  if (diffSec <= 0) return 'Due now';
  if (diffSec < 60) return `Next in ${diffSec}s`;
  if (diffSec < 3600) return `Next in ${Math.ceil(diffSec / 60)}m`;
  if (diffSec < 86400) return `Next in ${(diffSec / 3600).toFixed(1)}h`;
  return `Next in ${(diffSec / 86400).toFixed(1)}d`;
}

export function CamerasPage() {
  const idPrefix = useId();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const nowMs = useNow(15_000);

  const [cameras, setCameras] = useState<Camera[]>([]);
  const [grows, setGrows] = useState<Grow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [togglingCamera, setTogglingCamera] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editCamera, setEditCamera] = useState<Camera | null>(null);
  const [selectedCamera, setSelectedCamera] = useState<Camera | null>(null);
  const [schedules, setSchedules] = useState<CaptureSchedule[]>([]);
  const [recentCaptures, setRecentCaptures] = useState<Media[]>([]);
  const [featuredCaptureId, setFeaturedCaptureId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [scheduleForm, setScheduleForm] = useState(false);

  const [form, setForm] = useState<CameraFormState>(EMPTY_CAMERA_FORM);
  const [schedFormData, setSchedFormData] = useState<ScheduleFormState>(EMPTY_SCHEDULE_FORM);

  const detailRequestIdRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);
  const selectedCameraIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      detailAbortRef.current?.abort();
    };
  }, []);

  const loadCameraDetail = useCallback(async (camera: Camera) => {
    const requestId = ++detailRequestIdRef.current;
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;

    const switchedCamera = selectedCameraIdRef.current !== camera.id;
    selectedCameraIdRef.current = camera.id;
    setSelectedCamera(camera);

    if (switchedCamera) {
      setSchedules([]);
      setRecentCaptures([]);
      setFeaturedCaptureId(null);
      setScheduleForm(false);
      setSchedFormData(EMPTY_SCHEDULE_FORM);
    }

    setDetailLoading(true);
    setDetailError(null);

    try {
      const [s, m] = await Promise.all([
        api.cameras.schedules(camera.id, controller.signal),
        api.media.list({ camera_id: camera.id, limit: '20' }, controller.signal),
      ]);
      if (controller.signal.aborted || requestId !== detailRequestIdRef.current) return;
      setSchedules(s);
      setRecentCaptures(m);
      setFeaturedCaptureId((prev) => {
        if (!prev || switchedCamera) return m[0]?.id ?? null;
        return m.some((item) => item.id === prev) ? prev : m[0]?.id ?? null;
      });
    } catch (err) {
      if (controller.signal.aborted || requestId !== detailRequestIdRef.current) return;
      setSchedules([]);
      setRecentCaptures([]);
      setFeaturedCaptureId(null);
      setDetailError(err instanceof Error ? err.message : 'Failed to load camera details');
    } finally {
      if (requestId === detailRequestIdRef.current) {
        setDetailLoading(false);
      }
    }
  }, []);

  const load = useCallback(
    async (opts?: { silent?: boolean; signal?: AbortSignal }) => {
      if (!opts?.silent) setLoading(true);
      setError(null);
      try {
        const [c, g] = await Promise.all([
          api.cameras.list(opts?.signal),
          api.grows.list(opts?.signal),
        ]);
        if (opts?.signal?.aborted || !mountedRef.current) return;
        setCameras(c);
        setGrows(g);

        const activeId = selectedCameraIdRef.current;
        if (activeId) {
          const updated = c.find((item) => item.id === activeId) ?? null;
          setSelectedCamera(updated);
          if (!updated) {
            selectedCameraIdRef.current = null;
          }
        } else if (c.length > 0 && !opts?.silent) {
          void loadCameraDetail(c[0]);
        }
      } catch (err) {
        if (opts?.signal?.aborted || !mountedRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load cameras');
      } finally {
        if (!opts?.silent && !opts?.signal?.aborted && mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [loadCameraDetail],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load({ signal: controller.signal });
    return () => {
      controller.abort();
    };
  }, [load]);

  const parsedResW = parseBoundedInt(form.resolution_w, 160, 7680);
  const parsedResH = parseBoundedInt(form.resolution_h, 120, 4320);
  const parsedDeviceIndex =
    form.type === 'usb' ? parseBoundedInt(form.device_index, 0, 64) : null;

  const cameraFormError = useMemo(() => {
    if (!form.name.trim()) return 'Camera name is required.';
    if (form.type !== 'usb' && !form.url.trim()) {
      return `Stream/snapshot URL is required for ${form.type.toUpperCase()} cameras.`;
    }
    if (form.type === 'usb' && parsedDeviceIndex === null) {
      return 'Device index must be a whole number between 0 and 64.';
    }
    if (parsedResW === null || parsedResH === null) {
      return 'Resolution must be whole pixels between 160×120 and 7680×4320.';
    }
    return null;
  }, [form.name, form.type, form.url, parsedDeviceIndex, parsedResW, parsedResH]);

  const parsedInterval = parseBoundedInt(schedFormData.interval_seconds, 10, 604_800);
  const scheduleFormError =
    parsedInterval === null
      ? 'Interval must be a whole number of seconds between 10 and 604800.'
      : null;

  const handleTypeChange = (nextType: Camera['type']) => {
    setForm((prev) => ({
      ...prev,
      type: nextType,
      url: nextType === 'usb' ? '' : prev.url,
      device_index: nextType === 'usb' ? prev.device_index || '0' : '',
    }));
  };

  const handleSave = async () => {
    if (saving || cameraFormError || parsedResW === null || parsedResH === null) return;

    setSaving(true);
    setError(null);
    const payload = {
      name: form.name.trim(),
      type: form.type,
      url: form.type === 'usb' ? null : form.url.trim(),
      device_index: form.type === 'usb' ? parsedDeviceIndex : null,
      resolution_w: parsedResW,
      resolution_h: parsedResH,
      enabled: form.enabled,
    };

    try {
      if (editCamera) {
        const updated = await api.cameras.update(editCamera.id, payload);
        if (selectedCameraIdRef.current === editCamera.id) {
          setSelectedCamera(updated);
        }
        toast.success('Camera updated', `Saved changes to "${payload.name}".`);
      } else {
        const created = await api.cameras.create(payload);
        toast.success('Camera added', `"${payload.name}" is ready for capture schedules.`);
        void loadCameraDetail(created);
      }
      setShowForm(false);
      setEditCamera(null);
      setForm(EMPTY_CAMERA_FORM);
      await load({ silent: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save camera';
      setError(msg);
      toast.error('Failed to save camera', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleCameraEnabled = async (camera: Camera) => {
    if (togglingCamera) return;
    setTogglingCamera(true);
    setError(null);
    const nextEnabled = camera.enabled ? 0 : 1;
    try {
      const updated = await api.cameras.update(camera.id, {
        name: camera.name,
        type: camera.type,
        url: camera.url,
        device_index: camera.device_index,
        resolution_w: camera.resolution_w,
        resolution_h: camera.resolution_h,
        enabled: nextEnabled,
      });
      setCameras((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      if (selectedCameraIdRef.current === updated.id) {
        setSelectedCamera(updated);
      }
      toast.success(
        nextEnabled ? 'Camera enabled' : 'Camera disabled',
        `"${camera.name}" is now ${nextEnabled ? 'active' : 'paused'}.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update camera status';
      setError(msg);
      toast.error('Status update failed', msg);
    } finally {
      setTogglingCamera(false);
    }
  };

  const handleDelete = async (camera: Camera) => {
    const accepted = await confirm({
      title: 'Delete camera?',
      description: `This will permanently delete "${camera.name}" and all of its capture schedules.`,
      confirmLabel: 'Delete',
      variant: 'danger',
    });
    if (!accepted) return;

    setError(null);
    try {
      await api.cameras.delete(camera.id);
      if (selectedCameraIdRef.current === camera.id) {
        detailRequestIdRef.current += 1;
        detailAbortRef.current?.abort();
        selectedCameraIdRef.current = null;
        setSelectedCamera(null);
        setSchedules([]);
        setRecentCaptures([]);
        setFeaturedCaptureId(null);
        setScheduleForm(false);
      }
      toast.success('Camera deleted', `Removed "${camera.name}".`);
      await load({ silent: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to delete camera';
      setError(msg);
      toast.error('Delete failed', msg);
    }
  };

  const handleAddSchedule = async () => {
    if (!selectedCamera || savingSchedule || parsedInterval === null) return;
    setSavingSchedule(true);
    setDetailError(null);
    try {
      await api.cameras.createSchedule(selectedCamera.id, {
        grow_id: schedFormData.grow_id || undefined,
        interval_seconds: parsedInterval,
        enabled: schedFormData.enabled,
      });
      setScheduleForm(false);
      setSchedFormData(EMPTY_SCHEDULE_FORM);
      toast.success(
        'Capture schedule created',
        `Capturing every ${formatInterval(parsedInterval)} on "${selectedCamera.name}".`,
      );
      await loadCameraDetail(selectedCamera);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create capture schedule';
      setDetailError(msg);
      toast.error('Schedule failed', msg);
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleToggleSchedule = async (sched: CaptureSchedule) => {
    setDetailError(null);
    const nextEnabled = sched.enabled ? 0 : 1;
    try {
      await api.cameras.updateSchedule(sched.id, {
        interval_seconds: sched.interval_seconds,
        enabled: nextEnabled,
        grow_id: sched.grow_id,
      });
      toast.success(
        nextEnabled ? 'Schedule resumed' : 'Schedule paused',
        `Every ${formatInterval(sched.interval_seconds)} capture is now ${nextEnabled ? 'active' : 'paused'}.`,
      );
      if (selectedCamera) await loadCameraDetail(selectedCamera);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update schedule';
      setDetailError(msg);
      toast.error('Schedule update failed', msg);
    }
  };

  const handleDeleteSchedule = async (sched: CaptureSchedule) => {
    const accepted = await confirm({
      title: 'Delete capture schedule?',
      description: `Stop capturing every ${formatInterval(sched.interval_seconds)} on this camera?`,
      confirmLabel: 'Delete',
      variant: 'danger',
    });
    if (!accepted) return;

    setDetailError(null);
    try {
      await api.cameras.deleteSchedule(sched.id);
      toast.success('Schedule deleted', 'Removed automated capture schedule.');
      if (selectedCamera) await loadCameraDetail(selectedCamera);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to delete schedule';
      setDetailError(msg);
      toast.error('Delete failed', msg);
    }
  };

  const openEdit = (camera: Camera) => {
    setEditCamera(camera);
    setError(null);
    setForm({
      name: camera.name,
      type: camera.type,
      url: camera.type === 'usb' ? '' : camera.url || '',
      device_index: camera.type === 'usb' ? String(camera.device_index ?? 0) : '',
      resolution_w: String(camera.resolution_w),
      resolution_h: String(camera.resolution_h),
      enabled: camera.enabled,
    });
    setShowForm(true);
  };

  const growsById = useMemo(() => {
    const map = new Map<string, Grow>();
    for (const g of grows) map.set(g.id, g);
    return map;
  }, [grows]);

  const selectableGrows = useMemo(
    () => grows.filter((g) => g.status === 'active' || g.status === 'planning'),
    [grows],
  );

  const enabledCameraCount = useMemo(
    () => cameras.filter((c) => Boolean(c.enabled)).length,
    [cameras],
  );

  const featuredCapture = useMemo(() => {
    if (recentCaptures.length === 0) return null;
    if (!featuredCaptureId) return recentCaptures[0];
    return recentCaptures.find((m) => m.id === featuredCaptureId) ?? recentCaptures[0];
  }, [recentCaptures, featuredCaptureId]);

  const soonestScheduleCountdown = useMemo(() => {
    let soonestMs = Number.POSITIVE_INFINITY;
    let soonestTs: string | null = null;
    for (const s of schedules) {
      if (!s.enabled || !s.next_capture_at) continue;
      const parsed = parseApiTimestamp(s.next_capture_at);
      if (parsed && parsed.getTime() < soonestMs) {
        soonestMs = parsed.getTime();
        soonestTs = s.next_capture_at;
      }
    }
    return soonestTs ? formatCountdown(soonestTs, nowMs) : null;
  }, [schedules, nowMs]);

  return (
    <div className="space-y-6 pio-page-enter">
      {/* Optical Monitoring Console Header */}
      <div className="pio-card p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center shrink-0 shadow-[0_0_24px_-6px_rgba(6,182,212,0.45)]">
              <CameraIcon className="w-5 h-5 text-cyan-400" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-semibold text-slate-100 tracking-tight">
                  Optical Monitoring Console
                </h2>
                <span className="pio-badge bg-emerald-500/10 border-emerald-500/25 text-emerald-300 font-mono">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                  {enabledCameraCount}/{cameras.length} online
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
                Configure chamber optics, automated time-lapse schedules, and live snapshot feeds.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setShowForm(true);
              setEditCamera(null);
              setForm(EMPTY_CAMERA_FORM);
              setError(null);
            }}
            className="pio-btn-primary inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-sm shrink-0"
          >
            <Plus size={15} aria-hidden="true" /> Add Camera
          </button>
        </div>
      </div>

      {/* Inline error banner */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-950/40 backdrop-blur-md px-4 py-3 text-sm text-red-200"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle size={15} className="shrink-0 text-red-400" aria-hidden="true" />
            <span className="break-words">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
            className="p-1 rounded-lg text-red-300 hover:text-red-100 hover:bg-white/[0.06] shrink-0"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Add/Edit Camera Form */}
      {showForm && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave();
          }}
          className="pio-card p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                {editCamera ? `Edit "${editCamera.name}"` : 'Register New Camera'}
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Credentials in stream URLs are automatically masked in the UI.
              </p>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setShowForm(false);
                setEditCamera(null);
              }}
              aria-label="Close camera form"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.06]"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor={`${idPrefix}-name`} className="text-xs font-medium text-slate-300 block">
                Camera Name
              </label>
              <input
                id={`${idPrefix}-name`}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="pio-input w-full px-3.5 py-2 text-sm"
                placeholder="Canopy Overhead Cam"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`${idPrefix}-type`} className="text-xs font-medium text-slate-300 block">
                Stream Type
              </label>
              <select
                id={`${idPrefix}-type`}
                value={form.type}
                onChange={(e) => handleTypeChange(e.target.value as Camera['type'])}
                className="pio-input w-full px-3.5 py-2 text-sm"
              >
                <option value="ip">IP Camera (HTTP snapshot)</option>
                <option value="rtsp">RTSP Stream</option>
                <option value="mjpeg">MJPEG Stream</option>
                <option value="usb">USB Webcam (v4l2)</option>
              </select>
            </div>

            {form.type !== 'usb' ? (
              <div className="sm:col-span-2 space-y-1.5">
                <label htmlFor={`${idPrefix}-url`} className="text-xs font-medium text-slate-300 block">
                  Stream / Snapshot URL
                </label>
                <input
                  id={`${idPrefix}-url`}
                  value={form.url}
                  onChange={(e) => setForm({ ...form, url: e.target.value })}
                  className="pio-input w-full px-3.5 py-2 text-sm font-mono"
                  placeholder="rtsp://camera.local:554/stream1"
                />
              </div>
            ) : (
              <div className="space-y-1.5">
                <label htmlFor={`${idPrefix}-dev`} className="text-xs font-medium text-slate-300 block">
                  Device Index (/dev/videoN)
                </label>
                <input
                  id={`${idPrefix}-dev`}
                  type="number"
                  min={0}
                  max={64}
                  step={1}
                  value={form.device_index}
                  onChange={(e) => setForm({ ...form, device_index: e.target.value })}
                  className="pio-input w-full px-3.5 py-2 text-sm font-mono"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-slate-300 block">
                Resolution (width × height)
              </span>
              <div className="flex gap-2 items-center">
                <input
                  id={`${idPrefix}-res-w`}
                  aria-label="Resolution width"
                  type="number"
                  min={160}
                  max={7680}
                  step={1}
                  value={form.resolution_w}
                  onChange={(e) => setForm({ ...form, resolution_w: e.target.value })}
                  className="pio-input w-full px-3 py-2 text-sm font-mono"
                  placeholder="1920"
                />
                <span className="text-slate-500 font-mono">×</span>
                <input
                  id={`${idPrefix}-res-h`}
                  aria-label="Resolution height"
                  type="number"
                  min={120}
                  max={4320}
                  step={1}
                  value={form.resolution_h}
                  onChange={(e) => setForm({ ...form, resolution_h: e.target.value })}
                  className="pio-input w-full px-3 py-2 text-sm font-mono"
                  placeholder="1080"
                />
              </div>
            </div>

            {editCamera && (
              <div className="flex items-end pb-2">
                <label className="inline-flex items-center gap-2.5 text-xs font-medium text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(form.enabled)}
                    onChange={(e) => setForm({ ...form, enabled: e.target.checked ? 1 : 0 })}
                    className="rounded border-white/20 bg-[#070c14] text-emerald-500 focus:ring-emerald-500"
                  />
                  Camera enabled for scheduled captures
                </label>
              </div>
            )}
          </div>

          {cameraFormError && (
            <p className="text-xs text-amber-300 flex items-center gap-1.5" role="alert">
              <AlertTriangle size={13} aria-hidden="true" />
              {cameraFormError}
            </p>
          )}

          <div className="flex gap-2.5 justify-end pt-2 border-t border-white/[0.06]">
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setShowForm(false);
                setEditCamera(null);
              }}
              className="pio-btn-secondary px-4 py-2 rounded-xl text-sm font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || Boolean(cameraFormError)}
              className="pio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm"
            >
              {saving && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
              {saving ? 'Saving...' : editCamera ? 'Update Camera' : 'Create Camera'}
            </button>
          </div>
        </form>
      )}

      {/* Main Split Console */}
      {loading ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5" aria-label="Loading cameras">
          <div className="space-y-3">
            {Array.from({ length: 3 }).map((_, idx) => (
              <div key={idx} className="pio-card p-4 space-y-3">
                <div className="h-5 w-40 rounded pio-shimmer" />
                <div className="flex gap-2">
                  <div className="h-5 w-14 rounded-full pio-shimmer" />
                  <div className="h-5 w-20 rounded-full pio-shimmer" />
                </div>
                <div className="h-4 w-full rounded pio-shimmer" />
              </div>
            ))}
          </div>
          <div className="lg:col-span-2 pio-card p-5 space-y-4">
            <div className="aspect-video w-full rounded-xl pio-shimmer" />
            <div className="h-24 w-full rounded-xl pio-shimmer" />
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
          {/* Camera Selector Column */}
          <div className="space-y-3">
            {cameras.length === 0 ? (
              <div className="pio-card py-14 px-6 text-center space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center mx-auto">
                  <CameraIcon size={22} className="text-cyan-400/80" aria-hidden="true" />
                </div>
                <p className="text-sm font-medium text-slate-200">No cameras configured</p>
                <p className="text-xs text-slate-400">
                  Add an IP, RTSP, MJPEG, or USB camera to monitor canopy and root zones.
                </p>
              </div>
            ) : (
              cameras.map((cam) => {
                const isSelected = selectedCamera?.id === cam.id;
                const endpointLabel =
                  cam.type === 'usb'
                    ? `/dev/video${cam.device_index ?? 0}`
                    : cam.url
                      ? maskCameraUrl(cam.url)
                      : 'No URL configured';

                return (
                  <button
                    key={cam.id}
                    type="button"
                    onClick={() => void loadCameraDetail(cam)}
                    aria-current={isSelected ? 'true' : undefined}
                    className={`pio-card-interactive w-full text-left p-4 relative overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                      isSelected
                        ? 'border-emerald-400/50 bg-[#0e1928]/95 shadow-[0_12px_36px_rgba(0,0,0,0.45),0_0_24px_-8px_rgba(16,185,129,0.3)]'
                        : ''
                    }`}
                  >
                    {isSelected && (
                      <div
                        aria-hidden="true"
                        className="absolute inset-y-0 left-0 w-1 bg-gradient-to-b from-emerald-400 to-cyan-400"
                      />
                    )}

                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${
                            cam.enabled
                              ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                              : 'bg-white/[0.04] border-white/[0.08] text-slate-500'
                          }`}
                        >
                          <CameraIcon size={15} aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                          <span className="text-sm font-semibold text-slate-100 block truncate">
                            {cam.name}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider border ${
                                CAMERA_TYPE_BADGE[cam.type]
                              }`}
                            >
                              {cam.type}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                                cam.enabled
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                  : 'bg-slate-500/15 text-slate-400 border-slate-500/25'
                              }`}
                            >
                              {cam.enabled ? 'Enabled' : 'Disabled'}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-white/[0.05] text-slate-300 border border-white/[0.08]">
                              {cam.resolution_w}×{cam.resolution_h}
                            </span>
                          </div>
                        </div>
                      </div>
                      <ChevronRight
                        size={15}
                        aria-hidden="true"
                        className={`shrink-0 mt-1 transition-transform ${
                          isSelected ? 'text-emerald-400 translate-x-0.5' : 'text-slate-600'
                        }`}
                      />
                    </div>

                    <div className="mt-3 px-2.5 py-1.5 rounded-lg bg-black/35 border border-white/[0.05] font-mono text-[11px] text-slate-400 truncate">
                      {endpointLabel}
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Camera Detail Workspace */}
          {selectedCamera ? (
            <div className="lg:col-span-2 space-y-5">
              {/* Featured Latest Capture Hero Preview + Camera Metadata */}
              <div className="pio-card overflow-hidden">
                {/* Header toolbar */}
                <div className="px-5 py-4 border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <h3 className="text-base font-semibold text-slate-100 truncate">
                      {selectedCamera.name}
                    </h3>
                    <span
                      className={`pio-badge text-[11px] ${
                        selectedCamera.enabled
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          : 'bg-slate-500/15 text-slate-400 border-slate-500/25'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          selectedCamera.enabled
                            ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]'
                            : 'bg-slate-500'
                        }`}
                        aria-hidden="true"
                      />
                      {selectedCamera.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                    <span
                      className={`pio-badge uppercase text-[10px] ${CAMERA_TYPE_BADGE[selectedCamera.type]}`}
                    >
                      {selectedCamera.type}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={detailLoading}
                      onClick={() => void loadCameraDetail(selectedCamera)}
                      className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
                      title="Refresh camera captures and schedules"
                    >
                      <RefreshCw
                        size={12}
                        className={detailLoading ? 'animate-spin' : ''}
                        aria-hidden="true"
                      />
                      Refresh
                    </button>
                    <button
                      type="button"
                      disabled={togglingCamera}
                      onClick={() => void handleToggleCameraEnabled(selectedCamera)}
                      aria-label={
                        selectedCamera.enabled
                          ? `Disable camera ${selectedCamera.name}`
                          : `Enable camera ${selectedCamera.name}`
                      }
                      className={`pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium ${
                        selectedCamera.enabled ? 'text-emerald-300 border-emerald-500/25' : ''
                      }`}
                    >
                      {selectedCamera.enabled ? (
                        <Power size={12} aria-hidden="true" />
                      ) : (
                        <PowerOff size={12} aria-hidden="true" />
                      )}
                      {selectedCamera.enabled ? 'Disable' : 'Enable'}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(selectedCamera)}
                      className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
                    >
                      <Pencil size={12} aria-hidden="true" /> Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(selectedCamera)}
                      className="pio-btn-danger inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
                    >
                      <Trash2 size={12} aria-hidden="true" /> Delete
                    </button>
                  </div>
                </div>

                {/* Featured Latest Capture Hero Viewport */}
                <div className="p-5 space-y-4">
                  <div className="relative rounded-2xl overflow-hidden bg-[#050910] border border-white/[0.08] aspect-video flex items-center justify-center">
                    {detailLoading && !featuredCapture ? (
                      <div className="w-full h-full pio-shimmer" />
                    ) : featuredCapture ? (
                      <>
                        <img
                          src={api.media.fileUrl(featuredCapture.id)}
                          alt={
                            featuredCapture.original_name ||
                            `Latest capture from ${selectedCamera.name}`
                          }
                          className="w-full h-full object-contain bg-black"
                        />
                        {/* Top overlay chips */}
                        <div className="absolute top-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/70 backdrop-blur-md border border-white/15 text-[11px] font-medium text-emerald-300">
                            <Radio size={11} className="text-emerald-400" aria-hidden="true" />
                            {featuredCapture.id === recentCaptures[0]?.id
                              ? 'Latest Capture'
                              : 'Selected Frame'}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span className="px-2.5 py-1 rounded-full bg-black/70 backdrop-blur-md border border-white/15 text-[11px] font-mono text-slate-200">
                              {featuredCapture.width && featuredCapture.height
                                ? `${featuredCapture.width}×${featuredCapture.height}`
                                : `${selectedCamera.resolution_w}×${selectedCamera.resolution_h}`}
                            </span>
                            <span className="px-2.5 py-1 rounded-full bg-black/70 backdrop-blur-md border border-white/15 text-[11px] font-mono text-slate-300">
                              {formatBytes(featuredCapture.size)}
                            </span>
                          </div>
                        </div>

                        {/* Bottom gradient metadata bar */}
                        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/50 to-transparent px-4 py-3 flex flex-wrap items-end justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-mono text-slate-100 truncate">
                              {formatLocalDateTime(featuredCapture.captured_at) ||
                                featuredCapture.captured_at}
                            </p>
                            <p className="text-[11px] text-slate-400">
                              {formatRelativeTime(featuredCapture.captured_at, nowMs)}
                              {featuredCapture.original_name
                                ? ` · ${featuredCapture.original_name}`
                                : ''}
                            </p>
                          </div>
                          {soonestScheduleCountdown ? (
                            <span className="pio-badge bg-emerald-500/20 border-emerald-400/40 text-emerald-200 font-mono text-[11px]">
                              <Timer size={11} aria-hidden="true" />
                              {soonestScheduleCountdown}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setScheduleForm(true);
                                setSchedFormData(EMPTY_SCHEDULE_FORM);
                              }}
                              className="pio-btn-primary inline-flex items-center gap-1 px-3 py-1 rounded-lg text-xs"
                            >
                              <Plus size={12} aria-hidden="true" /> Schedule Capture
                            </button>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="text-center px-6 py-8 space-y-3">
                        <div className="w-12 h-12 rounded-2xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mx-auto">
                          <ImageIcon size={22} className="text-slate-500" aria-hidden="true" />
                        </div>
                        <div>
                          <p className="text-sm font-medium text-slate-200">No snapshots captured yet</p>
                          <p className="text-xs text-slate-500 mt-1 max-w-sm">
                            Add an active capture schedule below to start collecting automated frames from this camera.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setScheduleForm(true);
                            setSchedFormData(EMPTY_SCHEDULE_FORM);
                          }}
                          className="pio-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs"
                        >
                          <Plus size={13} aria-hidden="true" /> Create Capture Schedule
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Camera Hardware Specs Bar */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                    <div className="pio-panel px-3.5 py-2.5">
                      <span className="text-[10px] uppercase tracking-wider text-slate-500 block">
                        Resolution
                      </span>
                      <span className="font-mono text-slate-200 font-medium mt-0.5 block">
                        {selectedCamera.resolution_w} × {selectedCamera.resolution_h} px
                      </span>
                    </div>
                    <div className="pio-panel px-3.5 py-2.5 sm:col-span-2">
                      <span className="text-[10px] uppercase tracking-wider text-slate-500 block">
                        {selectedCamera.type === 'usb' ? 'Linux Device Path' : 'Endpoint URL (Masked)'}
                      </span>
                      <span className="font-mono text-slate-200 mt-0.5 block break-all">
                        {selectedCamera.type === 'usb'
                          ? `/dev/video${selectedCamera.device_index ?? 0}`
                          : selectedCamera.url
                            ? maskCameraUrl(selectedCamera.url)
                            : '—'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {detailError && (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-2 rounded-xl border border-red-500/30 bg-red-950/40 px-4 py-2.5 text-xs text-red-200"
                >
                  <div className="flex items-center gap-2">
                    <AlertTriangle size={14} className="shrink-0 text-red-400" aria-hidden="true" />
                    <span>{detailError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDetailError(null)}
                    aria-label="Dismiss detail error"
                    className="p-1 text-red-300 hover:text-red-100"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              )}

              {/* Capture Schedules Card */}
              <div className="pio-card p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Clock size={15} className="text-emerald-400" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-slate-100">Capture Schedules</h3>
                    <span className="pio-badge bg-white/[0.04] border-white/[0.08] text-slate-400 font-mono text-[11px]">
                      {schedules.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setScheduleForm(true);
                      setSchedFormData(EMPTY_SCHEDULE_FORM);
                    }}
                    className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-emerald-300 border-emerald-500/25 hover:border-emerald-500/45"
                  >
                    <Plus size={12} aria-hidden="true" /> Add Schedule
                  </button>
                </div>

                {scheduleForm && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleAddSchedule();
                    }}
                    className="pio-panel p-4 space-y-3.5 border-white/[0.1]"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`${idPrefix}-sched-interval`}
                          className="text-xs font-medium text-slate-300 block"
                        >
                          Interval (seconds, min 10)
                        </label>
                        <input
                          id={`${idPrefix}-sched-interval`}
                          type="number"
                          min={10}
                          max={604800}
                          step={1}
                          value={schedFormData.interval_seconds}
                          onChange={(e) =>
                            setSchedFormData({ ...schedFormData, interval_seconds: e.target.value })
                          }
                          className="pio-input w-full px-3 py-2 text-sm font-mono"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`${idPrefix}-sched-grow`}
                          className="text-xs font-medium text-slate-300 block"
                        >
                          Link to Grow
                        </label>
                        <select
                          id={`${idPrefix}-sched-grow`}
                          value={schedFormData.grow_id}
                          onChange={(e) =>
                            setSchedFormData({ ...schedFormData, grow_id: e.target.value })
                          }
                          className="pio-input w-full px-3 py-2 text-sm"
                        >
                          <option value="">None (unlinked)</option>
                          {selectableGrows.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name} ({g.status})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    {scheduleFormError && (
                      <p className="text-xs text-amber-300 flex items-center gap-1.5" role="alert">
                        <AlertTriangle size={12} aria-hidden="true" />
                        {scheduleFormError}
                      </p>
                    )}
                    <div className="flex gap-2 justify-end">
                      <button
                        type="button"
                        disabled={savingSchedule}
                        onClick={() => setScheduleForm(false)}
                        className="pio-btn-secondary px-3 py-1.5 rounded-xl text-xs font-medium"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={savingSchedule || Boolean(scheduleFormError)}
                        className="pio-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs"
                      >
                        {savingSchedule && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
                        {savingSchedule ? 'Creating...' : 'Create Schedule'}
                      </button>
                    </div>
                  </form>
                )}

                {detailLoading && schedules.length === 0 ? (
                  <div className="space-y-2">
                    <div className="h-14 rounded-xl pio-shimmer" />
                    <div className="h-14 rounded-xl pio-shimmer" />
                  </div>
                ) : schedules.length === 0 ? (
                  <div className="pio-panel py-6 px-4 text-center">
                    <p className="text-xs text-slate-500">
                      No capture schedules configured for this camera.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {schedules.map((s) => {
                      const linkedGrow = s.grow_id ? growsById.get(s.grow_id) : undefined;
                      const countdown = s.enabled ? formatCountdown(s.next_capture_at, nowMs) : null;

                      return (
                        <div
                          key={s.id}
                          className="pio-panel px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:border-white/[0.11] transition-colors"
                        >
                          <div className="min-w-0 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="pio-badge bg-cyan-500/15 border-cyan-500/30 text-cyan-200 font-mono text-xs">
                                <Clock size={11} aria-hidden="true" />
                                Every {formatInterval(s.interval_seconds)}
                              </span>
                              {s.enabled ? (
                                <span className="pio-badge bg-emerald-500/15 border-emerald-500/30 text-emerald-200 font-mono text-[11px]">
                                  <Timer size={11} aria-hidden="true" />
                                  {countdown || 'Active'}
                                </span>
                              ) : (
                                <span className="pio-badge bg-slate-500/15 border-slate-500/25 text-slate-400 text-[11px]">
                                  Paused
                                </span>
                              )}
                              {s.grow_id && (
                                <span className="pio-badge bg-white/[0.04] border-white/[0.09] text-slate-300 text-[11px]">
                                  <Sprout size={11} className="text-emerald-400" aria-hidden="true" />
                                  {linkedGrow?.name || `grow ${s.grow_id.slice(0, 8)}`}
                                </span>
                              )}
                            </div>
                            {s.last_capture_at && (
                              <div className="text-[11px] font-mono text-slate-500">
                                Last capture: {formatLocalDateTime(s.last_capture_at) || s.last_capture_at}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => void handleToggleSchedule(s)}
                              aria-label={
                                s.enabled ? 'Disable capture schedule' : 'Enable capture schedule'
                              }
                              title={s.enabled ? 'Pause schedule' : 'Resume schedule'}
                              className={`p-2 rounded-xl border transition-colors ${
                                s.enabled
                                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/25'
                                  : 'bg-white/[0.04] border-white/[0.08] text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {s.enabled ? <Power size={13} aria-hidden="true" /> : <PowerOff size={13} aria-hidden="true" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSchedule(s)}
                              aria-label="Delete capture schedule"
                              title="Delete schedule"
                              className="p-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-slate-400 hover:text-red-400 hover:border-red-500/30 hover:bg-red-500/10 transition-colors"
                            >
                              <Trash2 size={13} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Recent Captures Filmstrip */}
              <div className="pio-card p-5 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ImageIcon size={15} className="text-emerald-400" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-slate-100">Recent Captures</h3>
                    <span className="pio-badge bg-white/[0.04] border-white/[0.08] text-slate-400 font-mono text-[11px]">
                      {recentCaptures.length}
                    </span>
                  </div>
                  {recentCaptures.length > 0 && (
                    <span className="text-[11px] text-slate-500">
                      Click any frame to inspect above
                    </span>
                  )}
                </div>

                {detailLoading && recentCaptures.length === 0 ? (
                  <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2.5">
                    {Array.from({ length: 5 }).map((_, idx) => (
                      <div key={idx} className="aspect-square rounded-xl pio-shimmer" />
                    ))}
                  </div>
                ) : recentCaptures.length === 0 ? (
                  <div className="pio-panel py-6 px-4 text-center">
                    <p className="text-xs text-slate-500">No captures recorded yet</p>
                  </div>
                ) : (
                  <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2.5">
                    {recentCaptures.map((m, idx) => {
                      const capturedLabel = formatLocalDateTime(m.captured_at) || m.captured_at;
                      const isActiveFrame = featuredCapture?.id === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setFeaturedCaptureId(m.id)}
                          aria-pressed={isActiveFrame}
                          aria-label={`Inspect capture from ${capturedLabel}`}
                          className={`aspect-square rounded-xl overflow-hidden relative group border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                            isActiveFrame
                              ? 'border-emerald-400 ring-2 ring-emerald-500/35'
                              : 'border-white/[0.08] hover:border-white/25'
                          }`}
                        >
                          <img
                            src={api.media.fileUrl(m.id)}
                            alt={m.original_name || `Capture from ${capturedLabel}`}
                            className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                            loading="lazy"
                          />
                          {idx === 0 && (
                            <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-emerald-500/90 text-slate-950 text-[9px] font-bold uppercase tracking-wider">
                              Latest
                            </span>
                          )}
                          <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent px-2 py-1.5 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity">
                            <span className="text-[10px] font-mono text-slate-200 block truncate">
                              {capturedLabel}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : cameras.length > 0 ? (
            <div className="lg:col-span-2 pio-card py-20 px-6 text-center space-y-2">
              <CameraIcon size={28} className="text-slate-600 mx-auto" aria-hidden="true" />
              <p className="text-sm font-medium text-slate-300">Select a camera to inspect</p>
              <p className="text-xs text-slate-500">
                View latest snapshots, hardware specs, and automated capture schedules.
              </p>
            </div>
          ) : null}
        </div>
      )}

      {confirmDialog}
    </div>
  );
}
