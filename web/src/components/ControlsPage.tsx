import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Loader2,
  OctagonAlert,
  Power,
  Radio,
  RefreshCw,
  Terminal,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { api } from '../hooks/useApi';
import { useNow } from '../hooks/useNow';
import { useSensorStore } from '../stores/sensorStore';
import { toast } from '../stores/toastStore';
import { useConfirm } from './ConfirmDialog';
import { parseBinaryState } from '../utils/format';
import { formatRelativeTime, parseApiTimestamp } from '../utils/time';
import type { Sensor } from '../types';

const STALE_THRESHOLD_MS = 120_000;

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export function ControlsPage() {
  const { confirm, dialog } = useConfirm();

  const sensors = useSensorStore((s) => s.sensors);
  const liveValues = useSensorStore((s) => s.liveValues);
  const connected = useSensorStore((s) => s.connected);
  const setSensors = useSensorStore((s) => s.setSensors);
  const now = useNow(15_000);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sending, setSending] = useState<Record<string, boolean>>({});
  const [emergencyStopping, setEmergencyStopping] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadActuators = useCallback(
    async (opts?: { silent?: boolean; signal?: AbortSignal }) => {
      if (!opts?.silent) setLoading(true);
      setLoadError(null);
      try {
        const all = await api.sensors.list(opts?.signal);
        if (opts?.signal?.aborted || !mountedRef.current) return;
        setSensors(all);
      } catch (err) {
        if (opts?.signal?.aborted || isAbortError(err) || !mountedRef.current) return;
        setLoadError(err instanceof Error ? err.message : 'Failed to load actuators');
      } finally {
        if (!opts?.silent && !opts?.signal?.aborted && mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [setSensors],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadActuators({ signal: controller.signal });
    return () => {
      controller.abort();
    };
  }, [loadActuators]);

  const actuators = useMemo(
    () => Array.from(sensors.values()).filter((s) => s.type === 'actuator'),
    [sensors],
  );

  const controllableActuators = useMemo(
    () => actuators.filter((a) => Boolean(a.command_topic && a.command_topic.trim())),
    [actuators],
  );

  const getBinaryState = useCallback(
    (a: Sensor): 'ON' | 'OFF' | null => {
      const live = liveValues.get(a.id);
      const raw = live !== undefined ? live.value : a.last_value_text || a.last_value;
      return parseBinaryState(raw);
    },
    [liveValues],
  );

  const getLastReadingMs = useCallback(
    (a: Sensor): number | null => {
      const live = liveValues.get(a.id);
      if (live) return live.timestamp;
      return parseApiTimestamp(a.last_reading)?.getTime() ?? null;
    },
    [liveValues],
  );

  const summary = useMemo(() => {
    let running = 0;
    let off = 0;
    let stale = 0;
    for (const a of actuators) {
      const state = getBinaryState(a);
      if (state === 'ON') running += 1;
      else if (state === 'OFF') off += 1;

      const lastMs = getLastReadingMs(a);
      if (lastMs === null || now - lastMs > STALE_THRESHOLD_MS) {
        stale += 1;
      }
    }
    return { running, off, stale, total: actuators.length };
  }, [actuators, getBinaryState, getLastReadingMs, now]);

  const sendCommand = async (actuator: Sensor, state: boolean) => {
    setSending((p) => ({ ...p, [actuator.id]: true }));
    setErrors((p) => ({ ...p, [actuator.id]: '' }));
    try {
      await api.sensors.command(actuator.id, state);
      toast.success(
        `${actuator.name} → ${state ? 'ON' : 'OFF'}`,
        actuator.command_topic ? `Published to ${actuator.command_topic}` : undefined,
      );
      if (!useSensorStore.getState().connected) {
        await loadActuators({ silent: true });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Command failed';
      setErrors((p) => ({ ...p, [actuator.id]: msg }));
      toast.error(`Command failed: ${actuator.name}`, msg);
    } finally {
      if (mountedRef.current) {
        setSending((p) => ({ ...p, [actuator.id]: false }));
      }
    }
  };

  const handleEmergencyAllOff = async () => {
    if (emergencyStopping || controllableActuators.length === 0) return;

    const count = controllableActuators.length;
    const accepted = await confirm({
      title: 'Emergency All-OFF?',
      description: `Immediately publish OFF commands to all ${count} controllable actuator${count === 1 ? '' : 's'} (including relays with stale or disconnected telemetry).`,
      confirmLabel: 'Shut Down All Relays',
      variant: 'danger',
    });
    if (!accepted) return;

    setEmergencyStopping(true);
    setSending((prev) => {
      const next = { ...prev };
      for (const a of controllableActuators) next[a.id] = true;
      return next;
    });
    setErrors((prev) => {
      const next = { ...prev };
      for (const a of controllableActuators) next[a.id] = '';
      return next;
    });

    try {
      const results = await Promise.allSettled(
        controllableActuators.map((a) => api.sensors.command(a.id, false)),
      );

      let succeeded = 0;
      let failed = 0;
      const failedErrors: Record<string, string> = {};

      results.forEach((result, idx) => {
        const actuator = controllableActuators[idx];
        if (result.status === 'fulfilled') {
          succeeded += 1;
        } else {
          failed += 1;
          failedErrors[actuator.id] =
            result.reason instanceof Error ? result.reason.message : 'Emergency OFF failed';
        }
      });

      if (mountedRef.current && failed > 0) {
        setErrors((prev) => ({ ...prev, ...failedErrors }));
      }

      if (failed === 0) {
        toast.success(
          'Emergency All-OFF executed',
          `Sent OFF command to all ${succeeded} controllable actuator${succeeded === 1 ? '' : 's'}.`,
        );
      } else if (succeeded > 0) {
        toast.error(
          'Partial Emergency All-OFF',
          `${succeeded} relay${succeeded === 1 ? '' : 's'} turned OFF, ${failed} failed. Inspect highlighted relays.`,
        );
      } else {
        toast.error(
          'Emergency All-OFF failed',
          `Unable to deliver OFF commands to ${failed} actuator${failed === 1 ? '' : 's'}.`,
        );
      }

      if (!useSensorStore.getState().connected) {
        await loadActuators({ silent: true });
      }
    } finally {
      if (mountedRef.current) {
        setSending((prev) => {
          const next = { ...prev };
          for (const a of controllableActuators) next[a.id] = false;
          return next;
        });
        setEmergencyStopping(false);
      }
    }
  };

  return (
    <div className="space-y-6">
      {dialog}

      {/* Page Header */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex items-center justify-center w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500/20 to-cyan-500/15 border border-emerald-400/25 shadow-[0_0_24px_-6px_rgba(16,185,129,0.45)] shrink-0 mt-0.5">
              <Power className="w-5 h-5 text-emerald-300" aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-xl font-semibold text-slate-50 tracking-tight">
                  Actuator Controls
                </h2>
                <span
                  className={`pio-badge font-mono text-[11px] ${
                    connected
                      ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                      : 'bg-red-500/10 border-red-500/25 text-red-300'
                  }`}
                >
                  {connected ? (
                    <Wifi size={11} aria-hidden="true" />
                  ) : (
                    <WifiOff size={11} aria-hidden="true" />
                  )}
                  {connected ? 'MQTT Live' : 'Disconnected'}
                </span>
              </div>
              <p className="text-sm text-slate-400 mt-1 max-w-2xl">
                Direct hardware relay console via MQTT. Manual ON and Emergency OFF overrides
                remain operational even when live telemetry is stale or disconnected.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void loadActuators()}
              disabled={loading || emergencyStopping}
              aria-label="Refresh actuators"
              className="pio-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
              Refresh
            </button>

            <button
              type="button"
              onClick={() => void handleEmergencyAllOff()}
              disabled={emergencyStopping || controllableActuators.length === 0}
              className="pio-btn-danger inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold tracking-wide uppercase shadow-[0_0_24px_-8px_rgba(239,68,68,0.45)]"
            >
              {emergencyStopping ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <OctagonAlert size={13} aria-hidden="true" />
              )}
              {emergencyStopping ? 'Shutting Down...' : 'Emergency All-OFF'}
            </button>
          </div>
        </div>

        {/* Live Summary KPI Strip */}
        <div className="grid grid-cols-3 gap-3">
          <div className="pio-card px-4 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] font-mono uppercase tracking-[0.12em] text-slate-500">
                Running
              </div>
              <div className="text-2xl font-mono font-semibold text-emerald-300 mt-0.5 leading-none">
                {summary.running}
              </div>
            </div>
            <div className="flex items-center justify-center w-9 h-9 rounded-xl bg-emerald-500/12 border border-emerald-500/25 shrink-0">
              <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
                {summary.running > 0 && (
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 motion-reduce:hidden" />
                )}
                <span
                  className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
                    summary.running > 0
                      ? 'bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]'
                      : 'bg-emerald-900'
                  }`}
                />
              </span>
            </div>
          </div>

          <div className="pio-card px-4 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] font-mono uppercase tracking-[0.12em] text-slate-500">
                Off
              </div>
              <div className="text-2xl font-mono font-semibold text-slate-200 mt-0.5 leading-none">
                {summary.off}
              </div>
            </div>
            <div className="flex items-center justify-center w-9 h-9 rounded-xl bg-white/[0.04] border border-white/[0.08] shrink-0">
              <span className="inline-flex rounded-full h-2.5 w-2.5 bg-slate-500" aria-hidden="true" />
            </div>
          </div>

          <div className="pio-card px-4 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] font-mono uppercase tracking-[0.12em] text-slate-500">
                Stale
              </div>
              <div
                className={`text-2xl font-mono font-semibold mt-0.5 leading-none ${
                  summary.stale > 0 ? 'text-amber-300' : 'text-slate-400'
                }`}
              >
                {summary.stale}
              </div>
            </div>
            <div
              className={`flex items-center justify-center w-9 h-9 rounded-xl border shrink-0 ${
                summary.stale > 0
                  ? 'bg-amber-500/12 border-amber-500/30'
                  : 'bg-white/[0.04] border-white/[0.08]'
              }`}
            >
              <span
                className={`inline-flex rounded-full h-2.5 w-2.5 ${
                  summary.stale > 0
                    ? 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.75)]'
                    : 'bg-slate-600'
                }`}
                aria-hidden="true"
              />
            </div>
          </div>
        </div>
      </div>

      {loadError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200 backdrop-blur-md"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle size={16} className="shrink-0 text-red-400" aria-hidden="true" />
            <span className="break-words">{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => setLoadError(null)}
            aria-label="Dismiss error"
            className="p-1 rounded-lg text-red-300 hover:text-red-100 hover:bg-red-500/15 shrink-0 transition-colors"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Relay Grid */}
      {loading && actuators.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="pio-card p-5 space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl pio-shimmer shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-32 rounded-md pio-shimmer" />
                  <div className="h-3 w-24 rounded-md pio-shimmer" />
                </div>
              </div>
              <div className="h-7 w-44 rounded-lg pio-shimmer" />
              <div className="h-11 w-full rounded-xl pio-shimmer" />
            </div>
          ))}
        </div>
      ) : actuators.length === 0 ? (
        <div className="pio-card flex flex-col items-center justify-center py-20 px-6 text-center">
          <div className="flex items-center justify-center w-14 h-14 rounded-2xl bg-white/[0.04] border border-white/[0.08] mb-4">
            <Power className="w-7 h-7 text-slate-500" aria-hidden="true" />
          </div>
          <p className="text-slate-200 font-medium">No actuators discovered</p>
          <p className="text-xs text-slate-500 mt-1.5 max-w-sm">
            Hardware relays appear here automatically once Node-RED publishes MQTT discovery
            payloads.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {actuators.map((a) => {
            const state = getBinaryState(a);
            const isOn = state === 'ON';
            const lastMs = getLastReadingMs(a);
            const stale = lastMs === null || now - lastMs > STALE_THRESHOLD_MS;
            const isSending = Boolean(sending[a.id]);
            const hasCommandTopic = Boolean(a.command_topic && a.command_topic.trim());
            const error = errors[a.id];
            const lastUpdatedLabel = lastMs
              ? formatRelativeTime(new Date(lastMs).toISOString(), now)
              : null;

            return (
              <div
                key={a.id}
                className={`pio-card relative overflow-hidden p-5 flex flex-col justify-between transition-all duration-300 ${
                  isOn
                    ? 'border-emerald-500/40 bg-gradient-to-br from-emerald-950/35 via-[#0b131d]/90 to-[#091019]/90 shadow-[0_12px_36px_rgba(0,0,0,0.45),0_0_32px_-10px_rgba(16,185,129,0.42),inset_0_1px_0_rgba(52,211,153,0.18)]'
                    : 'hover:border-white/[0.12]'
                }`}
              >
                {/* Energized Top Glow Bar */}
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-x-0 top-0 h-[2px] transition-opacity duration-300 ${
                    isOn
                      ? 'opacity-100 bg-gradient-to-r from-transparent via-emerald-400 to-transparent shadow-[0_0_14px_rgba(52,211,153,0.8)]'
                      : 'opacity-0'
                  }`}
                />

                <div>
                  {/* Card Header: Power Core Ring + Title + Switch */}
                  <div className="flex items-start justify-between gap-3 mb-4">
                    <div className="flex items-center gap-3.5 min-w-0">
                      {/* Power Core Ring */}
                      <div className="relative flex items-center justify-center w-11 h-11 shrink-0">
                        {isOn && (
                          <>
                            <span
                              aria-hidden="true"
                              className="absolute inset-0 rounded-full border border-emerald-400/45 animate-ping opacity-35 motion-reduce:hidden"
                            />
                            <span
                              aria-hidden="true"
                              className="absolute -inset-1 rounded-full bg-emerald-400/15 blur-md"
                            />
                          </>
                        )}
                        <div
                          className={`relative flex items-center justify-center w-11 h-11 rounded-full border transition-all duration-300 ${
                            isOn
                              ? 'bg-gradient-to-b from-emerald-400/25 to-emerald-600/20 border-emerald-400/60 text-emerald-300 shadow-[0_0_20px_-2px_rgba(16,185,129,0.65),inset_0_1px_0_rgba(255,255,255,0.2)]'
                              : 'bg-white/[0.03] border-white/[0.09] text-slate-500 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]'
                          }`}
                        >
                          <Power size={18} aria-hidden="true" />
                        </div>
                      </div>

                      <div className="min-w-0">
                        <h3 className="text-[15px] font-semibold text-slate-100 truncate tracking-tight">
                          {a.name}
                        </h3>
                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                          <span
                            className={`pio-badge text-[10px] font-mono px-2 py-0.5 uppercase tracking-wider ${
                              state === 'ON'
                                ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300'
                                : state === 'OFF'
                                  ? 'bg-white/[0.05] border-white/[0.1] text-slate-400'
                                  : 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                state === 'ON'
                                  ? 'bg-emerald-400'
                                  : state === 'OFF'
                                    ? 'bg-slate-500'
                                    : 'bg-amber-400'
                              }`}
                              aria-hidden="true"
                            />
                            {state === 'ON' ? 'RUNNING' : state === 'OFF' ? 'OFF' : 'UNKNOWN'}
                          </span>

                          <span
                            className={`pio-badge text-[10px] font-mono px-2 py-0.5 ${
                              stale
                                ? 'bg-amber-500/12 border-amber-500/30 text-amber-300'
                                : 'bg-cyan-500/10 border-cyan-500/25 text-cyan-300'
                            }`}
                          >
                            {stale ? 'STALE' : 'LIVE'}
                          </span>

                          {lastUpdatedLabel && (
                            <span className="text-[10px] font-mono text-slate-500">
                              {lastUpdatedLabel}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {hasCommandTopic ? (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={isOn}
                        aria-label={`Toggle ${a.name} ${isOn ? 'OFF' : 'ON'}`}
                        onClick={() => void sendCommand(a, !isOn)}
                        disabled={isSending || emergencyStopping}
                        title={isOn ? 'Turn OFF' : 'Turn ON'}
                        className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border p-0.5 transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 disabled:opacity-45 ${
                          isOn
                            ? 'bg-emerald-500/30 border-emerald-400/60 shadow-[0_0_16px_-2px_rgba(16,185,129,0.55)]'
                            : 'bg-black/40 border-white/[0.12] hover:border-white/[0.22]'
                        }`}
                      >
                        <span
                          className={`inline-block h-5 w-5 rounded-full transition-transform duration-200 shadow-sm ${
                            isOn
                              ? 'translate-x-5 bg-emerald-300 shadow-[0_0_10px_rgba(52,211,153,0.9)]'
                              : 'translate-x-0.5 bg-slate-400'
                          }`}
                        />
                      </button>
                    ) : (
                      <span className="pio-badge text-[10px] font-mono bg-white/[0.04] border-white/[0.09] text-slate-400 shrink-0">
                        read-only
                      </span>
                    )}
                  </div>

                  {/* Command Topic Chip */}
                  {hasCommandTopic && a.command_topic && (
                    <div className="mb-4">
                      <span
                        title={`Command topic: ${a.command_topic}`}
                        className="inline-flex items-center gap-1.5 max-w-full px-2.5 py-1 rounded-lg bg-black/35 border border-white/[0.07] text-[11px] font-mono text-slate-300"
                      >
                        <Radio size={11} className="text-emerald-400/80 shrink-0" aria-hidden="true" />
                        <span className="truncate">{a.command_topic}</span>
                      </span>
                    </div>
                  )}

                  {/* Tactile Segmented ON / OFF Console */}
                  {hasCommandTopic && (
                    <div
                      role="group"
                      aria-label={`${a.name} manual override controls`}
                      className="pio-panel p-1.5 grid grid-cols-2 gap-1.5"
                    >
                      <button
                        type="button"
                        aria-label={`Turn ${a.name} ON`}
                        onClick={() => void sendCommand(a, true)}
                        disabled={isSending || emergencyStopping}
                        className={`inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg text-xs font-mono font-semibold tracking-wider uppercase transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 disabled:opacity-45 ${
                          state === 'ON' && !stale
                            ? 'bg-gradient-to-b from-emerald-500 to-emerald-600 text-white shadow-[0_0_20px_-4px_rgba(16,185,129,0.75),inset_0_1px_0_rgba(255,255,255,0.25)]'
                            : 'bg-white/[0.04] hover:bg-emerald-500/20 text-slate-300 hover:text-emerald-200 border border-white/[0.06] hover:border-emerald-400/40'
                        }`}
                      >
                        {isSending ? (
                          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              state === 'ON' && !stale ? 'bg-white' : 'bg-emerald-400/70'
                            }`}
                            aria-hidden="true"
                          />
                        )}
                        {isSending ? 'Sending' : 'ON'}
                      </button>

                      <button
                        type="button"
                        aria-label={`Turn ${a.name} OFF`}
                        onClick={() => void sendCommand(a, false)}
                        disabled={isSending || emergencyStopping}
                        className={`inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg text-xs font-mono font-semibold tracking-wider uppercase transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400/70 disabled:opacity-45 ${
                          state === 'OFF' && !stale
                            ? 'bg-white/[0.08] border border-white/[0.14] text-slate-200 hover:bg-red-500/25 hover:border-red-400/45 hover:text-red-200'
                            : 'bg-red-500/12 hover:bg-red-500/25 border border-red-500/30 hover:border-red-400/50 text-red-200'
                        }`}
                      >
                        {isSending ? (
                          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              state === 'OFF' && !stale ? 'bg-slate-400' : 'bg-red-400'
                            }`}
                            aria-hidden="true"
                          />
                        )}
                        {isSending ? 'Sending' : 'OFF'}
                      </button>
                    </div>
                  )}

                  {error && (
                    <div
                      className="flex items-center gap-2 mt-3 px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-300"
                      role="alert"
                    >
                      <AlertTriangle size={13} className="shrink-0 text-red-400" aria-hidden="true" />
                      <span className="break-words">{error}</span>
                    </div>
                  )}
                </div>

                {/* Hardware Telemetry Metadata */}
                <div className="mt-4 pt-3 border-t border-white/[0.06] flex flex-col gap-1 text-[10px] font-mono text-slate-500 break-all">
                  <div className="flex items-center gap-1.5">
                    <Terminal size={10} className="text-slate-600 shrink-0" aria-hidden="true" />
                    <span className="text-slate-600">ID:</span>
                    <span className="text-slate-400">{a.id}</span>
                  </div>
                  <div className="pl-4">
                    <span className="text-slate-600">STATE: </span>
                    <span className="text-slate-400">{a.topic}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
