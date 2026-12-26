import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { Sensor } from '../types';
import { useSensorStore } from '../stores/sensorStore';
import { toast } from '../stores/toastStore';
import { api } from '../hooks/useApi';
import { useNow } from '../hooks/useNow';
import { parseApiTimestamp } from '../utils/time';
import { parseBinaryState } from '../utils/format';
import { Loader2, Power, TrendingUp } from 'lucide-react';

export interface ActuatorTileProps {
  sensor: Sensor;
  selected?: boolean;
  onClick?: () => void;
  onQuickToggle?: (sensor: Sensor, nextOn: boolean) => Promise<void>;
}

const STALE_THRESHOLD_MS = 120_000;

export const ActuatorTile = memo(function ActuatorTile({
  sensor,
  selected = false,
  onClick,
  onQuickToggle,
}: ActuatorTileProps) {
  const live = useSensorStore((s) => s.liveValues.get(sensor.id));
  const now = useNow(15_000);
  const [toggling, setToggling] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const rawValue = live?.value ?? (sensor.last_value_text || sensor.last_value);
  const state = parseBinaryState(rawValue);
  const isOn = state === 'ON';
  const statusLabel = state === 'ON' ? 'RUNNING' : state === 'OFF' ? 'OFF' : '--';

  const lastReadingMs = useMemo(
    () => parseApiTimestamp(sensor.last_reading)?.getTime() ?? null,
    [sensor.last_reading],
  );
  const lastUpdatedMs = live ? (live.receivedAt ?? live.timestamp) : lastReadingMs;
  const stale = lastUpdatedMs === null || now - lastUpdatedMs > STALE_THRESHOLD_MS;

  const hasCommandTopic = Boolean(sensor.command_topic && sensor.command_topic.trim().length > 0);

  const handleToggle = useCallback(
    async (e: MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      if (toggling || !hasCommandTopic) return;

      const nextOn = !isOn;
      setToggling(true);
      try {
        if (onQuickToggle) {
          await onQuickToggle(sensor, nextOn);
        } else {
          await api.sensors.command(sensor.id, nextOn);
        }
        toast.success(
          `${sensor.name} turned ${nextOn ? 'ON' : 'OFF'}`,
          'Relay command dispatched via MQTT',
        );
      } catch (err) {
        toast.error(
          `Failed to toggle ${sensor.name}`,
          err instanceof Error && err.message ? err.message : 'Command failed',
        );
      } finally {
        if (mountedRef.current) {
          setToggling(false);
        }
      }
    },
    [hasCommandTopic, isOn, onQuickToggle, sensor, toggling],
  );

  const handleCardClick = useCallback(() => {
    onClick?.();
  }, [onClick]);

  const handlePrimaryClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      onClick?.();
    },
    [onClick],
  );

  return (
    <div
      onClick={handleCardClick}
      className={`pio-card-interactive group relative overflow-hidden flex items-center gap-2.5 p-3.5 w-full cursor-pointer ${
        isOn
          ? 'border-emerald-500/40 bg-[#0a1817]/85 shadow-[0_10px_32px_rgba(0,0,0,0.42),0_0_26px_-6px_rgba(16,185,129,0.34),inset_0_1px_0_rgba(52,211,153,0.16)]'
          : ''
      } ${
        selected
          ? 'ring-2 ring-emerald-400/50 border-emerald-400/70 shadow-[0_12px_36px_rgba(0,0,0,0.45),0_0_28px_-6px_rgba(16,185,129,0.45)]'
          : ''
      }`}
    >
      {/* Subtle ambient energized glow when running */}
      {isOn && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 w-36 opacity-25"
          style={{
            background:
              'radial-gradient(ellipse 90% 90% at 15% 50%, rgba(16, 185, 129, 0.7), transparent 75%)',
          }}
        />
      )}

      {/* Main clickable body — opens telemetry chart */}
      <button
        type="button"
        onClick={handlePrimaryClick}
        aria-pressed={selected}
        aria-label={`${selected ? 'Close' : 'View'} ${sensor.name} history chart (${statusLabel})`}
        className="relative z-10 flex items-center gap-3 flex-1 min-w-0 text-left rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/75"
      >
        {/* Energized power icon well with subtle animated status ring */}
        <div className="relative shrink-0">
          {isOn && !stale && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -inset-0.5 rounded-xl border border-emerald-400/45 animate-pulse motion-reduce:hidden"
            />
          )}
          <div
            className={`relative flex items-center justify-center w-10 h-10 rounded-xl transition-all duration-200 ${
              isOn
                ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/40 shadow-[0_0_18px_-4px_rgba(16,185,129,0.65)]'
                : 'bg-white/[0.04] text-slate-400 ring-1 ring-white/[0.07] group-hover:text-slate-200'
            }`}
          >
            <Power size={18} aria-hidden="true" />
          </div>
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-sm font-medium text-slate-100 truncate">{sensor.name}</span>
            <TrendingUp
              size={13}
              aria-hidden="true"
              className={`shrink-0 transition-all ${
                selected
                  ? 'text-emerald-400 opacity-100'
                  : 'text-slate-500 opacity-0 group-hover:opacity-100 group-hover:text-emerald-400'
              }`}
            />
          </div>
          <div className="flex items-center gap-1.5 mt-0.5">
            {stale ? (
              <span
                title="No recent reading (>2m)"
                className="px-1.5 py-px rounded-full text-[9px] font-mono font-medium uppercase tracking-wider bg-amber-500/10 text-amber-300/85 border border-amber-500/25"
              >
                STALE
              </span>
            ) : (
              <span
                title="Live telemetry"
                className="relative flex h-1.5 w-1.5 shrink-0"
                aria-hidden="true"
              >
                {isOn && (
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-70 motion-reduce:hidden" />
                )}
                <span
                  className={`relative inline-flex rounded-full h-1.5 w-1.5 ${
                    isOn
                      ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]'
                      : 'bg-slate-500'
                  }`}
                />
              </span>
            )}
            <span
              className={`text-[11px] font-mono font-medium tracking-wider ${
                isOn ? 'text-emerald-300' : 'text-slate-400'
              }`}
            >
              {statusLabel}
            </span>
          </div>
        </div>
      </button>

      {/* Inline tactile ON/OFF relay pill switch */}
      {hasCommandTopic && (
        <button
          type="button"
          role="switch"
          aria-checked={isOn}
          aria-label={`Turn ${sensor.name} ${isOn ? 'OFF' : 'ON'}`}
          title={`Quick toggle ${sensor.name} ${isOn ? 'OFF' : 'ON'}`}
          disabled={toggling}
          onClick={handleToggle}
          className={`relative z-10 inline-flex items-center w-[46px] h-[26px] rounded-full p-0.5 border transition-all duration-200 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80 disabled:opacity-60 disabled:cursor-wait ${
            isOn
              ? 'bg-emerald-500/25 border-emerald-400/60 shadow-[inset_0_0_10px_rgba(16,185,129,0.3),0_0_14px_-4px_rgba(16,185,129,0.55)]'
              : 'bg-black/50 border-white/15 hover:border-white/25'
          }`}
        >
          <span
            className={`flex items-center justify-center w-5 h-5 rounded-full shadow-md transition-transform duration-200 ${
              isOn
                ? 'translate-x-5 bg-emerald-400 text-emerald-950'
                : 'translate-x-0 bg-slate-400 text-slate-950'
            }`}
          >
            {toggling && <Loader2 size={11} className="animate-spin" aria-hidden="true" />}
          </span>
        </button>
      )}
    </div>
  );
});
