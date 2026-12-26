import { useState, useEffect, useCallback, useMemo, useRef, useId } from 'react';
import { api } from '../hooks/useApi';
import { useNow } from '../hooks/useNow';
import { useSensorStore } from '../stores/sensorStore';
import { toast } from '../stores/toastStore';
import type { ActuatorSchedule, Grow, GrowDetail, Sensor } from '../types';
import { useConfirm } from './ConfirmDialog';
import { parseBinaryState } from '../utils/format';
import {
  CalendarClock,
  Plus,
  Trash2,
  ChevronDown,
  ChevronUp,
  Wifi,
  WifiOff,
  Timer,
  Infinity as InfinityIcon,
  Pencil,
  X,
  Check,
  AlertTriangle,
  RefreshCw,
  Sprout,
  Layers,
  Activity,
} from 'lucide-react';

interface ScheduleFormState {
  name: string;
  mode: 'duty_cycle' | 'continuous';
  interval_seconds: string;
  on_seconds: string;
  grow_id: string;
  phase_id: string;
  priority: string;
  enabled: number;
}

const EMPTY_FORM: ScheduleFormState = {
  name: '',
  mode: 'duty_cycle',
  interval_seconds: '30',
  on_seconds: '5',
  grow_id: '',
  phase_id: '',
  priority: '0',
  enabled: 1,
};

const DUTY_PRESETS = [
  { label: 'Mist', on: 5, interval: 30 },
  { label: 'Cycle', on: 15, interval: 60 },
  { label: 'Long cycle', on: 60, interval: 300 },
];

const NON_NEG_INT_RE = /^\d+$/;
const SIGNED_INT_RE = /^-?\d+$/;

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

interface DutyCycleTrackProps {
  safeInterval: number;
  safeOn: number;
  offSeconds: number;
  pct: number;
  playhead?: {
    playheadPct: number;
    elapsedSec: number;
    inOnPhase: boolean;
    remainingSec: number;
  };
}

function DutyCycleTrack({ safeInterval, safeOn, offSeconds, pct, playhead }: DutyCycleTrackProps) {
  const showBoundaryTick = safeInterval > 0 && safeOn > 0 && safeOn < safeInterval && pct >= 14 && pct <= 86;

  return (
    <div className="mt-2.5 space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
        <div className="flex flex-wrap items-center gap-2">
          {safeInterval > 0 ? (
            <>
              <span className="inline-flex items-center gap-1 text-emerald-300">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                {safeOn}s ON
              </span>
              <span className="text-slate-600">/</span>
              <span className="text-slate-400">{offSeconds}s COOLDOWN</span>
              <span className="px-1.5 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.07] text-[10px] text-slate-300">
                {Math.round(pct)}% duty
              </span>
            </>
          ) : (
            <span className="text-red-400">Invalid interval</span>
          )}
        </div>

        {playhead && safeInterval > 0 && (
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] font-mono font-medium transition-colors ${
              playhead.inOnPhase
                ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300'
                : 'bg-cyan-500/10 border-cyan-500/25 text-cyan-300'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                playhead.inOnPhase
                  ? 'bg-emerald-400 animate-pulse'
                  : 'bg-cyan-400/80'
              }`}
              aria-hidden="true"
            />
            {playhead.inOnPhase ? 'ON' : 'COOLDOWN'} · {playhead.elapsedSec}s/{safeInterval}s
            <span className="hidden sm:inline text-slate-400">({playhead.remainingSec}s left)</span>
          </span>
        )}
      </div>

      {/* Timeline Track */}
      <div
        className="relative h-3.5 rounded-lg bg-[#050a12] border border-white/[0.08] overflow-hidden shadow-[inset_0_1px_3px_rgba(0,0,0,0.65)]"
        aria-label={
          safeInterval > 0
            ? `Duty cycle: ${safeOn} seconds ON, ${offSeconds} seconds cooldown, ${Math.round(pct)} percent`
            : 'Invalid duty cycle interval'
        }
      >
        {/* Subtle quarter ticks */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 grid grid-cols-4 divide-x divide-white/[0.05]"
        >
          <span />
          <span />
          <span />
          <span />
        </div>

        {/* Active ON Fill */}
        {safeInterval > 0 && pct > 0 && (
          <div
            className={`relative h-full transition-all duration-300 ${
              playhead?.inOnPhase
                ? 'bg-gradient-to-r from-emerald-600/90 via-emerald-500 to-emerald-300 shadow-[0_0_20px_rgba(16,185,129,0.7)]'
                : 'bg-gradient-to-r from-emerald-700/80 via-emerald-500/85 to-emerald-400/90 shadow-[0_0_14px_rgba(16,185,129,0.4)]'
            } ${pct < 100 ? 'border-r border-emerald-200/70' : ''}`}
            style={{ width: `${pct}%` }}
          />
        )}

        {/* Live Moving Playhead */}
        {playhead && safeInterval > 0 && (
          <div
            aria-hidden="true"
            style={{ left: `${playhead.playheadPct}%` }}
            className={`pointer-events-none absolute top-0 bottom-0 -translate-x-1/2 flex items-center ${
              playhead.elapsedSec === 0
                ? ''
                : 'transition-[left] duration-700 ease-linear motion-reduce:transition-none'
            }`}
          >
            <div
              className={`w-[2px] h-full ${
                playhead.inOnPhase
                  ? 'bg-white shadow-[0_0_10px_rgba(255,255,255,0.95),0_0_16px_rgba(52,211,153,0.9)]'
                  : 'bg-cyan-300 shadow-[0_0_8px_rgba(34,211,238,0.85)]'
              }`}
            />
          </div>
        )}
      </div>

      {/* Tick Labels */}
      {safeInterval > 0 && (
        <div className="relative flex items-center justify-between text-[10px] font-mono text-slate-500 select-none">
          <span>0s</span>
          {showBoundaryTick && (
            <span
              className="absolute -translate-x-1/2 text-emerald-400/80"
              style={{ left: `${pct}%` }}
            >
              {safeOn}s
            </span>
          )}
          <span>{safeInterval}s</span>
        </div>
      )}
    </div>
  );
}

function LiveDutyCycleVisualizer({
  safeInterval,
  safeOn,
  offSeconds,
  pct,
}: Omit<DutyCycleTrackProps, 'playhead'>) {
  const now = useNow(1_000);
  const cycleMs = safeInterval * 1000;
  const elapsedMs = now % cycleMs;
  const elapsedSec = Math.floor(elapsedMs / 1000);
  const playheadPct = Math.min(Math.max((elapsedMs / cycleMs) * 100, 0), 100);
  const inOnPhase = safeOn > 0 && (safeOn >= safeInterval || elapsedMs < safeOn * 1000);
  const remainingSec = inOnPhase
    ? Math.max(1, Math.ceil((Math.min(safeOn, safeInterval) * 1000 - elapsedMs) / 1000))
    : Math.max(1, Math.ceil((cycleMs - elapsedMs) / 1000));

  return (
    <DutyCycleTrack
      safeInterval={safeInterval}
      safeOn={safeOn}
      offSeconds={offSeconds}
      pct={pct}
      playhead={{ playheadPct, elapsedSec, inOnPhase, remainingSec }}
    />
  );
}

function DutyCycleBar({
  interval,
  onTime,
  live = false,
}: {
  interval: number;
  onTime: number;
  live?: boolean;
}) {
  const safeInterval = Number.isFinite(interval) && interval > 0 ? interval : 0;
  const safeOn = Number.isFinite(onTime) && onTime >= 0 ? onTime : 0;
  const pct = safeInterval > 0 ? Math.min(Math.max((safeOn / safeInterval) * 100, 0), 100) : 0;
  const offSeconds = safeInterval > 0 ? Math.max(safeInterval - safeOn, 0) : 0;

  if (live && safeInterval > 0) {
    return (
      <LiveDutyCycleVisualizer
        safeInterval={safeInterval}
        safeOn={safeOn}
        offSeconds={offSeconds}
        pct={pct}
      />
    );
  }

  return (
    <DutyCycleTrack
      safeInterval={safeInterval}
      safeOn={safeOn}
      offSeconds={offSeconds}
      pct={pct}
    />
  );
}

export function SchedulesPage() {
  const { confirm, dialog } = useConfirm();
  const formId = useId();

  const sensors = useSensorStore((s) => s.sensors);
  const setSensors = useSensorStore((s) => s.setSensors);
  const liveValues = useSensorStore((s) => s.liveValues);
  const connected = useSensorStore((s) => s.connected);

  const [schedules, setSchedules] = useState<ActuatorSchedule[]>([]);
  const [grows, setGrows] = useState<Grow[]>([]);
  const [growDetail, setGrowDetail] = useState<GrowDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [expanded, setExpanded] = useState<string | null>(null);
  const [showForm, setShowForm] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [editGrowFallbackName, setEditGrowFallbackName] = useState<string | null>(null);
  const [form, setForm] = useState<ScheduleFormState>(EMPTY_FORM);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const actuators = useMemo(
    () => Array.from(sensors.values()).filter((s) => s.type === 'actuator'),
    [sensors],
  );

  const controllableActuators = useMemo(
    () => actuators.filter((a) => Boolean(a.command_topic && a.command_topic.trim())),
    [actuators],
  );

  const growById = useMemo(() => {
    const map = new Map<string, Grow>();
    for (const g of grows) {
      map.set(g.id, g);
    }
    return map;
  }, [grows]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const [all, scheds, gs] = await Promise.all([
          api.sensors.list(signal),
          api.schedules.list(undefined, signal),
          api.grows.list(signal),
        ]);
        if (signal?.aborted || !mountedRef.current) return;
        setSensors(all);
        setSchedules(scheds);
        setGrows(gs);
      } catch (err) {
        if (signal?.aborted || isAbortError(err) || !mountedRef.current) return;
        setError(getErrorMessage(err, 'Failed to load actuator schedules.'));
      } finally {
        if (!signal?.aborted && mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [setSensors],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => {
      controller.abort();
    };
  }, [load]);

  useEffect(() => {
    if (!form.grow_id) {
      setGrowDetail(null);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;

    api.grows
      .get(form.grow_id, controller.signal)
      .then((detail) => {
        if (!cancelled && mountedRef.current) {
          setGrowDetail(detail);
        }
      })
      .catch((err) => {
        if (!cancelled && !isAbortError(err) && mountedRef.current) {
          setGrowDetail(null);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [form.grow_id]);

  const getState = (a: Sensor): boolean => {
    const live = liveValues.get(a.id);
    const raw = live?.value ?? a.last_value_text ?? a.last_value;
    return parseBinaryState(raw) === 'ON';
  };

  const schedulesFor = useCallback(
    (actuatorId: string) =>
      schedules.filter((s) => s.actuator_id === actuatorId).sort((a, b) => b.priority - a.priority),
    [schedules],
  );

  const isScheduleGrowInactive = useCallback(
    (sched: ActuatorSchedule): boolean => {
      if (!sched.grow_id) return false;
      const grow = growById.get(sched.grow_id);
      return Boolean(grow && grow.status !== 'active');
    },
    [growById],
  );

  const topCandidateSchedule = (actuatorId: string): ActuatorSchedule | null => {
    const scheds = schedulesFor(actuatorId);
    const eligible = scheds.find((s) => Boolean(s.enabled) && !isScheduleGrowInactive(s));
    return eligible || null;
  };

  const kpiStats = useMemo(() => {
    const total = schedules.length;
    const active = schedules.filter((s) => Boolean(s.enabled) && !isScheduleGrowInactive(s)).length;
    const enabled = schedules.filter((s) => Boolean(s.enabled)).length;
    return { total, active, enabled };
  }, [schedules, isScheduleGrowInactive]);

  const startCreate = (actuatorId: string) => {
    setEditId(null);
    setEditGrowFallbackName(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setShowForm(actuatorId);
    setExpanded(actuatorId);
  };

  const handleHeaderNewSchedule = () => {
    if (controllableActuators.length === 0) return;
    const expandedControllable = controllableActuators.find((a) => a.id === expanded);
    const target = expandedControllable ?? controllableActuators[0];
    startCreate(target.id);
  };

  const startEdit = (sched: ActuatorSchedule) => {
    setEditId(sched.id);
    setEditGrowFallbackName(sched.grow_name);
    setForm({
      name: sched.name,
      mode: sched.mode,
      interval_seconds: String(sched.interval_seconds),
      on_seconds: String(sched.on_seconds),
      grow_id: sched.grow_id || '',
      phase_id: sched.phase_id || '',
      priority: String(sched.priority),
      enabled: sched.enabled,
    });
    setFormError(null);
    setShowForm(sched.actuator_id);
    setExpanded(sched.actuator_id);
  };

  const closeForm = () => {
    setShowForm(null);
    setEditId(null);
    setEditGrowFallbackName(null);
    setForm(EMPTY_FORM);
    setFormError(null);
  };

  const validation = useMemo(() => {
    const trimmedName = form.name.trim();
    const intervalTrimmed = form.interval_seconds.trim();
    const onTrimmed = form.on_seconds.trim();
    const priorityTrimmed = form.priority.trim();

    const intervalInt = NON_NEG_INT_RE.test(intervalTrimmed) ? Number(intervalTrimmed) : NaN;
    const onInt = NON_NEG_INT_RE.test(onTrimmed) ? Number(onTrimmed) : NaN;
    const priorityInt = SIGNED_INT_RE.test(priorityTrimmed) ? Number(priorityTrimmed) : NaN;

    let errorMessage: string | null = null;
    if (!Number.isInteger(priorityInt)) {
      errorMessage = 'Priority must be a whole number.';
    } else if (form.mode === 'duty_cycle') {
      if (!Number.isInteger(intervalInt) || intervalInt < 1) {
        errorMessage = 'Cycle interval must be a whole number of at least 1 second.';
      } else if (!Number.isInteger(onInt) || onInt < 0 || onInt > intervalInt) {
        errorMessage =
          'ON duration must be a whole number between 0 seconds and the cycle interval.';
      }
    }

    return {
      trimmedName,
      intervalInt: Number.isInteger(intervalInt) ? intervalInt : 0,
      onInt: Number.isInteger(onInt) ? onInt : 0,
      priorityInt: Number.isInteger(priorityInt) ? priorityInt : 0,
      invalid: !trimmedName || errorMessage !== null,
      errorMessage,
    };
  }, [form]);

  const save = async (actuatorId: string) => {
    if (saving) return;
    if (validation.invalid) {
      setFormError(validation.errorMessage || 'Schedule name is required.');
      return;
    }

    const isUpdate = Boolean(editId);
    const actuatorName = sensors.get(actuatorId)?.name || actuatorId;

    setSaving(true);
    setFormError(null);
    setError(null);
    try {
      const data = {
        name: validation.trimmedName,
        mode: form.mode,
        interval_seconds: form.mode === 'duty_cycle' ? validation.intervalInt : 30,
        on_seconds: form.mode === 'duty_cycle' ? validation.onInt : 0,
        actuator_id: actuatorId,
        grow_id: form.grow_id || null,
        phase_id: form.grow_id && form.phase_id ? form.phase_id : null,
        priority: validation.priorityInt,
        enabled: form.enabled,
      };
      if (editId) {
        await api.schedules.update(editId, data);
      } else {
        await api.schedules.create(data);
      }
      toast.success(
        isUpdate ? 'Schedule updated' : 'Schedule created',
        isUpdate
          ? `Saved changes to "${validation.trimmedName}".`
          : `Added "${validation.trimmedName}" to ${actuatorName}.`,
      );
      closeForm();
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, `Failed to ${isUpdate ? 'update' : 'create'} schedule.`);
      setFormError(msg);
      toast.error(`Failed to ${isUpdate ? 'update' : 'create'} schedule`, msg);
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleDelete = async (sched: ActuatorSchedule) => {
    if (saving) return;
    const accepted = await confirm({
      title: `Delete schedule "${sched.name}"?`,
      description: `This removes the schedule from ${sched.actuator_name}.`,
      confirmLabel: 'Delete Schedule',
      variant: 'danger',
    });
    if (!accepted) return;

    setSaving(true);
    setError(null);
    try {
      await api.schedules.delete(sched.id);
      if (editId === sched.id) closeForm();
      toast.success('Schedule deleted', `Removed "${sched.name}" from ${sched.actuator_name}.`);
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, `Failed to delete schedule "${sched.name}".`);
      setError(msg);
      toast.error('Delete failed', msg);
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleToggle = async (sched: ActuatorSchedule) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    const willEnable = !sched.enabled;
    try {
      await api.schedules.toggle(sched.id);
      toast.success(
        willEnable ? 'Schedule enabled' : 'Schedule paused',
        `"${sched.name}" is now ${willEnable ? 'enabled' : 'disabled'}.`,
      );
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, `Failed to toggle schedule "${sched.name}".`);
      setError(msg);
      toast.error('Toggle failed', msg);
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const growOptions = useMemo(() => {
    const activeGrows = grows.filter((g) => g.status === 'active');
    const options = activeGrows.map((g) => ({ id: g.id, label: g.name }));
    if (form.grow_id && !options.some((opt) => opt.id === form.grow_id)) {
      const referenced = growById.get(form.grow_id);
      const label = referenced
        ? `${referenced.name} (${referenced.status})`
        : editGrowFallbackName
          ? `${editGrowFallbackName} (inactive)`
          : `${form.grow_id} (inactive)`;
      options.unshift({ id: form.grow_id, label });
    }
    return options;
  }, [grows, growById, form.grow_id, editGrowFallbackName]);

  return (
    <div className="space-y-6">
      {dialog}

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="flex items-center justify-center w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500/20 to-cyan-500/15 border border-emerald-400/25 shadow-[0_0_24px_-6px_rgba(16,185,129,0.45)] shrink-0 mt-0.5">
            <CalendarClock className="w-5 h-5 text-emerald-300" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-semibold text-slate-50 tracking-tight">
                Actuator Schedules
              </h2>
              <span className="pio-badge font-mono text-[11px] bg-emerald-500/10 border-emerald-500/25 text-emerald-300">
                <Activity size={11} aria-hidden="true" />
                {kpiStats.active} Active
              </span>
              <span className="pio-badge font-mono text-[11px] bg-white/[0.05] border-white/[0.1] text-slate-300">
                <Layers size={11} aria-hidden="true" />
                {kpiStats.total} Total
              </span>
              <span
                className={`pio-badge font-mono text-[11px] ${
                  connected
                    ? 'bg-cyan-500/10 border-cyan-500/25 text-cyan-300'
                    : 'bg-red-500/10 border-red-500/25 text-red-300'
                }`}
              >
                {connected ? <Wifi size={11} aria-hidden="true" /> : <WifiOff size={11} aria-hidden="true" />}
                {connected ? 'MQTT Live' : 'Disconnected'}
              </span>
            </div>
            <p className="text-sm text-slate-400 mt-1 max-w-2xl">
              Precision duty-cycle programs for chamber hardware. Schedules evaluate by priority
              among enabled rules whose bound grow and protocol phase are active.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleHeaderNewSchedule}
          disabled={saving || controllableActuators.length === 0}
          title={
            controllableActuators.length === 0
              ? 'No controllable actuators with a command topic available'
              : 'Create a new actuator schedule'
          }
          className="pio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm"
        >
          <Plus size={15} aria-hidden="true" />
          New Schedule
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200 backdrop-blur-md"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle size={16} className="shrink-0 text-red-400" aria-hidden="true" />
            <span className="break-words">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs shrink-0"
          >
            <RefreshCw size={12} aria-hidden="true" /> Retry
          </button>
        </div>
      )}

      {loading && actuators.length === 0 ? (
        <div className="space-y-3">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="pio-card p-5 space-y-3">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-3 h-3 rounded-full pio-shimmer" />
                  <div className="space-y-2">
                    <div className="h-4 w-40 rounded-md pio-shimmer" />
                    <div className="h-3 w-56 rounded-md pio-shimmer" />
                  </div>
                </div>
                <div className="h-6 w-24 rounded-full pio-shimmer" />
              </div>
            </div>
          ))}
        </div>
      ) : actuators.length === 0 ? (
        <div className="pio-card flex flex-col items-center justify-center py-20 px-6 text-center">
          <div className="flex items-center justify-center w-14 h-14 rounded-2xl bg-white/[0.04] border border-white/[0.08] mb-4">
            <CalendarClock className="w-7 h-7 text-slate-500" aria-hidden="true" />
          </div>
          <p className="text-slate-200 font-medium">No actuators discovered</p>
          <p className="text-xs text-slate-500 mt-1.5 max-w-sm">
            Actuators will appear here once Node-RED publishes discovery topics over MQTT.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {actuators.map((a) => {
            const isOn = getState(a);
            const hasCommandTopic = Boolean(a.command_topic && a.command_topic.trim());
            const scheds = schedulesFor(a.id);
            const enabledScheds = scheds.filter((s) => Boolean(s.enabled));
            const topEligible = topCandidateSchedule(a.id);
            const isExpanded = expanded === a.id;

            return (
              <div
                key={a.id}
                className={`pio-card overflow-hidden transition-all duration-200 ${
                  isOn
                    ? 'border-emerald-500/35 bg-gradient-to-br from-emerald-950/25 via-[#0b121c]/85 to-[#0b121c]/85 shadow-[0_8px_32px_rgba(0,0,0,0.4),0_0_24px_-10px_rgba(16,185,129,0.3)]'
                    : ''
                }`}
              >
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => setExpanded(isExpanded ? null : a.id)}
                  className="w-full flex items-center justify-between gap-4 px-5 py-4 text-left hover:bg-white/[0.02] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-400/60"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <span className="relative flex h-3 w-3 shrink-0" aria-hidden="true">
                      {isOn && (
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 motion-reduce:hidden" />
                      )}
                      <span
                        className={`relative inline-flex rounded-full h-3 w-3 ${
                          isOn
                            ? 'bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]'
                            : 'bg-slate-600'
                        }`}
                      />
                    </span>

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[15px] font-semibold text-slate-100 tracking-tight">
                          {a.name}
                        </span>
                        <span
                          className={`pio-badge text-[10px] font-mono px-2 py-0.5 ${
                            isOn
                              ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300'
                              : 'bg-white/[0.04] border-white/[0.09] text-slate-400'
                          }`}
                        >
                          {isOn ? 'RUNNING' : 'IDLE'}
                        </span>
                        {!hasCommandTopic && (
                          <span className="pio-badge text-[10px] bg-amber-500/15 text-amber-300 border-amber-500/30">
                            Read-only (no command topic)
                          </span>
                        )}
                      </div>

                      <div className="text-xs text-slate-400 mt-1">
                        {!hasCommandTopic ? (
                          <span className="text-amber-400/80">
                            Cannot be controlled by schedules without a command_topic
                          </span>
                        ) : topEligible ? (
                          <span className="inline-flex flex-wrap items-center gap-1.5 text-cyan-300">
                            {topEligible.mode === 'continuous' ? (
                              <InfinityIcon size={12} className="shrink-0" aria-hidden="true" />
                            ) : (
                              <Timer size={12} className="shrink-0" aria-hidden="true" />
                            )}
                            <span className="font-medium">{topEligible.name}</span>
                            <span className="font-mono text-slate-300">
                              {topEligible.mode === 'duty_cycle'
                                ? `${topEligible.on_seconds}s / ${topEligible.interval_seconds}s`
                                : 'Continuous'}
                            </span>
                            {topEligible.grow_name && (
                              <span className="text-slate-400">
                                · {topEligible.grow_name}
                                {topEligible.phase_name ? ` / ${topEligible.phase_name}` : ''}
                              </span>
                            )}
                            {topEligible.phase_id && (
                              <span className="text-slate-500">(active when in phase)</span>
                            )}
                          </span>
                        ) : enabledScheds.length > 0 ? (
                          <span className="text-amber-300/90">
                            Enabled schedule bound to inactive grow — waiting for active grow
                          </span>
                        ) : (
                          <span className="text-slate-500">No enabled schedule</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span className="pio-badge text-[11px] font-mono bg-white/[0.04] border-white/[0.08] text-slate-400">
                      {scheds.length} schedule{scheds.length !== 1 ? 's' : ''}
                    </span>
                    <span className="flex items-center justify-center w-7 h-7 rounded-lg bg-white/[0.04] border border-white/[0.07] text-slate-400">
                      {isExpanded ? (
                        <ChevronUp size={14} aria-hidden="true" />
                      ) : (
                        <ChevronDown size={14} aria-hidden="true" />
                      )}
                    </span>
                  </div>
                </button>

                {isExpanded && (
                  <div className="px-5 pb-5 border-t border-white/[0.06] pt-4 space-y-4 bg-black/15">
                    {!hasCommandTopic && (
                      <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                        This actuator was discovered without a{' '}
                        <code className="bg-amber-950/80 border border-amber-500/25 px-1.5 py-0.5 rounded font-mono text-amber-300">
                          command_topic
                        </code>
                        . Schedules require a command topic to publish ON/OFF commands over MQTT.
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-mono text-slate-400 uppercase tracking-[0.14em]">
                        Programmed Schedules
                      </span>
                      <button
                        type="button"
                        onClick={() => startCreate(a.id)}
                        disabled={!hasCommandTopic || saving}
                        className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-emerald-300 border-emerald-500/25 hover:border-emerald-400/45 hover:bg-emerald-500/10"
                      >
                        <Plus size={12} aria-hidden="true" /> Add Schedule
                      </button>
                    </div>

                    {showForm === a.id && (
                      <div className="pio-panel p-4 sm:p-5 space-y-4 border-emerald-500/20 bg-[#070d16]/90">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <h4 className="text-sm font-semibold text-slate-100">
                              {editId ? 'Edit Schedule' : 'New Schedule'}
                            </h4>
                            <span className="pio-badge text-[10px] font-mono bg-white/[0.04] border-white/[0.08] text-slate-400">
                              {a.name}
                            </span>
                          </div>
                          {editId && (
                            <span
                              className={`pio-badge text-[10px] ${
                                form.enabled
                                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                                  : 'bg-white/[0.05] border-white/[0.1] text-slate-400'
                              }`}
                            >
                              {form.enabled
                                ? 'Currently enabled'
                                : 'Currently disabled (will stay disabled)'}
                            </span>
                          )}
                        </div>

                        {!editId && controllableActuators.length > 1 && (
                          <div>
                            <label
                              htmlFor={`${formId}-actuator`}
                              className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
                            >
                              Target Actuator
                            </label>
                            <select
                              id={`${formId}-actuator`}
                              value={a.id}
                              onChange={(e) => {
                                const nextId = e.target.value;
                                setShowForm(nextId);
                                setExpanded(nextId);
                              }}
                              className="pio-input w-full px-3 py-2 text-sm"
                            >
                              {controllableActuators.map((act) => (
                                <option key={act.id} value={act.id}>
                                  {act.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}

                        {formError && (
                          <div
                            role="alert"
                            className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200"
                          >
                            <AlertTriangle size={14} className="shrink-0 text-red-400" aria-hidden="true" />
                            <span>{formError}</span>
                          </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div>
                            <label
                              htmlFor={`${formId}-name`}
                              className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
                            >
                              Schedule Name
                            </label>
                            <input
                              id={`${formId}-name`}
                              placeholder="e.g. Cloning Mist"
                              value={form.name}
                              onChange={(e) => setForm({ ...form, name: e.target.value })}
                              className="pio-input w-full px-3 py-2 text-sm"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor={`${formId}-mode`}
                              className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
                            >
                              Mode
                            </label>
                            <select
                              id={`${formId}-mode`}
                              value={form.mode}
                              onChange={(e) =>
                                setForm({
                                  ...form,
                                  mode: e.target.value as 'duty_cycle' | 'continuous',
                                })
                              }
                              className="pio-input w-full px-3 py-2 text-sm"
                            >
                              <option value="duty_cycle">Duty Cycle</option>
                              <option value="continuous">Continuous (always ON)</option>
                            </select>
                          </div>
                        </div>

                        {form.mode === 'duty_cycle' && (
                          <>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                              <div>
                                <label
                                  htmlFor={`${formId}-interval`}
                                  className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
                                >
                                  Cycle Interval (seconds)
                                </label>
                                <input
                                  id={`${formId}-interval`}
                                  type="number"
                                  min={1}
                                  step={1}
                                  value={form.interval_seconds}
                                  onChange={(e) =>
                                    setForm({ ...form, interval_seconds: e.target.value })
                                  }
                                  className="pio-input w-full px-3 py-2 text-sm font-mono"
                                />
                              </div>
                              <div>
                                <label
                                  htmlFor={`${formId}-on`}
                                  className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
                                >
                                  ON Duration (seconds)
                                </label>
                                <input
                                  id={`${formId}-on`}
                                  type="number"
                                  min={0}
                                  max={Math.max(validation.intervalInt, 1)}
                                  step={1}
                                  value={form.on_seconds}
                                  onChange={(e) => setForm({ ...form, on_seconds: e.target.value })}
                                  className="pio-input w-full px-3 py-2 text-sm font-mono"
                                />
                              </div>
                            </div>

                            <div className="pio-panel p-3.5 space-y-3 bg-black/25">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 mr-1">
                                  Presets:
                                </span>
                                {DUTY_PRESETS.map((preset) => {
                                  const active =
                                    validation.onInt === preset.on &&
                                    validation.intervalInt === preset.interval;
                                  return (
                                    <button
                                      key={preset.label}
                                      type="button"
                                      onClick={() =>
                                        setForm({
                                          ...form,
                                          on_seconds: String(preset.on),
                                          interval_seconds: String(preset.interval),
                                        })
                                      }
                                      className={`rounded-lg border px-2.5 py-1 text-[11px] font-mono transition-all ${
                                        active
                                          ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                                          : 'border-white/[0.08] bg-white/[0.03] text-slate-400 hover:text-slate-200 hover:border-white/[0.16]'
                                      }`}
                                    >
                                      {preset.label} · {preset.on}s/{preset.interval}s
                                    </button>
                                  );
                                })}
                              </div>
                              <label className="block">
                                <span className="sr-only">On duration within each cycle</span>
                                <input
                                  type="range"
                                  min={0}
                                  max={Math.max(validation.intervalInt, 1)}
                                  value={Math.min(
                                    Math.max(validation.onInt, 0),
                                    Math.max(validation.intervalInt, 1),
                                  )}
                                  onChange={(e) => setForm({ ...form, on_seconds: e.target.value })}
                                  className="w-full accent-emerald-500 cursor-pointer"
                                />
                              </label>
                              <DutyCycleBar
                                interval={validation.intervalInt}
                                onTime={validation.onInt}
                                live={false}
                              />
                            </div>
                          </>
                        )}

                        {validation.errorMessage && (
                          <p className="text-xs text-red-400" role="alert">
                            {validation.errorMessage}
                          </p>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                          <div>
                            <label
                              htmlFor={`${formId}-grow`}
                              className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
                            >
                              Bind to Grow (optional)
                            </label>
                            <select
                              id={`${formId}-grow`}
                              value={form.grow_id}
                              onChange={(e) =>
                                setForm({ ...form, grow_id: e.target.value, phase_id: '' })
                              }
                              className="pio-input w-full px-3 py-2 text-sm"
                            >
                              <option value="">Global (always)</option>
                              {growOptions.map((g) => (
                                <option key={g.id} value={g.id}>
                                  {g.label}
                                </option>
                              ))}
                            </select>
                          </div>
                          {form.grow_id && (
                            <div>
                              <label
                                htmlFor={`${formId}-phase`}
                                className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
                              >
                                Bind to Phase (optional)
                              </label>
                              <select
                                id={`${formId}-phase`}
                                value={form.phase_id}
                                onChange={(e) => setForm({ ...form, phase_id: e.target.value })}
                                className="pio-input w-full px-3 py-2 text-sm"
                              >
                                <option value="">All phases</option>
                                {growDetail?.phases?.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name}
                                  </option>
                                )) || null}
                              </select>
                            </div>
                          )}
                          <div>
                            <label
                              htmlFor={`${formId}-priority`}
                              className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
                            >
                              Priority
                            </label>
                            <input
                              id={`${formId}-priority`}
                              type="number"
                              step={1}
                              value={form.priority}
                              onChange={(e) => setForm({ ...form, priority: e.target.value })}
                              className="pio-input w-full px-3 py-2 text-sm font-mono"
                            />
                          </div>
                        </div>

                        <div className="flex gap-2.5 justify-end pt-2 border-t border-white/[0.06]">
                          <button
                            type="button"
                            onClick={closeForm}
                            disabled={saving}
                            className="pio-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium"
                          >
                            <X size={13} aria-hidden="true" /> Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => void save(a.id)}
                            disabled={saving || validation.invalid || (!editId && !hasCommandTopic)}
                            className="pio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs"
                          >
                            <Check size={13} aria-hidden="true" />{' '}
                            {saving ? 'Saving...' : editId ? 'Update Schedule' : 'Create Schedule'}
                          </button>
                        </div>
                      </div>
                    )}

                    {scheds.length === 0 && showForm !== a.id ? (
                      <div className="pio-panel py-8 px-4 text-center">
                        <p className="text-xs text-slate-400">
                          No schedules defined. The API scheduler will not control this actuator.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {scheds.map((s) => {
                          const boundGrow = s.grow_id ? growById.get(s.grow_id) : undefined;
                          const growInactive = Boolean(boundGrow && boundGrow.status !== 'active');
                          const isTopCandidate = topEligible?.id === s.id;
                          const isLiveDutyCycle =
                            s.mode === 'duty_cycle' &&
                            Boolean(s.enabled) &&
                            !growInactive &&
                            hasCommandTopic;

                          return (
                            <div
                              key={s.id}
                              className={`pio-panel p-4 transition-all ${
                                s.enabled
                                  ? isTopCandidate
                                    ? 'border-emerald-500/30 bg-emerald-950/15'
                                    : 'border-white/[0.08] bg-white/[0.025]'
                                  : 'opacity-60 bg-black/25'
                              }`}
                            >
                              <div className="flex items-start gap-3.5">
                                {/* Smooth Toggle Switch */}
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={Boolean(s.enabled)}
                                  aria-label={`${s.enabled ? 'Disable' : 'Enable'} schedule ${s.name}`}
                                  disabled={saving}
                                  onClick={() => void handleToggle(s)}
                                  title={s.enabled ? 'Disable schedule' : 'Enable schedule'}
                                  className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full border p-0.5 transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 disabled:opacity-45 ${
                                    s.enabled
                                      ? 'bg-emerald-500/30 border-emerald-400/60 shadow-[0_0_12px_-2px_rgba(16,185,129,0.5)]'
                                      : 'bg-black/40 border-white/[0.12] hover:border-white/[0.22]'
                                  }`}
                                >
                                  <span
                                    className={`inline-block h-4 w-4 rounded-full transition-transform duration-200 ${
                                      s.enabled
                                        ? 'translate-x-5 bg-emerald-300 shadow-[0_0_8px_rgba(52,211,153,0.85)]'
                                        : 'translate-x-0.5 bg-slate-500'
                                    }`}
                                  />
                                </button>

                                <div className="flex-1 min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-sm font-semibold text-slate-100">
                                      {s.name}
                                    </span>

                                    <span className="pio-badge text-[10px] font-mono px-2 py-0.5 bg-white/[0.05] border-white/[0.1] text-slate-300">
                                      {s.mode === 'continuous' ? (
                                        <>
                                          <InfinityIcon size={10} aria-hidden="true" />
                                          Continuous
                                        </>
                                      ) : (
                                        <>
                                          <Timer size={10} aria-hidden="true" />
                                          {s.on_seconds}s / {s.interval_seconds}s
                                        </>
                                      )}
                                    </span>

                                    <span
                                      className={`pio-badge text-[10px] font-mono px-2 py-0.5 ${
                                        s.priority > 0
                                          ? 'bg-violet-500/15 border-violet-400/30 text-violet-300'
                                          : 'bg-white/[0.04] border-white/[0.08] text-slate-400'
                                      }`}
                                    >
                                      P{s.priority}
                                    </span>

                                    {isTopCandidate && hasCommandTopic && (
                                      <span className="pio-badge text-[10px] font-mono px-2 py-0.5 bg-emerald-500/15 border-emerald-400/30 text-emerald-300">
                                        TOP PRIORITY
                                      </span>
                                    )}

                                    {Boolean(s.enabled) && growInactive && (
                                      <span className="pio-badge text-[10px] bg-amber-500/15 text-amber-300 border-amber-500/30">
                                        Inactive grow ({boundGrow?.status}) — won&apos;t run
                                      </span>
                                    )}

                                    {Boolean(s.enabled) && !growInactive && s.grow_id && (
                                      <span className="pio-badge text-[10px] bg-cyan-500/12 border-cyan-500/25 text-cyan-300">
                                        {s.phase_id
                                          ? 'Active when grow & phase match'
                                          : 'Active while grow is active'}
                                      </span>
                                    )}
                                  </div>

                                  {s.mode === 'duty_cycle' && (
                                    <DutyCycleBar
                                      interval={s.interval_seconds}
                                      onTime={s.on_seconds}
                                      live={isLiveDutyCycle}
                                    />
                                  )}

                                  {(s.grow_name || s.phase_name) && (
                                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.07] text-[10px] text-slate-300">
                                        <Sprout size={10} className="text-emerald-400" aria-hidden="true" />
                                        {s.grow_name}
                                        {s.phase_name ? ` / ${s.phase_name}` : ''}
                                      </span>
                                    </div>
                                  )}
                                </div>

                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => startEdit(s)}
                                    disabled={saving}
                                    aria-label={`Edit schedule ${s.name}`}
                                    className="p-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] transition-colors disabled:opacity-40"
                                  >
                                    <Pencil size={13} aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDelete(s)}
                                    disabled={saving}
                                    aria-label={`Delete schedule ${s.name}`}
                                    className="p-2 rounded-lg text-slate-400 hover:text-red-300 hover:bg-red-500/12 transition-colors disabled:opacity-40"
                                  >
                                    <Trash2 size={13} aria-hidden="true" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
