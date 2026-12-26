import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bell,
  Camera as CameraIcon,
  ChevronDown,
  ChevronUp,
  Clock,
  Flame,
  Loader2,
  Pencil,
  Plus,
  Radio,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../hooks/useApi';
import { useNow } from '../hooks/useNow';
import { useSensorStore } from '../stores/sensorStore';
import { toast } from '../stores/toastStore';
import { useConfirm } from './ConfirmDialog';
import { safeParseArray } from '../utils/format';
import { formatLocalDateTime, formatRelativeTime, parseApiTimestamp } from '../utils/time';
import type { Automation, AutomationAction, Camera, Grow, Sensor } from '../types';

const OPERATORS: Array<{ value: Automation['operator']; label: string }> = [
  { value: '<', label: 'less than (<)' },
  { value: '<=', label: 'at most (<=)' },
  { value: '>', label: 'greater than (>)' },
  { value: '>=', label: 'at least (>=)' },
  { value: '==', label: 'equal to (==)' },
  { value: '!=', label: 'not equal to (!=)' },
];

const RECENT_TRIGGER_WINDOW_MS = 24 * 60 * 60 * 1000;

interface AutomationFormState {
  name: string;
  sensor_id: string;
  operator: Automation['operator'];
  threshold: string;
  sustained_seconds: string;
  cooldown_seconds: string;
  actions: AutomationAction[];
  enabled: number;
}

const EMPTY_FORM: AutomationFormState = {
  name: '',
  sensor_id: '',
  operator: '>',
  threshold: '0',
  sustained_seconds: '0',
  cooldown_seconds: '300',
  actions: [],
  enabled: 1,
};

function parseFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function parseNonNegativeInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) return null;
  return num;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

function toFiniteNumeric(raw: number | string | null | undefined): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function formatLiveReading(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(Math.abs(value) < 10 ? 2 : 1);
}

function isThresholdCrossed(
  value: number,
  operator: Automation['operator'],
  threshold: number,
): boolean {
  switch (operator) {
    case '<':
      return value < threshold;
    case '<=':
      return value <= threshold;
    case '>':
      return value > threshold;
    case '>=':
      return value >= threshold;
    case '==':
      return value === threshold;
    case '!=':
      return value !== threshold;
    default:
      return false;
  }
}

interface AutomationRuleCardProps {
  auto: Automation;
  localSensor?: Sensor;
  actuators: Sensor[];
  allCameras: Camera[];
  allGrows: Grow[];
  expanded: boolean;
  isBusy: boolean;
  now: number;
  onToggleExpand: (id: string) => void;
  onToggleEnabled: (auto: Automation) => void;
  onEdit: (auto: Automation) => void;
  onDelete: (auto: Automation) => void;
}

const AutomationRuleCard = memo(function AutomationRuleCard({
  auto,
  localSensor,
  actuators,
  allCameras,
  allGrows,
  expanded,
  isBusy,
  now,
  onToggleExpand,
  onToggleEnabled,
  onEdit,
  onDelete,
}: AutomationRuleCardProps) {
  // Atomic Zustand subscriptions: re-renders ONLY when this rule's sensor changes.
  const liveEntry = useSensorStore((s) => s.liveValues.get(auto.sensor_id));
  const storeSensor = useSensorStore((s) => s.sensors.get(auto.sensor_id));

  const actions = useMemo(() => safeParseArray<AutomationAction>(auto.actions), [auto.actions]);

  const sensorName = auto.sensor_name || storeSensor?.name || localSensor?.name || auto.sensor_id;
  const sensorUnit = auto.sensor_unit || storeSensor?.unit || localSensor?.unit || '';

  const currentNumeric =
    toFiniteNumeric(liveEntry?.value) ??
    toFiniteNumeric(storeSensor?.last_value) ??
    toFiniteNumeric(localSensor?.last_value);

  const isCrossing =
    currentNumeric !== null && isThresholdCrossed(currentNumeric, auto.operator, auto.threshold);
  const isEnabled = Boolean(auto.enabled);
  const isActiveCrossing = isEnabled && isCrossing;

  const relativeTriggered = auto.last_triggered_at
    ? formatRelativeTime(auto.last_triggered_at, now)
    : '';

  const actuatorForAction = (action: AutomationAction) =>
    actuators.find((actuator) => actuator.command_topic === action.topic);

  return (
    <div
      className={`pio-card overflow-hidden transition-all duration-200 ${
        !isEnabled
          ? 'opacity-65 border-white/[0.05]'
          : isActiveCrossing
            ? 'border-amber-500/45 bg-gradient-to-br from-red-950/25 via-amber-950/15 to-[#0b121c]/90 shadow-[0_10px_32px_rgba(0,0,0,0.4),0_0_28px_-10px_rgba(245,158,11,0.4)]'
            : 'hover:border-white/[0.12]'
      }`}
    >
      {/* Top Rule Header + Controls */}
      <div className="px-4 sm:px-5 pt-4 pb-3 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
              {isActiveCrossing && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75 motion-reduce:hidden" />
              )}
              <span
                className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
                  !isEnabled
                    ? 'bg-slate-600'
                    : isActiveCrossing
                      ? 'bg-red-400 shadow-[0_0_10px_rgba(248,113,113,0.9)]'
                      : 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]'
                }`}
              />
            </span>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[15px] font-semibold text-slate-100 truncate tracking-tight">
                  {auto.name}
                </h3>

                {isActiveCrossing && (
                  <span className="pio-badge text-[10px] font-mono px-2 py-0.5 bg-red-500/15 border-red-400/40 text-red-300">
                    <Flame size={10} aria-hidden="true" />
                    THRESHOLD CROSSED
                  </span>
                )}

                {!isEnabled && isCrossing && (
                  <span className="pio-badge text-[10px] font-mono px-2 py-0.5 bg-amber-500/12 border-amber-500/30 text-amber-300">
                    Crossing (Paused)
                  </span>
                )}

                {auto.trigger_count > 0 && (
                  <span className="pio-badge text-[10px] font-mono px-2 py-0.5 bg-amber-500/10 border-amber-500/25 text-amber-300">
                    {auto.trigger_count}x triggered
                    {relativeTriggered ? ` · ${relativeTriggered}` : ''}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Action Controls */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              role="switch"
              aria-checked={isEnabled}
              disabled={isBusy}
              onClick={() => onToggleEnabled(auto)}
              aria-label={
                isEnabled
                  ? `Disable automation ${auto.name}`
                  : `Enable automation ${auto.name}`
              }
              title={isEnabled ? 'Disable rule' : 'Enable rule'}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border p-0.5 transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 disabled:opacity-45 mr-1 ${
                isEnabled
                  ? 'bg-emerald-500/30 border-emerald-400/60 shadow-[0_0_12px_-2px_rgba(16,185,129,0.5)]'
                  : 'bg-black/40 border-white/[0.12] hover:border-white/[0.22]'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full transition-transform duration-200 ${
                  isEnabled
                    ? 'translate-x-5 bg-emerald-300 shadow-[0_0_8px_rgba(52,211,153,0.85)]'
                    : 'translate-x-0.5 bg-slate-500'
                }`}
              />
            </button>

            <button
              type="button"
              disabled={isBusy}
              onClick={() => onEdit(auto)}
              aria-label={`Edit automation ${auto.name}`}
              title="Edit"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] transition-colors disabled:opacity-40"
            >
              <Pencil size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onDelete(auto)}
              aria-label={`Delete automation ${auto.name}`}
              title="Delete"
              className="p-1.5 rounded-lg text-slate-400 hover:text-red-300 hover:bg-red-500/12 transition-colors disabled:opacity-40"
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={`${expanded ? 'Collapse' : 'Expand'} details for ${auto.name}`}
              onClick={() => onToggleExpand(auto.id)}
              className="p-1.5 rounded-lg bg-white/[0.04] border border-white/[0.07] text-slate-400 hover:text-slate-100 transition-colors"
            >
              {expanded ? (
                <ChevronUp size={13} aria-hidden="true" />
              ) : (
                <ChevronDown size={13} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/* Visual Rule Flow Strip */}
        <div className="pio-panel px-3 py-2.5 flex flex-wrap items-center gap-2 text-xs">
          {/* IF */}
          <span className="font-mono text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/30 text-cyan-300">
            IF
          </span>

          {/* Sensor + Live Reading Pill */}
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-medium transition-colors ${
              isActiveCrossing
                ? 'bg-red-500/15 border-red-400/45 text-red-100 shadow-[0_0_16px_-4px_rgba(239,68,68,0.5)]'
                : isCrossing
                  ? 'bg-amber-500/15 border-amber-400/35 text-amber-200'
                  : 'bg-white/[0.04] border-white/[0.09] text-slate-200'
            }`}
          >
            <span className="truncate max-w-[180px]">{sensorName}</span>
            <span className="text-slate-500">·</span>
            <span
              className={`font-mono font-semibold ${
                currentNumeric === null
                  ? 'text-slate-500 font-normal'
                  : isActiveCrossing
                    ? 'text-red-300'
                    : isCrossing
                      ? 'text-amber-300'
                      : 'text-emerald-300'
              }`}
              title={
                currentNumeric !== null
                  ? `Live sensor reading: ${formatLiveReading(currentNumeric)}${sensorUnit ? ` ${sensorUnit}` : ''}`
                  : 'No live reading yet'
              }
            >
              {currentNumeric !== null
                ? `${formatLiveReading(currentNumeric)}${sensorUnit ? ` ${sensorUnit}` : ''}`
                : '—'}
            </span>
          </span>

          {/* Operator */}
          <span
            className={`font-mono font-bold px-2 py-0.5 rounded-md border ${
              isCrossing
                ? 'bg-amber-500/15 border-amber-400/40 text-amber-300'
                : 'bg-white/[0.05] border-white/[0.1] text-cyan-300'
            }`}
          >
            {auto.operator}
          </span>

          {/* Threshold */}
          <span
            className={`font-mono font-semibold px-2.5 py-1 rounded-lg border ${
              isCrossing
                ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                : 'bg-white/[0.04] border-white/[0.09] text-slate-100'
            }`}
          >
            {auto.threshold}
            {sensorUnit ? ` ${sensorUnit}` : ''}
          </span>

          {/* FOR duration */}
          <span className="font-mono text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.08] text-slate-400">
            FOR
          </span>
          <span className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.08] text-slate-300">
            {auto.sustained_seconds > 0 ? `${auto.sustained_seconds}s` : '0s (instant)'}
          </span>

          {/* Arrow */}
          <ArrowRight size={13} className="text-slate-500 shrink-0 mx-0.5" aria-hidden="true" />

          {/* THEN */}
          <span className="font-mono text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
            THEN
          </span>

          {/* Action Chips */}
          {actions.length === 0 ? (
            <span className="text-[11px] text-slate-500 italic">No actions</span>
          ) : (
            actions.map((a, idx) => {
              if (a.type === 'mqtt_command') {
                const targetName = actuatorForAction(a)?.name || a.topic || 'MQTT';
                return (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/12 border border-emerald-500/25 text-emerald-200 text-[11px]"
                  >
                    <Radio size={11} className="text-emerald-400 shrink-0" aria-hidden="true" />
                    <span className="truncate max-w-[140px]">{targetName}</span>
                    {a.payload && (
                      <code className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-mono font-semibold text-[10px]">
                        {a.payload}
                      </code>
                    )}
                  </span>
                );
              }
              if (a.type === 'capture') {
                const cam = a.camera_id ? allCameras.find((c) => c.id === a.camera_id) : undefined;
                return (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-pink-500/12 border border-pink-500/25 text-pink-200 text-[11px]"
                  >
                    <CameraIcon size={11} className="text-pink-400 shrink-0" aria-hidden="true" />
                    <span className="truncate max-w-[140px]">
                      {cam ? cam.name : a.camera_id ? `Cam ${a.camera_id.slice(0, 6)}` : 'Capture'}
                    </span>
                  </span>
                );
              }
              const sev = a.severity || 'warning';
              const sevClasses =
                sev === 'critical'
                  ? 'bg-red-500/12 border-red-500/30 text-red-200'
                  : sev === 'warning'
                    ? 'bg-amber-500/12 border-amber-500/30 text-amber-200'
                    : 'bg-blue-500/12 border-blue-500/30 text-blue-200';
              return (
                <span
                  key={idx}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] ${sevClasses}`}
                >
                  <Bell size={11} className="shrink-0" aria-hidden="true" />
                  <span className="capitalize">{sev} Alert</span>
                </span>
              );
            })
          )}
        </div>
      </div>

      {/* Expanded Details */}
      {expanded && (
        <div className="px-4 sm:px-5 pb-4 pt-3 border-t border-white/[0.06] bg-black/20 space-y-2.5">
          <div className="text-[10px] font-mono uppercase tracking-[0.14em] text-slate-500">
            Action Details
          </div>
          {actions.length === 0 ? (
            <p className="text-xs text-slate-500">No actions recorded</p>
          ) : (
            <div className="space-y-1.5">
              {actions.map((a, i) => {
                const cam = a.camera_id ? allCameras.find((c) => c.id === a.camera_id) : undefined;
                const grow = a.grow_id ? allGrows.find((g) => g.id === a.grow_id) : undefined;
                return (
                  <div
                    key={i}
                    className="flex flex-wrap items-center gap-2 text-xs px-3 py-2 rounded-lg bg-white/[0.025] border border-white/[0.05]"
                  >
                    {a.type === 'mqtt_command' ? (
                      <>
                        <Radio size={11} className="text-emerald-400 shrink-0" aria-hidden="true" />
                        <span className="text-slate-300">
                          Set {actuatorForAction(a)?.name || 'MQTT topic'}
                        </span>
                        <code className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[11px]">
                          {a.payload}
                        </code>
                        {!actuatorForAction(a) && (
                          <code className="text-slate-400 font-mono text-[11px]">{a.topic}</code>
                        )}
                      </>
                    ) : a.type === 'capture' ? (
                      <>
                        <CameraIcon size={11} className="text-pink-400 shrink-0" aria-hidden="true" />
                        <span className="text-slate-400">Capture from</span>
                        <span className="text-pink-300 font-medium">
                          {cam ? `${cam.name}${!cam.enabled ? ' (disabled)' : ''}` : a.camera_id}
                        </span>
                        {a.grow_id && (
                          <>
                            <span className="text-slate-600">→</span>
                            <span className="text-slate-300">
                              {grow ? grow.name : `grow ${a.grow_id.slice(0, 8)}`}
                            </span>
                          </>
                        )}
                      </>
                    ) : (
                      <>
                        <Bell size={11} className="text-blue-400 shrink-0" aria-hidden="true" />
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-mono uppercase ${
                            a.severity === 'critical'
                              ? 'bg-red-500/20 text-red-300'
                              : a.severity === 'warning'
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-blue-500/20 text-blue-300'
                          }`}
                        >
                          {a.severity || 'warning'}
                        </span>
                        <span className="text-slate-300">
                          {a.message || 'Default alert message'}
                        </span>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-4 pt-1 text-[11px] font-mono text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <Clock size={11} aria-hidden="true" />
              Cooldown: {auto.cooldown_seconds}s
            </span>
            {auto.last_triggered_at && (
              <span>
                Last triggered:{' '}
                <span className="text-slate-300">
                  {formatLocalDateTime(auto.last_triggered_at) || auto.last_triggered_at}
                </span>
                {relativeTriggered ? ` (${relativeTriggered})` : ''}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

export function AutomationsPage() {
  const idPrefix = useId();
  const now = useNow(60_000);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const setStoreSensors = useSensorStore((s) => s.setSensors);

  const [automations, setAutomations] = useState<Automation[]>([]);
  const [sensors, setSensors] = useState<Sensor[]>([]);
  const [actuators, setActuators] = useState<Sensor[]>([]);
  const [allCameras, setAllCameras] = useState<Camera[]>([]);
  const [allGrows, setAllGrows] = useState<Grow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [form, setForm] = useState<AutomationFormState>(EMPTY_FORM);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(
    async (opts?: { silent?: boolean; signal?: AbortSignal }) => {
      if (!opts?.silent) setLoading(true);
      setError(null);
      try {
        const [a, s, c, g] = await Promise.all([
          api.automations.list(opts?.signal),
          api.sensors.list(opts?.signal),
          api.cameras.list(opts?.signal),
          api.grows.list(opts?.signal),
        ]);
        if (opts?.signal?.aborted || !mountedRef.current) return;
        setStoreSensors(s);
        setAutomations(a);
        setSensors(s.filter((x) => x.type === 'sensor'));
        setActuators(s.filter((x) => x.type === 'actuator' && Boolean(x.command_topic)));
        setAllCameras(c);
        setAllGrows(g);
      } catch (err) {
        if (opts?.signal?.aborted || isAbortError(err) || !mountedRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load automations');
      } finally {
        if (!opts?.silent && !opts?.signal?.aborted && mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [setStoreSensors],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load({ signal: controller.signal });
    return () => {
      controller.abort();
    };
  }, [load]);

  const sensorById = useMemo(() => {
    const map = new Map<string, Sensor>();
    for (const s of sensors) {
      map.set(s.id, s);
    }
    return map;
  }, [sensors]);

  const summary = useMemo(() => {
    let active = 0;
    let triggeredRecently = 0;
    for (const rule of automations) {
      if (rule.enabled) active += 1;
      const ts = parseApiTimestamp(rule.last_triggered_at)?.getTime();
      if (ts !== undefined && now - ts <= RECENT_TRIGGER_WINDOW_MS) {
        triggeredRecently += 1;
      }
    }
    return { active, total: automations.length, triggeredRecently };
  }, [automations, now]);

  const enabledCameras = useMemo(() => allCameras.filter((c) => Boolean(c.enabled)), [allCameras]);
  const activeGrows = useMemo(
    () => allGrows.filter((g) => g.status === 'active' || g.status === 'planning'),
    [allGrows],
  );

  const parsedThreshold = parseFiniteNumber(form.threshold);
  const parsedSustained = parseNonNegativeInt(form.sustained_seconds);
  const parsedCooldown = parseNonNegativeInt(form.cooldown_seconds);

  const numericValidationError = useMemo(() => {
    if (parsedThreshold === null) return 'Threshold must be a valid number.';
    if (parsedSustained === null)
      return 'Sustained duration must be a whole number of seconds (0 or greater).';
    if (parsedCooldown === null)
      return 'Cooldown must be a whole number of seconds (0 or greater).';
    return null;
  }, [parsedThreshold, parsedSustained, parsedCooldown]);

  const hasInvalidMqttAction = form.actions.some(
    (action) =>
      action.type === 'mqtt_command' && (!action.topic?.trim() || !action.payload?.trim()),
  );
  const hasInvalidCaptureAction = form.actions.some(
    (action) => action.type === 'capture' && !action.camera_id?.trim(),
  );
  const actionsValid = !hasInvalidMqttAction && !hasInvalidCaptureAction;

  const actionValidationMessage = useMemo(() => {
    if (hasInvalidMqttAction && hasInvalidCaptureAction) {
      return 'Complete each MQTT command topic/payload and select a camera for each capture action before saving.';
    }
    if (hasInvalidCaptureAction) {
      return 'Select a camera for each capture action before saving.';
    }
    if (hasInvalidMqttAction) {
      return 'Complete each MQTT command target topic and payload before saving.';
    }
    return null;
  }, [hasInvalidMqttAction, hasInvalidCaptureAction]);

  const canSubmit =
    !saving &&
    form.name.trim().length > 0 &&
    form.sensor_id.length > 0 &&
    form.actions.length > 0 &&
    actionsValid &&
    numericValidationError === null;

  const handleSave = async () => {
    if (
      !canSubmit ||
      parsedThreshold === null ||
      parsedSustained === null ||
      parsedCooldown === null
    ) {
      return;
    }

    const isUpdate = Boolean(editId);
    setSaving(true);
    setError(null);
    const payload = {
      name: form.name.trim(),
      sensor_id: form.sensor_id,
      operator: form.operator,
      threshold: parsedThreshold,
      sustained_seconds: parsedSustained,
      cooldown_seconds: parsedCooldown,
      actions: form.actions.map((action) => {
        if (action.type === 'mqtt_command') {
          return {
            ...action,
            topic: action.topic?.trim() || '',
            payload: action.payload?.trim() || '',
          };
        }
        return action;
      }),
      enabled: form.enabled,
    };

    try {
      if (editId) {
        await api.automations.update(editId, payload);
      } else {
        await api.automations.create(payload);
      }
      toast.success(
        isUpdate ? 'Automation updated' : 'Automation created',
        `"${payload.name}" has been ${isUpdate ? 'saved' : 'activated'}.`,
      );
      setShowForm(false);
      setEditId(null);
      setForm(EMPTY_FORM);
      await load({ silent: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save automation';
      setError(msg);
      toast.error(`Failed to ${isUpdate ? 'update' : 'create'} automation`, msg);
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleDelete = useCallback(
    async (auto: Automation) => {
      const accepted = await confirm({
        title: 'Delete automation?',
        description: `This will permanently delete the rule "${auto.name}".`,
        confirmLabel: 'Delete',
        variant: 'danger',
      });
      if (!accepted) return;

      setBusyIds((prev) => ({ ...prev, [auto.id]: true }));
      setError(null);
      try {
        await api.automations.delete(auto.id);
        if (editId === auto.id) {
          setShowForm(false);
          setEditId(null);
          setForm(EMPTY_FORM);
        }
        toast.success('Automation deleted', `Removed rule "${auto.name}".`);
        await load({ silent: true });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to delete automation';
        setError(msg);
        toast.error('Delete failed', msg);
      } finally {
        if (mountedRef.current) {
          setBusyIds((prev) => ({ ...prev, [auto.id]: false }));
        }
      }
    },
    [confirm, editId, load],
  );

  const handleToggle = useCallback(
    async (auto: Automation) => {
      setBusyIds((prev) => ({ ...prev, [auto.id]: true }));
      setError(null);
      const willEnable = !auto.enabled;
      try {
        const actions = safeParseArray<AutomationAction>(auto.actions);
        await api.automations.update(auto.id, {
          name: auto.name,
          sensor_id: auto.sensor_id,
          operator: auto.operator,
          threshold: auto.threshold,
          sustained_seconds: auto.sustained_seconds,
          cooldown_seconds: auto.cooldown_seconds,
          actions,
          enabled: willEnable ? 1 : 0,
        });
        toast.success(
          willEnable ? 'Automation enabled' : 'Automation paused',
          `"${auto.name}" is now ${willEnable ? 'active' : 'disabled'}.`,
        );
        await load({ silent: true });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to update automation';
        setError(msg);
        toast.error('Update failed', msg);
      } finally {
        if (mountedRef.current) {
          setBusyIds((prev) => ({ ...prev, [auto.id]: false }));
        }
      }
    },
    [load],
  );

  const openEdit = useCallback((auto: Automation) => {
    setEditId(auto.id);
    setError(null);
    setForm({
      name: auto.name,
      sensor_id: auto.sensor_id,
      operator: auto.operator,
      threshold: String(auto.threshold),
      sustained_seconds: String(auto.sustained_seconds),
      cooldown_seconds: String(auto.cooldown_seconds),
      actions: safeParseArray<AutomationAction>(auto.actions),
      enabled: auto.enabled,
    });
    setShowForm(true);
  }, []);

  const handleToggleExpand = useCallback((id: string) => {
    setExpandedId((prev) => (prev === id ? null : id));
  }, []);

  const addAction = (type: AutomationAction['type']) => {
    let action: AutomationAction;
    if (type === 'mqtt_command') {
      action = {
        type: 'mqtt_command',
        topic: actuators[0]?.command_topic || '',
        payload: actuators[0] ? 'ON' : '',
      };
    } else if (type === 'capture') {
      action = {
        type: 'capture',
        camera_id: enabledCameras[0]?.id || '',
        grow_id: '',
      };
    } else {
      action = { type: 'notification', severity: 'warning', message: '' };
    }
    setForm((prev) => ({ ...prev, actions: [...prev.actions, action] }));
  };

  const updateAction = (idx: number, updates: Partial<AutomationAction>) => {
    setForm((prev) => {
      const actions = [...prev.actions];
      actions[idx] = { ...actions[idx], ...updates };
      return { ...prev, actions };
    });
  };

  const removeAction = (idx: number) => {
    setForm((prev) => ({ ...prev, actions: prev.actions.filter((_, i) => i !== idx) }));
  };

  const selectedSensor = sensors.find((s) => s.id === form.sensor_id);
  const editingAutomation = editId ? automations.find((a) => a.id === editId) : undefined;
  const actuatorForAction = (action: AutomationAction) =>
    actuators.find((actuator) => actuator.command_topic === action.topic);

  const cameraOptionsForAction = (currentCameraId?: string): Camera[] => {
    if (!currentCameraId) return enabledCameras;
    if (enabledCameras.some((c) => c.id === currentCameraId)) return enabledCameras;
    const referenced = allCameras.find((c) => c.id === currentCameraId);
    return referenced ? [referenced, ...enabledCameras] : enabledCameras;
  };

  const growOptionsForAction = (currentGrowId?: string): Grow[] => {
    if (!currentGrowId) return activeGrows;
    if (activeGrows.some((g) => g.id === currentGrowId)) return activeGrows;
    const referenced = allGrows.find((g) => g.id === currentGrowId);
    return referenced ? [referenced, ...activeGrows] : activeGrows;
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="flex items-center justify-center w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500/20 to-amber-500/15 border border-emerald-400/25 shadow-[0_0_24px_-6px_rgba(16,185,129,0.45)] shrink-0 mt-0.5">
            <Zap className="w-5 h-5 text-emerald-300" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-semibold text-slate-50 tracking-tight">Automations</h2>
              <span className="pio-badge font-mono text-[11px] bg-emerald-500/10 border-emerald-500/25 text-emerald-300">
                <Activity size={11} aria-hidden="true" />
                {summary.active} Active Rule{summary.active === 1 ? '' : 's'}
              </span>
              <span
                className={`pio-badge font-mono text-[11px] ${
                  summary.triggeredRecently > 0
                    ? 'bg-amber-500/12 border-amber-500/30 text-amber-300'
                    : 'bg-white/[0.04] border-white/[0.09] text-slate-400'
                }`}
              >
                <Flame size={11} aria-hidden="true" />
                {summary.triggeredRecently} Triggered Recently
              </span>
            </div>
            <p className="text-sm text-slate-400 mt-1 max-w-2xl">
              Autonomous threshold logic engine with live telemetry proximity monitoring, actuator
              overrides, alerts, and camera captures.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            setShowForm(true);
            setEditId(null);
            setForm(EMPTY_FORM);
            setError(null);
          }}
          className="pio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm"
        >
          <Plus size={15} aria-hidden="true" /> New Automation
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
            onClick={() => setError(null)}
            aria-label="Dismiss error"
            className="p-1 rounded-lg text-red-300 hover:text-red-100 hover:bg-red-500/15 shrink-0 transition-colors"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Editor Form */}
      {showForm && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave();
          }}
          className="pio-card p-5 sm:p-6 space-y-5 border-emerald-500/25"
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.06]">
            <div className="flex items-center gap-2">
              <Zap size={16} className="text-emerald-400" aria-hidden="true" />
              <h3 className="text-base font-semibold text-slate-100">
                {editId ? 'Edit Automation Rule' : 'New Automation Rule'}
              </h3>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setShowForm(false);
                setEditId(null);
              }}
              aria-label="Close automation editor"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] transition-colors"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div>
            <label
              htmlFor={`${idPrefix}-name`}
              className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
            >
              Rule Name
            </label>
            <input
              id={`${idPrefix}-name`}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="pio-input w-full px-3.5 py-2.5 text-sm"
              placeholder="e.g. Low reservoir level alert"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label
                htmlFor={`${idPrefix}-sensor`}
                className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
              >
                When Sensor
              </label>
              <select
                id={`${idPrefix}-sensor`}
                value={form.sensor_id}
                onChange={(e) => setForm({ ...form, sensor_id: e.target.value })}
                className="pio-input w-full px-3 py-2.5 text-sm"
              >
                <option value="">Select sensor...</option>
                {form.sensor_id && !sensors.some((s) => s.id === form.sensor_id) && (
                  <option value={form.sensor_id}>
                    {editingAutomation?.sensor_name || form.sensor_id} (offline)
                  </option>
                )}
                {sensors.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.unit ? ` (${s.unit})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor={`${idPrefix}-op`}
                className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
              >
                Condition
              </label>
              <select
                id={`${idPrefix}-op`}
                value={form.operator}
                onChange={(e) =>
                  setForm({ ...form, operator: e.target.value as Automation['operator'] })
                }
                className="pio-input w-full px-3 py-2.5 text-sm"
              >
                {OPERATORS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor={`${idPrefix}-threshold`}
                className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
              >
                Threshold {selectedSensor?.unit ? `(${selectedSensor.unit})` : ''}
              </label>
              <input
                id={`${idPrefix}-threshold`}
                type="number"
                step="any"
                value={form.threshold}
                onChange={(e) => setForm({ ...form, threshold: e.target.value })}
                className="pio-input w-full px-3 py-2.5 text-sm font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label
                htmlFor={`${idPrefix}-sustained`}
                className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
              >
                Sustained for (seconds, 0 = instant)
              </label>
              <input
                id={`${idPrefix}-sustained`}
                type="number"
                min={0}
                step={1}
                value={form.sustained_seconds}
                onChange={(e) => setForm({ ...form, sustained_seconds: e.target.value })}
                className="pio-input w-full px-3 py-2.5 text-sm font-mono"
              />
            </div>
            <div>
              <label
                htmlFor={`${idPrefix}-cooldown`}
                className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5"
              >
                Cooldown between triggers (seconds, 0 = none)
              </label>
              <input
                id={`${idPrefix}-cooldown`}
                type="number"
                min={0}
                step={1}
                value={form.cooldown_seconds}
                onChange={(e) => setForm({ ...form, cooldown_seconds: e.target.value })}
                className="pio-input w-full px-3 py-2.5 text-sm font-mono"
              />
            </div>
          </div>

          {numericValidationError && (
            <p className="text-xs text-red-400" role="alert">
              {numericValidationError}
            </p>
          )}

          {/* Actions */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-mono text-slate-400 uppercase tracking-[0.14em]">
                Then Execute Actions
              </span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => addAction('mqtt_command')}
                  className="pio-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-emerald-300 border-emerald-500/25 hover:border-emerald-400/45 hover:bg-emerald-500/10"
                >
                  <Radio size={11} aria-hidden="true" /> Actuator Command
                </button>
                <button
                  type="button"
                  onClick={() => addAction('notification')}
                  className="pio-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-blue-300 border-blue-500/25 hover:border-blue-400/45 hover:bg-blue-500/10"
                >
                  <Bell size={11} aria-hidden="true" /> Notification
                </button>
                {enabledCameras.length > 0 && (
                  <button
                    type="button"
                    onClick={() => addAction('capture')}
                    className="pio-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-pink-300 border-pink-500/25 hover:border-pink-400/45 hover:bg-pink-500/10"
                  >
                    <CameraIcon size={11} aria-hidden="true" /> Capture
                  </button>
                )}
              </div>
            </div>

            {form.actions.length === 0 && (
              <div className="pio-panel py-5 px-4 text-center border-dashed border-white/[0.12]">
                <p className="text-xs text-slate-500">
                  Add at least one action to execute when this condition triggers.
                </p>
              </div>
            )}

            <div className="space-y-2.5">
              {form.actions.map((action, i) => {
                const actionPrefix = `${idPrefix}-act-${i}`;
                const cameraOptions = cameraOptionsForAction(action.camera_id);
                const growOptions = growOptionsForAction(action.grow_id);
                const missingCameraRef =
                  action.type === 'capture' &&
                  Boolean(action.camera_id) &&
                  !cameraOptions.some((c) => c.id === action.camera_id);
                const missingGrowRef =
                  action.type === 'capture' &&
                  Boolean(action.grow_id) &&
                  !growOptions.some((g) => g.id === action.grow_id);

                return (
                  <div key={i} className="pio-panel p-3.5 space-y-3 bg-black/30">
                    <div className="flex items-center justify-between">
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                          action.type === 'mqtt_command'
                            ? 'text-emerald-300'
                            : action.type === 'capture'
                              ? 'text-pink-300'
                              : 'text-blue-300'
                        }`}
                      >
                        {action.type === 'mqtt_command' ? (
                          <Radio size={12} aria-hidden="true" />
                        ) : action.type === 'capture' ? (
                          <CameraIcon size={12} aria-hidden="true" />
                        ) : (
                          <Bell size={12} aria-hidden="true" />
                        )}
                        {action.type === 'mqtt_command'
                          ? 'Actuator / MQTT Command'
                          : action.type === 'capture'
                            ? 'Camera Capture'
                            : 'Notification'}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeAction(i)}
                        aria-label={`Remove action ${i + 1}`}
                        className="p-1 rounded-lg text-slate-500 hover:text-red-300 hover:bg-red-500/12 transition-colors"
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>

                    {action.type === 'mqtt_command' ? (
                      <div className="space-y-2.5">
                        <div>
                          <label
                            htmlFor={`${actionPrefix}-actuator`}
                            className="text-[10px] font-mono uppercase tracking-wider text-slate-500 block mb-1"
                          >
                            Actuator
                          </label>
                          <select
                            id={`${actionPrefix}-actuator`}
                            value={actuatorForAction(action)?.id || '__custom'}
                            onChange={(e) => {
                              const actuator = actuators.find((item) => item.id === e.target.value);
                              updateAction(
                                i,
                                actuator
                                  ? {
                                      topic: actuator.command_topic,
                                      payload: action.payload === 'OFF' ? 'OFF' : 'ON',
                                    }
                                  : { topic: '', payload: '' },
                              );
                            }}
                            className="pio-input w-full px-3 py-2 text-xs"
                          >
                            {actuators.map((actuator) => (
                              <option key={actuator.id} value={actuator.id}>
                                {actuator.name}
                              </option>
                            ))}
                            <option value="__custom">Custom MQTT command…</option>
                          </select>
                        </div>
                        {actuatorForAction(action) ? (
                          <div>
                            <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 block mb-1">
                              Set state
                            </span>
                            <div className="grid grid-cols-2 gap-2">
                              {(['ON', 'OFF'] as const).map((state) => (
                                <button
                                  key={state}
                                  type="button"
                                  aria-pressed={action.payload === state}
                                  onClick={() => updateAction(i, { payload: state })}
                                  className={`rounded-xl border px-3 py-2 text-xs font-mono font-semibold transition-all ${
                                    action.payload === state
                                      ? state === 'ON'
                                        ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200'
                                        : 'border-red-400/60 bg-red-500/20 text-red-200'
                                      : 'border-white/[0.08] bg-black/30 text-slate-400 hover:text-slate-200'
                                  }`}
                                >
                                  {state}
                                </button>
                              ))}
                            </div>
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <label
                                htmlFor={`${actionPrefix}-topic`}
                                className="text-[10px] font-mono uppercase tracking-wider text-slate-500 block mb-1"
                              >
                                Topic
                              </label>
                              <input
                                id={`${actionPrefix}-topic`}
                                value={action.topic || ''}
                                onChange={(e) => updateAction(i, { topic: e.target.value })}
                                className="pio-input w-full px-3 py-2 text-xs font-mono"
                                placeholder="grow/command/pump/set"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={`${actionPrefix}-payload`}
                                className="text-[10px] font-mono uppercase tracking-wider text-slate-500 block mb-1"
                              >
                                Payload
                              </label>
                              <input
                                id={`${actionPrefix}-payload`}
                                value={action.payload || ''}
                                onChange={(e) => updateAction(i, { payload: e.target.value })}
                                className="pio-input w-full px-3 py-2 text-xs font-mono"
                                placeholder="ON"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    ) : action.type === 'capture' ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label
                            htmlFor={`${actionPrefix}-camera`}
                            className="text-[10px] font-mono uppercase tracking-wider text-slate-500 block mb-1"
                          >
                            Camera
                          </label>
                          <select
                            id={`${actionPrefix}-camera`}
                            value={action.camera_id || ''}
                            onChange={(e) => updateAction(i, { camera_id: e.target.value })}
                            className="pio-input w-full px-3 py-2 text-xs"
                          >
                            <option value="">Select camera...</option>
                            {missingCameraRef && (
                              <option value={action.camera_id}>
                                Camera {action.camera_id?.slice(0, 8)} (missing)
                              </option>
                            )}
                            {cameraOptions.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                                {!c.enabled ? ' (disabled)' : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label
                            htmlFor={`${actionPrefix}-grow`}
                            className="text-[10px] font-mono uppercase tracking-wider text-slate-500 block mb-1"
                          >
                            Link to grow (optional)
                          </label>
                          <select
                            id={`${actionPrefix}-grow`}
                            value={action.grow_id || ''}
                            onChange={(e) => updateAction(i, { grow_id: e.target.value })}
                            className="pio-input w-full px-3 py-2 text-xs"
                          >
                            <option value="">None</option>
                            {missingGrowRef && (
                              <option value={action.grow_id}>
                                Grow {action.grow_id?.slice(0, 8)} (missing)
                              </option>
                            )}
                            {growOptions.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name}
                                {g.status !== 'active' && g.status !== 'planning'
                                  ? ` (${g.status})`
                                  : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <div>
                          <label
                            htmlFor={`${actionPrefix}-severity`}
                            className="text-[10px] font-mono uppercase tracking-wider text-slate-500 block mb-1"
                          >
                            Severity
                          </label>
                          <select
                            id={`${actionPrefix}-severity`}
                            value={action.severity || 'warning'}
                            onChange={(e) =>
                              updateAction(i, {
                                severity: e.target.value as AutomationAction['severity'],
                              })
                            }
                            className="pio-input w-full px-3 py-2 text-xs"
                          >
                            <option value="info">Info</option>
                            <option value="warning">Warning</option>
                            <option value="critical">Critical</option>
                          </select>
                        </div>
                        <div className="sm:col-span-2">
                          <label
                            htmlFor={`${actionPrefix}-msg`}
                            className="text-[10px] font-mono uppercase tracking-wider text-slate-500 block mb-1"
                          >
                            Message (use {'{sensor}'}, {'{value}'})
                          </label>
                          <input
                            id={`${actionPrefix}-msg`}
                            value={action.message || ''}
                            onChange={(e) => updateAction(i, { message: e.target.value })}
                            className="pio-input w-full px-3 py-2 text-xs"
                            placeholder="pH too high at {value}, add buffer solution"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {form.actions.length > 0 && actionValidationMessage && (
              <p className="text-xs text-red-400" role="alert">
                {actionValidationMessage}
              </p>
            )}
          </div>

          <div className="flex gap-2.5 justify-end pt-3 border-t border-white/[0.06]">
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setShowForm(false);
                setEditId(null);
              }}
              className="pio-btn-secondary px-4 py-2 rounded-xl text-sm font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="pio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm"
            >
              {saving && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
              {saving ? 'Saving...' : editId ? 'Update Rule' : 'Create Rule'}
            </button>
          </div>
        </form>
      )}

      {/* Automation List */}
      {loading ? (
        <div className="space-y-3">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="pio-card p-5 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="h-4 w-48 rounded-md pio-shimmer" />
                <div className="h-6 w-24 rounded-full pio-shimmer" />
              </div>
              <div className="h-11 w-full rounded-xl pio-shimmer" />
            </div>
          ))}
        </div>
      ) : automations.length === 0 && !showForm ? (
        <div className="pio-card flex flex-col items-center justify-center py-20 px-6 text-center">
          <div className="flex items-center justify-center w-14 h-14 rounded-2xl bg-white/[0.04] border border-white/[0.08] mb-4">
            <Zap className="w-7 h-7 text-slate-500" aria-hidden="true" />
          </div>
          <p className="text-slate-200 font-medium">No automations configured</p>
          <p className="text-xs text-slate-500 mt-1.5 max-w-md">
            Create threshold rules to automatically dispatch MQTT commands, trigger notifications,
            or capture camera snapshots when live sensor telemetry crosses safe boundaries.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {automations.map((auto) => (
            <AutomationRuleCard
              key={auto.id}
              auto={auto}
              localSensor={sensorById.get(auto.sensor_id)}
              actuators={actuators}
              allCameras={allCameras}
              allGrows={allGrows}
              expanded={expandedId === auto.id}
              isBusy={Boolean(busyIds[auto.id])}
              now={now}
              onToggleExpand={handleToggleExpand}
              onToggleEnabled={(rule) => void handleToggle(rule)}
              onEdit={openEdit}
              onDelete={(rule) => void handleDelete(rule)}
            />
          ))}
        </div>
      )}

      {confirmDialog}
    </div>
  );
}
