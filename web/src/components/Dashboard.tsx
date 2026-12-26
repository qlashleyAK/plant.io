import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useSensorStore, type LiveValue } from '../stores/sensorStore';
import { SensorGauge, classifySegmentColor, getSegmentColor } from './SensorGauge';
import { ActuatorTile } from './ActuatorTile';
import { api } from '../hooks/useApi';
import { useNow } from '../hooks/useNow';
import { parseApiTimestamp, formatLocalDateOnly } from '../utils/time';
import { parseBinaryState } from '../utils/format';
import type { Grow, Sensor } from '../types';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Box,
  Camera,
  CheckCircle2,
  Droplets,
  Gauge,
  HeartPulse,
  Power,
  RefreshCw,
  Search,
  Sparkles,
  Sprout,
  Thermometer,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';

const TimeSeriesChart = lazy(() =>
  import('./TimeSeriesChart').then((m) => ({ default: m.TimeSeriesChart })),
);

const STALE_THRESHOLD_MS = 120_000;
const YMD_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})/;

type SensorCategory = 'all' | 'water' | 'environment' | 'flow' | 'alerts';
type SensorHealth = 'optimal' | 'warn' | 'alert' | 'stale';

interface CategoryOption {
  id: SensorCategory;
  label: string;
}

const CATEGORY_OPTIONS: readonly CategoryOption[] = [
  { id: 'all', label: 'All' },
  { id: 'water', label: 'Water & Nutrients' },
  { id: 'environment', label: 'Environment' },
  { id: 'flow', label: 'Flow & Pressure' },
  { id: 'alerts', label: 'Alerts' },
];

const WATER_RE =
  /(^|[^a-z])(ph|ec|tds|orp|rtd)([^a-z]|$)|water|tank|reservoir|nutrient|conductivity|salinity|dissolved/i;
const WATER_TEMP_RE = /water|tank|reservoir|rtd/i;
const ENV_RE =
  /humidity|hygro|light|lux|par|ppfd|tent|canopy|vpd|co2|ambient|air/i;
const TEMP_RE = /temp/i;
const FLOW_RE = /pressure|flow|level|psi|bar|lpm|gpm|ultrasonic|depth|float/i;

function matchesSensorCategory(sensor: Sensor, category: Exclude<SensorCategory, 'alerts'>): boolean {
  if (category === 'all') return true;
  const hay = `${sensor.id} ${sensor.name} ${sensor.unit}`;
  if (category === 'water') {
    return WATER_RE.test(hay);
  }
  if (category === 'flow') {
    return FLOW_RE.test(hay);
  }
  // Environment: humidity/light/tent/etc., or air/ambient temp (excluding water/tank/RTD temp)
  return ENV_RE.test(hay) || (TEMP_RE.test(hay) && !WATER_TEMP_RE.test(hay));
}

function matchesSearchQuery(sensor: Sensor, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    sensor.name.toLowerCase().includes(q) ||
    sensor.id.toLowerCase().includes(q) ||
    sensor.unit.toLowerCase().includes(q)
  );
}

function evaluateSensorHealth(
  sensor: Sensor,
  live: LiveValue | undefined,
  nowMs: number,
): SensorHealth {
  const lastReadingMs = parseApiTimestamp(sensor.last_reading)?.getTime() ?? null;
  const lastUpdatedMs = live ? (live.receivedAt ?? live.timestamp) : lastReadingMs;
  if (lastUpdatedMs === null || nowMs - lastUpdatedMs > STALE_THRESHOLD_MS) {
    return 'stale';
  }

  const liveNum = live
    ? typeof live.value === 'number'
      ? live.value
      : Number(live.value)
    : null;
  const value =
    liveNum !== null && Number.isFinite(liveNum)
      ? liveNum
      : sensor.last_value !== null && Number.isFinite(sensor.last_value)
        ? sensor.last_value
        : null;

  if (sensor.gauge_config && value !== null) {
    return classifySegmentColor(getSegmentColor(value, sensor.gauge_config));
  }
  return 'optimal';
}

function computeGrowDay(startDate: string | null | undefined, nowMs: number): number | null {
  if (!startDate) return null;
  const now = new Date(nowMs);
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const trimmed = startDate.trim();
  const match = YMD_PREFIX_RE.exec(trimmed);

  let startMidnight: number | null = null;
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const localStart = new Date(year, month - 1, day);
    if (
      localStart.getFullYear() === year &&
      localStart.getMonth() === month - 1 &&
      localStart.getDate() === day
    ) {
      startMidnight = localStart.getTime();
    }
  }

  if (startMidnight === null) {
    const parsed = parseApiTimestamp(trimmed);
    if (!parsed) return null;
    startMidnight = new Date(
      parsed.getFullYear(),
      parsed.getMonth(),
      parsed.getDate(),
    ).getTime();
  }

  const diffDays = Math.round((todayMidnight - startMidnight) / 86_400_000);
  return Math.max(1, diffDays + 1);
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading telemetry">
      {/* KPI Hero skeleton */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div key={idx} className="pio-card p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="h-3.5 w-24 rounded-md pio-shimmer" />
              <div className="h-5 w-14 rounded-full pio-shimmer" />
            </div>
            <div className="h-6 w-36 rounded-lg pio-shimmer" />
            <div className="h-2.5 w-full rounded-full pio-shimmer" />
          </div>
        ))}
      </div>

      {/* Filter toolbar skeleton */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div key={idx} className="h-8 w-24 rounded-xl pio-shimmer" />
          ))}
        </div>
        <div className="h-9 w-56 rounded-xl pio-shimmer" />
      </div>

      {/* Sensors grid skeleton */}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div key={idx} className="pio-card p-4 flex flex-col items-center gap-3">
            <div className="w-20 h-20 rounded-full pio-shimmer" />
            <div className="h-3 w-20 rounded pio-shimmer" />
            <div className="h-5 w-full rounded pio-shimmer" />
          </div>
        ))}
      </div>

      {/* Actuators grid skeleton */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div key={idx} className="pio-card p-3.5 flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl pio-shimmer shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="h-3.5 w-24 rounded pio-shimmer" />
              <div className="h-2.5 w-14 rounded pio-shimmer" />
            </div>
            <div className="w-11 h-6 rounded-full pio-shimmer shrink-0" />
          </div>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Isolated Hero KPI Cards (keep live MQTT subscriptions strictly scoped)    */
/* -------------------------------------------------------------------------- */

function ActiveGrowHeroCard() {
  const [grows, setGrows] = useState<Grow[] | null>(null);
  const now = useNow(60_000);

  useEffect(() => {
    const controller = new AbortController();
    api.grows
      .list(controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) {
          setGrows(list);
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!controller.signal.aborted) {
          setGrows([]);
        }
      });

    return () => {
      controller.abort();
    };
  }, []);

  const activeGrow = useMemo(() => {
    if (!grows || grows.length === 0) return null;
    return grows.find((g) => g.status === 'active') ?? null;
  }, [grows]);

  const growDay = useMemo(
    () => (activeGrow ? computeGrowDay(activeGrow.start_date, now) : null),
    [activeGrow, now],
  );

  const subtitle = useMemo(() => {
    if (!activeGrow) return '';
    const parts = [activeGrow.strain, activeGrow.grow_medium]
      .map((s) => s?.trim())
      .filter((s): s is string => Boolean(s));
    if (parts.length > 0) return parts.join(' · ');
    const started = formatLocalDateOnly(activeGrow.start_date);
    return started ? `Started ${started}` : 'Active cultivation cycle';
  }, [activeGrow]);

  return (
    <Link
      to="/grows"
      className="pio-card-interactive group relative overflow-hidden p-4 flex flex-col justify-between min-h-[124px] focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/75"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-8 -right-8 w-28 h-28 rounded-full opacity-20 group-hover:opacity-30 transition-opacity"
        style={{
          background: 'radial-gradient(circle, rgba(16, 185, 129, 0.7), transparent 70%)',
        }}
      />

      <div className="relative flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <Sprout size={13} className="text-emerald-400" aria-hidden="true" />
          Active Grow
        </span>
        {activeGrow && growDay !== null ? (
          <span className="pio-badge bg-emerald-500/15 text-emerald-300 border-emerald-500/35 font-mono">
            Day {growDay}
          </span>
        ) : (
          <ArrowUpRight
            size={15}
            aria-hidden="true"
            className="text-slate-500 group-hover:text-emerald-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all"
          />
        )}
      </div>

      {grows === null ? (
        <div className="space-y-2 mt-3">
          <div className="h-5 w-36 rounded-md pio-shimmer" />
          <div className="h-3 w-28 rounded-md pio-shimmer" />
        </div>
      ) : activeGrow ? (
        <div className="relative mt-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-slate-100 truncate group-hover:text-white transition-colors">
              {activeGrow.name}
            </h3>
            <ArrowUpRight
              size={15}
              aria-hidden="true"
              className="text-slate-500 group-hover:text-emerald-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all shrink-0"
            />
          </div>
          <p className="text-xs text-slate-400 truncate mt-1">{subtitle}</p>
        </div>
      ) : (
        <div className="relative mt-3">
          <div className="text-base font-semibold text-slate-200 group-hover:text-emerald-300 transition-colors">
            Start a grow
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Open Lab Notebook to launch a protocol
          </p>
        </div>
      )}
    </Link>
  );
}

function VitalityHeroCard({ sensorList }: { sensorList: Sensor[] }) {
  const liveValues = useSensorStore((s) => s.liveValues);
  const now = useNow(15_000);

  const summary = useMemo(() => {
    const total = sensorList.length;
    let online = 0;
    let optimal = 0;
    let warnOrAlert = 0;
    let stale = 0;

    for (const sensor of sensorList) {
      const health = evaluateSensorHealth(sensor, liveValues.get(sensor.id), now);
      if (health === 'stale') {
        stale += 1;
      } else {
        online += 1;
        if (health === 'optimal') {
          optimal += 1;
        } else {
          warnOrAlert += 1;
        }
      }
    }

    const pct = total > 0 ? Math.round((online / total) * 100) : 0;
    return { total, online, optimal, warnOrAlert, stale, pct };
  }, [sensorList, liveValues, now]);

  return (
    <div className="pio-card relative overflow-hidden p-4 flex flex-col justify-between min-h-[124px]">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <HeartPulse size={13} className="text-emerald-400" aria-hidden="true" />
          System Vitality
        </span>
        <span className="text-[11px] font-mono text-emerald-300/90">
          {summary.total > 0 ? `${summary.pct}%` : '--'}
        </span>
      </div>

      <div className="mt-2">
        <div className="flex items-baseline gap-1.5">
          <span className="text-2xl font-semibold font-mono text-slate-100 leading-none">
            {summary.online}
          </span>
          <span className="text-sm font-mono text-slate-500">/ {summary.total}</span>
          <span className="text-xs text-slate-400 ml-1">live sensors</span>
        </div>

        {/* Animated emerald progress bar */}
        <div
          className="mt-2.5 h-1.5 w-full rounded-full bg-white/[0.06] overflow-hidden"
          role="progressbar"
          aria-valuenow={summary.pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Live sensor ratio"
        >
          <div
            className="h-full rounded-full bg-gradient-to-r from-emerald-500 via-emerald-400 to-teal-300 shadow-[0_0_12px_rgba(16,185,129,0.55)] transition-all duration-500"
            style={{ width: `${summary.pct}%` }}
          />
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono">
        <span className="inline-flex items-center gap-1.5 text-emerald-300/90">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
          {summary.optimal} optimal
        </span>
        <span
          className={`inline-flex items-center gap-1.5 ${
            summary.warnOrAlert > 0 ? 'text-amber-300' : 'text-slate-500'
          }`}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              summary.warnOrAlert > 0 ? 'bg-amber-400 animate-pulse' : 'bg-slate-600'
            }`}
            aria-hidden="true"
          />
          {summary.warnOrAlert} alert{summary.warnOrAlert === 1 ? '' : 's'}
        </span>
        {summary.stale > 0 && (
          <span className="inline-flex items-center gap-1 text-slate-400">
            · {summary.stale} stale
          </span>
        )}
      </div>
    </div>
  );
}

function ActuatorsHeroCard({ actuatorList }: { actuatorList: Sensor[] }) {
  const liveValues = useSensorStore((s) => s.liveValues);

  const actuatorStates = useMemo(
    () =>
      actuatorList.map((actuator) => {
        const live = liveValues.get(actuator.id);
        const raw = live?.value ?? (actuator.last_value_text || actuator.last_value);
        const isOn = parseBinaryState(raw) === 'ON';
        return { id: actuator.id, name: actuator.name, isOn };
      }),
    [actuatorList, liveValues],
  );

  const runningCount = useMemo(
    () => actuatorStates.reduce((acc, item) => acc + (item.isOn ? 1 : 0), 0),
    [actuatorStates],
  );

  const visibleDots = actuatorStates.slice(0, 12);
  const overflowDots = Math.max(0, actuatorStates.length - visibleDots.length);

  return (
    <Link
      to="/controls"
      className="pio-card-interactive group relative overflow-hidden p-4 flex flex-col justify-between min-h-[124px] focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/75"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <Power size={13} className="text-emerald-400" aria-hidden="true" />
          Actuators Live
        </span>
        <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 group-hover:text-emerald-300 transition-colors">
          Controls
          <ArrowUpRight
            size={13}
            aria-hidden="true"
            className="group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform"
          />
        </span>
      </div>

      <div className="mt-2 flex items-baseline gap-1.5">
        <span
          className={`text-2xl font-semibold font-mono leading-none ${
            runningCount > 0 ? 'text-emerald-300' : 'text-slate-100'
          }`}
        >
          {runningCount}
        </span>
        <span className="text-sm font-mono text-slate-500">/ {actuatorList.length}</span>
        <span className="text-xs text-slate-400 ml-1">running</span>
      </div>

      {/* Live glowing indicator dots for every actuator */}
      <div className="mt-3 flex flex-wrap items-center gap-1.5 min-h-[18px]">
        {visibleDots.length > 0 ? (
          <>
            {visibleDots.map((a) => (
              <span
                key={a.id}
                title={`${a.name}: ${a.isOn ? 'RUNNING' : 'OFF'}`}
                className={`inline-block w-2.5 h-2.5 rounded-full border transition-all ${
                  a.isOn
                    ? 'bg-emerald-400 border-emerald-300/80 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                    : 'bg-white/[0.06] border-white/[0.12]'
                }`}
              />
            ))}
            {overflowDots > 0 && (
              <span className="text-[10px] font-mono text-slate-400 ml-0.5">+{overflowDots}</span>
            )}
          </>
        ) : (
          <span className="text-xs text-slate-500">No actuators registered</span>
        )}
      </div>
    </Link>
  );
}

function QuickLaunchHeroCard() {
  const connected = useSensorStore((s) => s.connected);

  return (
    <div className="pio-card relative overflow-hidden p-4 flex flex-col justify-between min-h-[124px]">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-slate-400">
          <Activity size={13} className="text-emerald-400" aria-hidden="true" />
          Quick Launch
        </span>
        <span
          role="status"
          aria-live="polite"
          className={`pio-badge font-mono text-[10px] px-2 py-0.5 ${
            connected
              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
              : 'bg-red-500/15 text-red-300 border-red-500/30'
          }`}
        >
          {connected ? (
            <>
              <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 motion-reduce:hidden" />
                <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-400" />
              </span>
              <Wifi size={10} aria-hidden="true" />
              MQTT Live
            </>
          ) : (
            <>
              <WifiOff size={10} aria-hidden="true" />
              Offline
            </>
          )}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 mt-3">
        <Link
          to="/digital-twin"
          className="pio-panel group flex flex-col items-center justify-center gap-1.5 py-2.5 px-2 hover:border-cyan-400/40 hover:bg-cyan-500/[0.08] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/75"
        >
          <Box
            size={16}
            aria-hidden="true"
            className="text-cyan-400 group-hover:scale-110 transition-transform"
          />
          <span className="text-[11px] font-medium text-slate-300 group-hover:text-white truncate max-w-full">
            3D Twin
          </span>
        </Link>

        <Link
          to="/assistant"
          className="pio-panel group flex flex-col items-center justify-center gap-1.5 py-2.5 px-2 hover:border-emerald-400/40 hover:bg-emerald-500/[0.08] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/75"
        >
          <Sparkles
            size={16}
            aria-hidden="true"
            className="text-emerald-400 group-hover:scale-110 transition-transform"
          />
          <span className="text-[11px] font-medium text-slate-300 group-hover:text-white truncate max-w-full">
            AI Assist
          </span>
        </Link>

        <Link
          to="/cameras"
          className="pio-panel group flex flex-col items-center justify-center gap-1.5 py-2.5 px-2 hover:border-sky-400/40 hover:bg-sky-500/[0.08] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/75"
        >
          <Camera
            size={16}
            aria-hidden="true"
            className="text-sky-400 group-hover:scale-110 transition-transform"
          />
          <span className="text-[11px] font-medium text-slate-300 group-hover:text-white truncate max-w-full">
            Cameras
          </span>
        </Link>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Isolated Alert Counter & Alerts Grid (keeps Dashboard free of live ticks) */
/* -------------------------------------------------------------------------- */

function AlertsCountPill({ sensorList }: { sensorList: Sensor[] }) {
  const liveValues = useSensorStore((s) => s.liveValues);
  const now = useNow(15_000);

  const count = useMemo(() => {
    let total = 0;
    for (const sensor of sensorList) {
      if (evaluateSensorHealth(sensor, liveValues.get(sensor.id), now) !== 'optimal') {
        total += 1;
      }
    }
    return total;
  }, [sensorList, liveValues, now]);

  if (count === 0) return null;
  return (
    <span className="px-1.5 py-px rounded-full text-[10px] font-mono bg-amber-500/20 text-amber-300 border border-amber-500/35">
      {count}
    </span>
  );
}

function AlertsSensorGrid({
  sensorList,
  searchQuery,
  chartSensorIdSet,
  onSelectSensor,
  onResetFilters,
}: {
  sensorList: Sensor[];
  searchQuery: string;
  chartSensorIdSet: Set<string>;
  onSelectSensor: (sensorId: string) => void;
  onResetFilters: () => void;
}) {
  const liveValues = useSensorStore((s) => s.liveValues);
  const now = useNow(15_000);

  const filtered = useMemo(
    () =>
      sensorList.filter(
        (sensor) =>
          matchesSearchQuery(sensor, searchQuery) &&
          evaluateSensorHealth(sensor, liveValues.get(sensor.id), now) !== 'optimal',
      ),
    [sensorList, searchQuery, liveValues, now],
  );

  if (filtered.length === 0) {
    return (
      <div className="pio-card p-8 flex flex-col items-center justify-center text-center gap-2">
        <div className="w-10 h-10 rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
          <CheckCircle2 size={20} aria-hidden="true" />
        </div>
        <div className="text-sm font-medium text-slate-200">
          {searchQuery ? 'No matching alert sensors' : 'All sensors operating within optimal bounds'}
        </div>
        <button
          type="button"
          onClick={onResetFilters}
          className="mt-1 pio-btn-secondary px-3 py-1.5 rounded-xl text-xs font-medium"
        >
          Show all sensors
        </button>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5">
      {filtered.map((sensor) => (
        <SensorGauge
          key={sensor.id}
          sensor={sensor}
          selected={chartSensorIdSet.has(sensor.id)}
          onClick={() => onSelectSensor(sensor.id)}
        />
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Main Dashboard Command Center                                             */
/* -------------------------------------------------------------------------- */

export function Dashboard() {
  const sensors = useSensorStore((s) => s.sensors);
  const setSensors = useSensorStore((s) => s.setSensors);
  const seedHistory = useSensorStore((s) => s.seedHistory);

  const [loading, setLoading] = useState(() => useSensorStore.getState().sensors.size === 0);
  const [error, setError] = useState<string | null>(null);
  const [chartSensorIds, setChartSensorIds] = useState<string[]>([]);
  const [category, setCategory] = useState<SensorCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const activeControllerRef = useRef<AbortController | null>(null);
  const seededHistoryIdsRef = useRef<Set<string>>(new Set());

  const fetchSensors = useCallback(
    async (isBackground = false) => {
      activeControllerRef.current?.abort();
      const controller = new AbortController();
      activeControllerRef.current = controller;

      if (!isBackground && useSensorStore.getState().sensors.size === 0) {
        setLoading(true);
      }

      try {
        const list = await api.sensors.list(controller.signal);
        if (controller.signal.aborted) return;
        setSensors(list);
        setError(null);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isBackground || useSensorStore.getState().sensors.size === 0) {
          setError(err instanceof Error ? err.message : 'Failed to load sensors');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [setSensors],
  );

  useEffect(() => {
    void fetchSensors(false);

    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer !== null) return;
      timer = setInterval(() => void fetchSensors(true), 30_000);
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
        void fetchSensors(true);
        start();
      }
    };

    if (!document.hidden) {
      start();
    }
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      stop();
      document.removeEventListener('visibilitychange', handleVisibility);
      activeControllerRef.current?.abort();
    };
  }, [fetchSensors]);

  const sensorList = useMemo(
    () => Array.from(sensors.values()).filter((s) => s.type === 'sensor'),
    [sensors],
  );

  const actuatorList = useMemo(
    () => Array.from(sensors.values()).filter((s) => s.type === 'actuator'),
    [sensors],
  );

  const numericSensorIdsKey = useMemo(
    () =>
      sensorList
        .filter((s) => s.data_type !== 'binary')
        .map((s) => s.id)
        .sort()
        .join(','),
    [sensorList],
  );

  // Seed sparkline history for all numeric sensors in ONE batched analytics request on initial load
  useEffect(() => {
    if (!numericSensorIdsKey) return;
    const ids = numericSensorIdsKey.split(',').filter(Boolean);
    const currentHistory = useSensorStore.getState().liveHistory;
    const toSeed = ids.filter(
      (id) => !seededHistoryIdsRef.current.has(id) && (currentHistory.get(id)?.length ?? 0) < 2,
    );
    if (toSeed.length === 0) return;

    const controller = new AbortController();
    const fromIso = new Date(Date.now() - 3_600_000).toISOString();

    api.analytics
      .history(
        {
          sensors: toSeed.join(','),
          from: fromIso,
          resolution: 'minute',
        },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return;

        const grouped = new Map<string, Array<{ tsMs: number; value: number }>>();
        for (const row of res.telemetry ?? []) {
          const sid = row.sensor_id;
          if (!sid || typeof row.value !== 'number' || !Number.isFinite(row.value)) continue;
          const parsed = parseApiTimestamp(row.timestamp);
          const entry = { tsMs: parsed ? parsed.getTime() : 0, value: row.value };
          const list = grouped.get(sid);
          if (list) {
            list.push(entry);
          } else {
            grouped.set(sid, [entry]);
          }
        }

        const latestHistory = useSensorStore.getState().liveHistory;
        for (const sid of toSeed) {
          seededHistoryIdsRef.current.add(sid);
          const entries = grouped.get(sid);
          if (!entries || entries.length === 0) continue;

          const existing = latestHistory.get(sid);
          if (existing && existing.length >= 2) continue;

          entries.sort((a, b) => a.tsMs - b.tsMs);
          const values = entries.map((e) => e.value);
          seedHistory(sid, existing && existing.length === 1 ? [...values, existing[0]] : values);
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // Progressive enhancement: gauges still accumulate live MQTT history if history fetch fails
      });

    return () => {
      controller.abort();
    };
  }, [numericSensorIdsKey, seedHistory]);

  const categoryCounts = useMemo(() => {
    const counts: Record<Exclude<SensorCategory, 'alerts'>, number> = {
      all: sensorList.length,
      water: 0,
      environment: 0,
      flow: 0,
    };
    for (const s of sensorList) {
      if (matchesSensorCategory(s, 'water')) counts.water += 1;
      if (matchesSensorCategory(s, 'environment')) counts.environment += 1;
      if (matchesSensorCategory(s, 'flow')) counts.flow += 1;
    }
    return counts;
  }, [sensorList]);

  const trimmedQuery = searchQuery.trim();

  const filteredSensors = useMemo(() => {
    if (category === 'alerts') return sensorList;
    return sensorList.filter(
      (sensor) =>
        matchesSensorCategory(sensor, category) && matchesSearchQuery(sensor, trimmedQuery),
    );
  }, [sensorList, category, trimmedQuery]);

  const chartSensorIdSet = useMemo(() => new Set(chartSensorIds), [chartSensorIds]);

  const chartSensors = useMemo(
    () =>
      chartSensorIds
        .map((id) => sensors.get(id))
        .filter((s): s is Sensor => s !== undefined),
    [chartSensorIds, sensors],
  );

  const handleGaugeClick = useCallback((sensorId: string) => {
    setChartSensorIds((prev) =>
      prev.includes(sensorId)
        ? prev.filter((id) => id !== sensorId)
        : [...prev.slice(-3), sensorId],
    );
  }, []);

  const handleCloseChart = useCallback((sensorId: string) => {
    setChartSensorIds((prev) => prev.filter((id) => id !== sensorId));
  }, []);

  const handleActuatorQuickToggle = useCallback(
    async (actuator: Sensor, nextOn: boolean) => {
      await api.sensors.command(actuator.id, nextOn);
      if (!useSensorStore.getState().connected) {
        void fetchSensors(true);
      }
    },
    [fetchSensors],
  );

  const handleResetFilters = useCallback(() => {
    setCategory('all');
    setSearchQuery('');
  }, []);

  const renderCategoryIcon = (cat: SensorCategory) => {
    switch (cat) {
      case 'water':
        return <Droplets size={12} aria-hidden="true" />;
      case 'environment':
        return <Thermometer size={12} aria-hidden="true" />;
      case 'flow':
        return <Gauge size={12} aria-hidden="true" />;
      case 'alerts':
        return <AlertTriangle size={12} aria-hidden="true" />;
      default:
        return <Activity size={12} aria-hidden="true" />;
    }
  };

  return (
    <div className="space-y-6 pio-page-enter">
      {error && (
        <div
          role="alert"
          className="pio-card border-red-500/35 bg-red-950/35 flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm text-red-200"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle size={16} className="text-red-400 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void fetchSensors(false)}
            className="pio-btn-danger inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
          >
            <RefreshCw size={12} aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {loading && sensors.size === 0 ? (
        <DashboardSkeleton />
      ) : (
        <>
          {/* 4-Card Mission-Control KPI Hero Strip */}
          <section aria-label="Mission Control Summary">
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
              <ActiveGrowHeroCard />
              <VitalityHeroCard sensorList={sensorList} />
              <ActuatorsHeroCard actuatorList={actuatorList} />
              <QuickLaunchHeroCard />
            </div>
          </section>

          {/* Categorized Sensor Telemetry Section */}
          {sensorList.length > 0 && (
            <section className="space-y-3.5">
              {/* Category Filter Pills & Search Toolbar */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div
                  className="flex items-center gap-1.5 flex-wrap"
                  role="tablist"
                  aria-label="Sensor categories"
                >
                  {CATEGORY_OPTIONS.map((opt) => {
                    const active = category === opt.id;
                    const count = opt.id === 'alerts' ? null : categoryCounts[opt.id];
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setCategory(opt.id)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                          active
                            ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40 shadow-[0_0_16px_-6px_rgba(16,185,129,0.6)]'
                            : 'bg-white/[0.03] text-slate-400 border-white/[0.07] hover:text-slate-200 hover:bg-white/[0.06] hover:border-white/[0.13]'
                        }`}
                      >
                        <span className={active ? 'text-emerald-400' : 'text-slate-500'}>
                          {renderCategoryIcon(opt.id)}
                        </span>
                        <span>{opt.label}</span>
                        {opt.id === 'alerts' ? (
                          <AlertsCountPill sensorList={sensorList} />
                        ) : (
                          <span
                            className={`text-[10px] font-mono ${
                              active ? 'text-emerald-300/90' : 'text-slate-500'
                            }`}
                          >
                            {count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Compact sensor filter search box */}
                <div className="relative w-full lg:w-64 shrink-0">
                  <Search
                    size={14}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter sensors..."
                    aria-label="Filter sensors by name, ID, or unit"
                    className="pio-input w-full pl-8 pr-8 py-1.5 text-xs"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear sensor search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200 transition-colors"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>

              {/* Sensor Gauge Grid */}
              {category === 'alerts' ? (
                <AlertsSensorGrid
                  sensorList={sensorList}
                  searchQuery={trimmedQuery}
                  chartSensorIdSet={chartSensorIdSet}
                  onSelectSensor={handleGaugeClick}
                  onResetFilters={handleResetFilters}
                />
              ) : filteredSensors.length === 0 ? (
                <div className="pio-card p-8 flex flex-col items-center justify-center text-center gap-2">
                  <div className="text-sm font-medium text-slate-300">
                    No sensors match your current filter
                  </div>
                  <p className="text-xs text-slate-500">
                    Try another category or clear your search query.
                  </p>
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="mt-1 pio-btn-secondary px-3 py-1.5 rounded-xl text-xs font-medium"
                  >
                    Reset filters
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5">
                  {filteredSensors.map((sensor) => (
                    <SensorGauge
                      key={sensor.id}
                      sensor={sensor}
                      selected={chartSensorIdSet.has(sensor.id)}
                      onClick={() => handleGaugeClick(sensor.id)}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Tactile Actuators Section */}
          {actuatorList.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Power size={14} className="text-emerald-400" aria-hidden="true" />
                  <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                    Actuators & Relays
                  </h3>
                  <span className="text-[11px] font-mono text-slate-500">
                    ({actuatorList.length})
                  </span>
                </div>
                <Link
                  to="/controls"
                  className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-emerald-300 transition-colors"
                >
                  Full Controls
                  <ArrowUpRight size={13} aria-hidden="true" />
                </Link>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
                {actuatorList.map((sensor) => (
                  <ActuatorTile
                    key={sensor.id}
                    sensor={sensor}
                    selected={chartSensorIdSet.has(sensor.id)}
                    onClick={() => handleGaugeClick(sensor.id)}
                    onQuickToggle={handleActuatorQuickToggle}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Telemetry Area Charts Section */}
          {chartSensors.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Activity size={14} className="text-emerald-400" aria-hidden="true" />
                  <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                    Telemetry Charts
                  </h3>
                  <span className="pio-badge bg-emerald-500/15 text-emerald-300 border-emerald-500/30 font-mono text-[10px]">
                    {chartSensors.length} active
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setChartSensorIds([])}
                  className="pio-btn-secondary px-2.5 py-1 rounded-xl text-xs font-medium"
                >
                  Clear all
                </button>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {chartSensors.map((sensor) => (
                  <Suspense
                    key={sensor.id}
                    fallback={
                      <div className="pio-card p-5 space-y-3 h-[310px]">
                        <div className="flex items-center justify-between">
                          <div className="h-4 w-32 rounded pio-shimmer" />
                          <div className="h-6 w-48 rounded-xl pio-shimmer" />
                        </div>
                        <div className="h-7 w-full rounded-xl pio-shimmer" />
                        <div className="h-[200px] w-full rounded-xl pio-shimmer" />
                      </div>
                    }
                  >
                    <TimeSeriesChart
                      sensor={sensor}
                      onClose={() => handleCloseChart(sensor.id)}
                    />
                  </Suspense>
                ))}
              </div>
            </section>
          )}

          {/* Empty Discovery State */}
          {sensorList.length === 0 && actuatorList.length === 0 && !error && (
            <div className="pio-card flex flex-col items-center justify-center py-20 px-6 text-center">
              <div className="w-16 h-16 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center mb-4 shadow-[0_0_24px_-6px_rgba(16,185,129,0.4)]">
                <Activity className="w-8 h-8 text-emerald-400" aria-hidden="true" />
              </div>
              <h3 className="text-lg font-semibold text-slate-100 mb-2">Waiting for telemetry</h3>
              <p className="text-sm text-slate-400 max-w-md">
                No sensors discovered yet. Make sure Node-RED is running and publishing discovery
                messages to <code className="text-emerald-400">pio/discovery/#</code>
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
