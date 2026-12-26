import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Box,
  Cpu,
  Droplets,
  Gauge,
  History,
  Loader2,
  Orbit,
  Power,
  RefreshCw,
  RotateCcw,
  Waves,
  Wifi,
  WifiOff,
  Wind,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api } from '../hooks/useApi';
import { useNow } from '../hooks/useNow';
import { useSensorStore, type LiveValue } from '../stores/sensorStore';
import { parseBinaryState } from '../utils/format';
import { formatLocalDateTime, formatRelativeTime, parseApiTimestamp } from '../utils/time';
import type { GaugeConfig, Sensor } from '../types';

type Point3 = [number, number, number];
type Point2 = { x: number; y: number; scale: number; depth: number };

type DeviceStatus = 'optimal' | 'warn' | 'alert' | 'active_pump' | 'stale';

interface ProjectedNode {
  id: string;
  x: number;
  y: number;
  depth: number;
  scale: number;
}

interface SensorReading {
  value: number | string | undefined;
  timestampMs: number | null;
  stale: boolean;
}

interface TwinTelemetry {
  mister1On: boolean;
  mister2On: boolean;
  misting: boolean;
  smallAirOn: boolean;
  largeAirOn: boolean;
  aerating: boolean;
  recoveryPumpOn: boolean;
  lightLux: number | null;
  lightIntensity: number;
  tankFillRatio: number;
  circuitPressure: number | null;
  returnFlow: number | null;
  hasActiveFlow: boolean;
}

interface StatusStyle {
  label: string;
  hex: string;
  glow: string;
  dotClass: string;
  badgeClass: string;
  textClass: string;
}

const STALE_MS = 60_000;
const DEFAULT_YAW = -0.62;
const DEFAULT_PITCH = 0.36;
const DEFAULT_ZOOM = 1;
const MIN_ZOOM = 0.65;
const MAX_ZOOM = 1.75;

const STATUS_STYLES: Record<DeviceStatus, StatusStyle> = {
  optimal: {
    label: 'Optimal',
    hex: '#34d399',
    glow: 'rgba(52, 211, 153, 0.5)',
    dotClass: 'bg-emerald-400',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    textClass: 'text-emerald-400',
  },
  warn: {
    label: 'Warn',
    hex: '#fbbf24',
    glow: 'rgba(251, 191, 36, 0.55)',
    dotClass: 'bg-amber-400',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    textClass: 'text-amber-400',
  },
  alert: {
    label: 'Alert',
    hex: '#f87171',
    glow: 'rgba(248, 113, 113, 0.6)',
    dotClass: 'bg-red-400',
    badgeClass: 'bg-red-500/15 text-red-300 border-red-500/30',
    textClass: 'text-red-400',
  },
  active_pump: {
    label: 'Active Pump',
    hex: '#22d3ee',
    glow: 'rgba(34, 211, 238, 0.6)',
    dotClass: 'bg-cyan-400',
    badgeClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    textClass: 'text-cyan-400',
  },
  stale: {
    label: 'Stale',
    hex: '#64748b',
    glow: 'rgba(100, 116, 139, 0.35)',
    dotClass: 'bg-slate-500',
    badgeClass: 'bg-slate-500/15 text-slate-400 border-slate-500/30',
    textClass: 'text-slate-400',
  },
};

const LEGEND_ITEMS: Array<{ status: DeviceStatus; label: string }> = [
  { status: 'optimal', label: 'Optimal' },
  { status: 'warn', label: 'Warn' },
  { status: 'alert', label: 'Alert' },
  { status: 'active_pump', label: 'Active Pump' },
  { status: 'stale', label: 'Stale' },
];

const SUPPLY_PIPE: Point3[] = [
  [-2.4, -1.25, 1.4],
  [-1.4, -1.25, 1.4],
  [-1.4, -0.82, 0.0],
  [1.4, -0.82, 0.0],
];

const RETURN_PIPE: Point3[] = [
  [2.45, -1.08, 0.72],
  [3.15, -1.08, 1.45],
  [3.75, -1.32, 1.55],
  [3.75, -1.32, 2.55],
  [-2.75, -1.32, 2.55],
  [-2.75, -0.95, 1.55],
];

const PLANT_SITES: Point3[] = (() => {
  const sites: Point3[] = [];
  for (let row = 0; row < 2; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      sites.push([-2.1 + col * 1.4, 0.2, -0.72 + row * 1.44]);
    }
  }
  return sites;
})();

function baseSensorPosition(sensor: Sensor): Point3 {
  const key = `${sensor.id} ${sensor.name}`.toLowerCase();
  if (key.includes('ph')) return [-3.6, -0.45, 1.5];
  if (key.includes('ec') || key.includes('tds') || key.includes('conductivity')) {
    return [-2.6, -0.55, 1.95];
  }
  if (key.includes('rtd') || key.includes('water temp') || key.includes('reservoir temp')) {
    return [-3.05, -1.35, 2.15];
  }
  if (key.includes('pressure')) return [-1.0, -0.55, 1.35];
  if (key.includes('flow')) return [2.35, -1.22, 2.35];
  if (key.includes('tank') || key.includes('level') || key.includes('reservoir')) {
    return [-4.05, -1.05, 1.05];
  }
  if (key.includes('light') || key.includes('lux') || key.includes('par')) return [0, 2.68, 0];
  if (key.includes('humidity') || key.includes('hygro')) return [2.75, 1.75, -0.55];
  if (key.includes('temperature') || key.includes('temp')) return [-2.75, 1.75, -0.55];
  if (sensor.type === 'actuator' && key.includes('mister')) {
    return [key.includes('2') ? 1.4 : -1.4, -0.25, 0];
  }
  if (sensor.type === 'actuator' && (key.includes('recovery') || key.includes('drain'))) {
    return [3.2, -0.9, 1.6];
  }
  if (sensor.type === 'actuator' && (key.includes('air') || key.includes('fan'))) {
    const isLarge = key.includes('big') || key.includes('large');
    return [isLarge ? -2.25 : -4.2, -1.55, isLarge ? 2.4 : 2.15];
  }
  return [0, 0.25, 0];
}

function computeSensorPositions(list: Sensor[]): Map<string, Point3> {
  const result = new Map<string, Point3>();
  const placed: Point3[] = [];

  for (const sensor of list) {
    const base = baseSensorPosition(sensor);
    let candidate: Point3 = [base[0], base[1], base[2]];
    let attempt = 0;

    while (
      attempt < 24 &&
      placed.some(
        (p) => Math.hypot(p[0] - candidate[0], p[1] - candidate[1], p[2] - candidate[2]) < 0.8,
      )
    ) {
      attempt += 1;
      const ring = Math.floor((attempt - 1) / 6) + 1;
      const angle = ((attempt - 1) % 6) * (Math.PI / 3) + ring * 0.35;
      const radius = 0.85 * ring;
      const yOffset = ((attempt % 3) - 1) * 0.35;
      candidate = [
        base[0] + Math.cos(angle) * radius,
        base[1] + yOffset,
        base[2] + Math.sin(angle) * radius,
      ];
    }

    placed.push(candidate);
    result.set(sensor.id, candidate);
  }

  return result;
}

function getSensorReading(
  sensor: Sensor,
  liveMap: Map<string, LiveValue>,
  nowMs: number,
): SensorReading {
  const live = liveMap.get(sensor.id);
  const fallbackValue: number | string | undefined =
    sensor.data_type === 'binary'
      ? (sensor.last_value_text ?? sensor.last_value ?? undefined)
      : (sensor.last_value ?? (sensor.last_value_text || undefined));
  const value = live !== undefined ? live.value : fallbackValue;
  const timestampMs =
    (live ? (live.receivedAt ?? live.timestamp) : null) ??
    parseApiTimestamp(sensor.last_reading)?.getTime() ??
    null;
  const stale = timestampMs === null || nowMs - timestampMs > STALE_MS;
  return { value, timestampMs, stale };
}

function getNumericValue(value: number | string | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function isActuatorOn(value: number | string | undefined): boolean {
  const binary = parseBinaryState(value);
  if (binary !== null) return binary === 'ON';
  if (typeof value === 'number') return value > 0.5;
  return String(value || '').trim().toUpperCase() === 'OPEN';
}

function getGaugeSegmentColor(value: number, config: GaugeConfig): string {
  if (!Array.isArray(config.segments) || config.segments.length === 0) {
    return STATUS_STYLES.optimal.hex;
  }
  const sorted = [...config.segments].sort((a, b) => b.from - a.from);
  for (const seg of sorted) {
    if (value >= seg.from) return seg.color;
  }
  return sorted[sorted.length - 1]?.color ?? STATUS_STYLES.optimal.hex;
}

function classifySegmentColor(color: string): 'optimal' | 'warn' | 'alert' {
  const normalized = color.trim().toLowerCase();
  if (
    normalized === '#ef4444' ||
    normalized === '#dc2626' ||
    normalized === '#f87171' ||
    normalized === '#b91c1c' ||
    normalized.includes('red')
  ) {
    return 'alert';
  }
  if (
    normalized === '#eab308' ||
    normalized === '#f59e0b' ||
    normalized === '#fbbf24' ||
    normalized === '#f97316' ||
    normalized === '#d97706' ||
    normalized.includes('amber') ||
    normalized.includes('yellow') ||
    normalized.includes('orange')
  ) {
    return 'warn';
  }
  return 'optimal';
}

function getDeviceStatus(sensor: Sensor, reading: SensorReading): DeviceStatus {
  if (reading.stale) return 'stale';
  if (sensor.type === 'actuator') {
    return isActuatorOn(reading.value) ? 'active_pump' : 'optimal';
  }
  const numVal = getNumericValue(reading.value);
  if (sensor.gauge_config && numVal !== null) {
    return classifySegmentColor(getGaugeSegmentColor(numVal, sensor.gauge_config));
  }
  return 'optimal';
}

function formatReadout(
  sensor: Sensor,
  value: number | string | undefined,
): { text: string; unit: string; full: string } {
  if (sensor.type === 'actuator' || sensor.data_type === 'binary') {
    const binary = parseBinaryState(value);
    if (binary === 'ON') return { text: 'RUNNING', unit: '', full: 'RUNNING' };
    if (binary === 'OFF') return { text: 'OFF', unit: '', full: 'OFF' };
    if (value === undefined || value === '') return { text: '—', unit: '', full: '—' };
    const text = String(value).toUpperCase();
    return { text, unit: '', full: text };
  }

  if (value === undefined) return { text: '—', unit: sensor.unit || '', full: '—' };
  const num = getNumericValue(value);
  if (num !== null) {
    const precision = Math.abs(num) >= 100 ? 0 : Math.abs(num) >= 10 ? 1 : 2;
    const text = num.toFixed(precision);
    const unit = sensor.unit || '';
    return { text, unit, full: unit ? `${text} ${unit}` : text };
  }

  const text = String(value);
  const unit = sensor.unit || '';
  return { text, unit, full: unit ? `${text} ${unit}` : text };
}

function extractTwinTelemetry(
  sensors: Sensor[],
  liveMap: Map<string, LiveValue>,
  nowMs: number,
): TwinTelemetry {
  let mister1On = false;
  let mister2On = false;
  let smallAirOn = false;
  let largeAirOn = false;
  let recoveryPumpOn = false;
  let lightLux: number | null = null;
  let lightMax = 16_000;
  let tankFillRatio = 0.56;
  let circuitPressure: number | null = null;
  let returnFlow: number | null = null;

  for (const sensor of sensors) {
    const id = sensor.id.toLowerCase();
    const name = sensor.name.toLowerCase();
    const key = `${id} ${name}`;
    const reading = getSensorReading(sensor, liveMap, nowMs);

    if (sensor.type === 'actuator') {
      const on = isActuatorOn(reading.value);
      if (id === 'mister1' || (key.includes('mister') && !key.includes('2'))) {
        if (on) mister1On = true;
      } else if (id === 'mister2' || (key.includes('mister') && key.includes('2'))) {
        if (on) mister2On = true;
      } else if (id === 'small_air_pump' || (key.includes('air') && key.includes('small'))) {
        if (on) smallAirOn = true;
      } else if (
        id === 'large_air_pump' ||
        (key.includes('air') && (key.includes('large') || key.includes('big')))
      ) {
        if (on) largeAirOn = true;
      } else if (key.includes('air')) {
        if (on) smallAirOn = true;
      } else if (
        id === 'recovery_pump' ||
        key.includes('recovery') ||
        key.includes('drain')
      ) {
        if (on) recoveryPumpOn = true;
      }
      continue;
    }

    const num = getNumericValue(reading.value);
    if (num === null) continue;

    if (id === 'light_sensor' || key.includes('light') || key.includes('lux') || key.includes('par')) {
      lightLux = Math.max(0, num);
      if (sensor.gauge_config && sensor.gauge_config.max > 0) {
        lightMax = sensor.gauge_config.max;
      }
    } else if (
      id === 'supply_tank_level' ||
      (key.includes('level') && (key.includes('tank') || key.includes('reservoir')))
    ) {
      const min = sensor.gauge_config?.min ?? 0;
      const max = sensor.gauge_config?.max ?? 1000;
      const span = max > min ? max - min : 1000;
      tankFillRatio = Math.max(0.06, Math.min(0.94, (num - min) / span));
    } else if (id === 'circuit_pressure' || key.includes('pressure')) {
      circuitPressure = Math.max(0, num);
    } else if (id === 'tank_return_flow' || key.includes('flow')) {
      returnFlow = Math.max(0, num);
    }
  }

  const misting = mister1On || mister2On;
  const aerating = smallAirOn || largeAirOn;
  const lightIntensity =
    lightLux === null
      ? 0.36
      : lightLux <= 5
        ? 0.06
        : Math.max(0.12, Math.min(1, Math.pow(lightLux / Math.max(1000, lightMax), 0.62)));

  const supplyActive = circuitPressure !== null ? circuitPressure > 0 : misting;
  const returnActive = returnFlow !== null ? returnFlow > 0 : recoveryPumpOn;
  const hasActiveFlow = supplyActive || returnActive;

  return {
    mister1On,
    mister2On,
    misting,
    smallAirOn,
    largeAirOn,
    aerating,
    recoveryPumpOn,
    lightLux,
    lightIntensity,
    tankFillRatio,
    circuitPressure,
    returnFlow,
    hasActiveFlow,
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function shortCanvasLabel(name: string): string {
  return name.length > 18 ? `${name.slice(0, 17)}…` : name;
}

interface ThresholdBarProps {
  config: GaugeConfig;
  value: number | null;
  unit: string;
  status: DeviceStatus;
}

function ThresholdBar({ config, value, unit, status }: ThresholdBarProps) {
  const span = config.max - config.min;
  if (!Number.isFinite(span) || span <= 0 || config.segments.length === 0) return null;

  const sortedAsc = [...config.segments].sort((a, b) => a.from - b.from);
  const ranges: Array<{ start: number; end: number; color: string }> = [];
  for (let i = 0; i < sortedAsc.length; i += 1) {
    const seg = sortedAsc[i];
    const start = Math.max(config.min, Math.min(config.max, seg.from));
    const nextFrom = i + 1 < sortedAsc.length ? sortedAsc[i + 1].from : config.max;
    const end = Math.max(start, Math.min(config.max, nextFrom));
    if (end > start) {
      ranges.push({ start, end, color: seg.color });
    }
  }

  const pct =
    value !== null ? Math.max(0, Math.min(1, (value - config.min) / span)) : null;
  const markerColor =
    value !== null ? getGaugeSegmentColor(value, config) : STATUS_STYLES[status].hex;

  return (
    <div className="space-y-1.5">
      <div className="relative h-2.5 flex items-center">
        <div className="w-full h-1.5 rounded-full overflow-hidden flex bg-slate-800/90 ring-1 ring-white/[0.06]">
          {ranges.map((range, idx) => (
            <div
              key={`${range.start}-${idx}`}
              style={{
                width: `${((range.end - range.start) / span) * 100}%`,
                backgroundColor: range.color,
                opacity: 0.72,
              }}
            />
          ))}
        </div>
        {pct !== null && (
          <div
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full border-2 border-[#0b121c] transition-all duration-300"
            style={{
              left: `${pct * 100}%`,
              backgroundColor: markerColor,
              boxShadow: `0 0 10px ${markerColor}`,
            }}
          />
        )}
      </div>
      <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-500">
        <span>
          {config.min}
          {unit ? ` ${unit}` : ''}
        </span>
        <span className={STATUS_STYLES[status].textClass}>{STATUS_STYLES[status].label}</span>
        <span>
          {config.max}
          {unit ? ` ${unit}` : ''}
        </span>
      </div>
    </div>
  );
}

export function DigitalTwinPage() {
  const navigate = useNavigate();

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{
    x: number;
    y: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const projectedNodesRef = useRef<ProjectedNode[]>([]);

  const sensors = useSensorStore((s) => s.sensors);
  const liveValues = useSensorStore((s) => s.liveValues);
  const connected = useSensorStore((s) => s.connected);
  const setSensors = useSensorStore((s) => s.setSensors);
  const now = useNow(15_000);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [autoRotate, setAutoRotate] = useState(false);
  const [commandSending, setCommandSending] = useState(false);
  const [commandError, setCommandError] = useState<string | null>(null);

  const loadSensors = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoading(true);
      setError(null);
      try {
        const list = await api.sensors.list();
        setSensors(list);
      } catch (err) {
        if (!opts?.silent) {
          setError(err instanceof Error ? err.message : 'Failed to load devices');
        }
      } finally {
        if (!opts?.silent) setLoading(false);
      }
    },
    [setSensors],
  );

  useEffect(() => {
    void loadSensors();
  }, [loadSensors]);

  useEffect(() => {
    setCommandError(null);
  }, [selectedId]);

  const sensorList = useMemo(() => Array.from(sensors.values()), [sensors]);
  const positions = useMemo(() => computeSensorPositions(sensorList), [sensorList]);
  const selected = selectedId ? sensors.get(selectedId) : undefined;

  const { sensorDevices, actuatorDevices } = useMemo(() => {
    const sList: Sensor[] = [];
    const aList: Sensor[] = [];
    for (const device of sensorList) {
      if (device.type === 'actuator') aList.push(device);
      else sList.push(device);
    }
    return { sensorDevices: sList, actuatorDevices: aList };
  }, [sensorList]);

  const telemetry = useMemo(
    () => extractTwinTelemetry(sensorList, liveValues, now),
    [sensorList, liveValues, now],
  );

  // Refs synced for the single stable rAF loop (zero rAF restarts on MQTT ticks or UI updates)
  const sensorListRef = useRef<Sensor[]>(sensorList);
  const positionsRef = useRef<Map<string, Point3>>(positions);
  const liveValuesRef = useRef<Map<string, LiveValue>>(liveValues);
  const yawRef = useRef(DEFAULT_YAW);
  const pitchRef = useRef(DEFAULT_PITCH);
  const zoomRef = useRef(zoom);
  const selectedIdRef = useRef<string | null>(selectedId);
  const hoveredIdRef = useRef<string | null>(hoveredId);
  const autoRotateRef = useRef(autoRotate);

  sensorListRef.current = sensorList;
  positionsRef.current = positions;
  liveValuesRef.current = liveValues;
  zoomRef.current = zoom;
  selectedIdRef.current = selectedId;
  hoveredIdRef.current = hoveredId;
  autoRotateRef.current = autoRotate;

  const adjustZoom = useCallback((delta: number) => {
    setZoom((prev) => {
      const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number((prev + delta).toFixed(2))));
      zoomRef.current = next;
      return next;
    });
  }, []);

  const resetView = useCallback(() => {
    yawRef.current = DEFAULT_YAW;
    pitchRef.current = DEFAULT_PITCH;
    zoomRef.current = DEFAULT_ZOOM;
    autoRotateRef.current = false;
    setZoom(DEFAULT_ZOOM);
    setAutoRotate(false);
  }, []);

  const handleActuatorCommand = useCallback(
    async (actuator: Sensor, desiredState: boolean) => {
      setCommandSending(true);
      setCommandError(null);
      try {
        await api.sensors.command(actuator.id, desiredState);
        if (!useSensorStore.getState().connected) {
          await loadSensors({ silent: true });
        }
      } catch (err) {
        setCommandError(err instanceof Error ? err.message : 'Command failed');
      } finally {
        setCommandSending(false);
      }
    },
    [loadSensors],
  );

  // Native non-passive wheel listener so zoom prevents page scroll cleanly
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      setZoom((value) => {
        const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value - event.deltaY * 0.001));
        zoomRef.current = next;
        return next;
      });
    };

    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', handleWheel);
    };
  }, []);

  // Track canvas dimensions via ResizeObserver instead of 60fps getBoundingClientRect()
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const updateSize = (width: number, height: number) => {
      sizeRef.current = {
        width: Math.max(1, Math.round(width)),
        height: Math.max(1, Math.round(height)),
      };
    };

    updateSize(canvas.clientWidth || 720, canvas.clientHeight || 560);

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        updateSize(entry.contentRect.width, entry.contentRect.height);
      }
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  // Single stable 60fps rAF loop paused automatically when tab is hidden
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;

    let animationFrame = 0;
    let lastTime = 0;
    let supplyFlowPhase = 0;
    let returnFlowPhase = 0;
    let smoothTankFill = 0.56;
    let smoothLightIntensity = 0.36;

    const project = (point: Point3, width: number, height: number): Point2 => {
      const [x, y, z] = point;
      const curYaw = yawRef.current;
      const curPitch = pitchRef.current;
      const curZoom = zoomRef.current;
      const cosY = Math.cos(curYaw);
      const sinY = Math.sin(curYaw);
      const rotatedX = x * cosY - z * sinY;
      const rotatedZ = x * sinY + z * cosY;
      const cosP = Math.cos(curPitch);
      const sinP = Math.sin(curPitch);
      const rotatedY = y * cosP - rotatedZ * sinP;
      const depth = y * sinP + rotatedZ * cosP;
      const perspective = 8.2 / Math.max(2.2, 8.2 + depth);
      const unit = Math.min(width, height) * 0.088 * curZoom * perspective;
      return {
        x: width / 2 + rotatedX * unit,
        y: height * 0.54 - rotatedY * unit,
        scale: perspective,
        depth,
      };
    };

    const line3d = (
      points: Point3[],
      width: number,
      height: number,
      color: string,
      lineWidth = 1.5,
      dash?: number[],
      dashOffset = 0,
    ) => {
      if (points.length < 2) return;
      context.beginPath();
      for (let i = 0; i < points.length; i += 1) {
        const pt = project(points[i], width, height);
        if (i === 0) context.moveTo(pt.x, pt.y);
        else context.lineTo(pt.x, pt.y);
      }
      if (dash) {
        context.setLineDash(dash);
        context.lineDashOffset = dashOffset;
      }
      context.strokeStyle = color;
      context.lineWidth = lineWidth;
      context.lineCap = 'round';
      context.lineJoin = 'round';
      context.stroke();
      if (dash) {
        context.setLineDash([]);
        context.lineDashOffset = 0;
      }
    };

    const drawFloorRing = (
      cx: number,
      y: number,
      cz: number,
      radius: number,
      width: number,
      height: number,
      color: string,
      lineWidth: number,
      segments = 56,
      angleOffset = 0,
      dash?: number[],
    ) => {
      const pts: Point3[] = [];
      for (let i = 0; i <= segments; i += 1) {
        const theta = angleOffset + (i / segments) * Math.PI * 2;
        pts.push([cx + Math.cos(theta) * radius, y, cz + Math.sin(theta) * radius]);
      }
      line3d(pts, width, height, color, lineWidth, dash);
    };

    const drawSortedBox = (
      center: Point3,
      size: Point3,
      width: number,
      height: number,
      opts: {
        fill: string;
        topFill?: string;
        stroke: string;
        lineWidth?: number;
        half?: 'back' | 'front' | 'all';
      },
    ) => {
      const [cx, cy, cz] = center;
      const [sx, sy, sz] = [size[0] / 2, size[1] / 2, size[2] / 2];
      const vertices: Point3[] = [
        [cx - sx, cy - sy, cz - sz],
        [cx + sx, cy - sy, cz - sz],
        [cx + sx, cy + sy, cz - sz],
        [cx - sx, cy + sy, cz - sz],
        [cx - sx, cy - sy, cz + sz],
        [cx + sx, cy - sy, cz + sz],
        [cx + sx, cy + sy, cz + sz],
        [cx - sx, cy + sy, cz + sz],
      ];
      const projected = vertices.map((v) => project(v, width, height));
      const faceDefs: Array<{ indices: [number, number, number, number]; isTop: boolean }> = [
        { indices: [0, 1, 2, 3], isTop: false },
        { indices: [4, 5, 6, 7], isTop: false },
        { indices: [0, 1, 5, 4], isTop: false },
        { indices: [2, 3, 7, 6], isTop: true },
        { indices: [1, 2, 6, 5], isTop: false },
        { indices: [0, 3, 7, 4], isTop: false },
      ];

      const sortedFaces = faceDefs
        .map((face) => {
          const avgDepth =
            (projected[face.indices[0]].depth +
              projected[face.indices[1]].depth +
              projected[face.indices[2]].depth +
              projected[face.indices[3]].depth) /
            4;
          return { ...face, avgDepth };
        })
        .sort((a, b) => b.avgDepth - a.avgDepth);

      const slice =
        opts.half === 'back'
          ? sortedFaces.slice(0, 3)
          : opts.half === 'front'
            ? sortedFaces.slice(3)
            : sortedFaces;

      for (const face of slice) {
        context.beginPath();
        face.indices.forEach((idx, i) => {
          const p = projected[idx];
          if (i === 0) context.moveTo(p.x, p.y);
          else context.lineTo(p.x, p.y);
        });
        context.closePath();
        context.fillStyle = face.isTop && opts.topFill ? opts.topFill : opts.fill;
        context.fill();
        context.strokeStyle = opts.stroke;
        context.lineWidth = opts.lineWidth ?? 1;
        context.stroke();
      }
    };

    const drawFlowPipe = (
      points: Point3[],
      width: number,
      height: number,
      baseWidth: number,
      phase: number,
      active: boolean,
      glowColor: string,
      tubeColor: string,
    ) => {
      line3d(points, width, height, 'rgba(9, 15, 26, 0.88)', baseWidth + 3.2);
      line3d(points, width, height, tubeColor, baseWidth);
      if (active) {
        context.save();
        context.shadowColor = glowColor;
        context.shadowBlur = 10;
        line3d(points, width, height, glowColor, Math.max(1.8, baseWidth * 0.55), [9, 15], -phase);
        context.restore();
      } else {
        line3d(points, width, height, 'rgba(148, 163, 184, 0.22)', Math.max(1, baseWidth * 0.35), [
          4,
          12,
        ]);
      }
    };

    const drawPlantSilhouette = (
      site: Point3,
      index: number,
      timeSec: number,
      lightLevel: number,
      misting: boolean,
      width: number,
      height: number,
    ) => {
      const curZoom = zoomRef.current;
      const sway = Math.sin(timeSec * 1.35 + index * 0.9) * (misting ? 0.065 : 0.038);
      const basePt = project([site[0], site[1] + 0.02, site[2]], width, height);
      const midPt = project([site[0] + sway * 0.5, site[1] + 0.58, site[2]], width, height);
      const topPt = project([site[0] + sway, site[1] + 1.08, site[2]], width, height);

      // Net-pot collar on chamber lid
      context.save();
      context.beginPath();
      context.ellipse(
        basePt.x,
        basePt.y,
        10.5 * basePt.scale * curZoom,
        5.5 * basePt.scale * curZoom,
        0,
        0,
        Math.PI * 2,
      );
      context.fillStyle = 'rgba(15, 23, 42, 0.9)';
      context.fill();
      context.strokeStyle = 'rgba(52, 211, 153, 0.45)';
      context.lineWidth = 1.2;
      context.stroke();

      // Organic curved stem
      context.beginPath();
      context.moveTo(basePt.x, basePt.y);
      context.quadraticCurveTo(midPt.x, midPt.y, topPt.x, topPt.y);
      context.strokeStyle = `rgba(34, 197, 94, ${0.65 + lightLevel * 0.3})`;
      context.lineWidth = Math.max(1.5, 2.4 * basePt.scale * curZoom);
      context.lineCap = 'round';
      context.stroke();

      // Stylized botanical leaf blades
      const leafSpecs = [
        { anchor: midPt, angle: -2.45 + sway * 2, len: 18, wid: 7, shade: 0 },
        { anchor: midPt, angle: -0.68 + sway * 2, len: 18, wid: 7, shade: 1 },
        { anchor: topPt, angle: -2.75 + sway * 3, len: 21, wid: 8.5, shade: 1 },
        { anchor: topPt, angle: -0.38 + sway * 3, len: 21, wid: 8.5, shade: 2 },
        { anchor: topPt, angle: -Math.PI / 2 + sway * 3, len: 19, wid: 8, shade: 2 },
      ];

      for (const spec of leafSpecs) {
        const len = spec.len * spec.anchor.scale * curZoom;
        const wid = spec.wid * spec.anchor.scale * curZoom;
        context.save();
        context.translate(spec.anchor.x, spec.anchor.y);
        context.rotate(spec.angle);
        context.beginPath();
        context.moveTo(0, 0);
        context.bezierCurveTo(len * 0.35, -wid, len * 0.78, -wid * 0.6, len, 0);
        context.bezierCurveTo(len * 0.78, wid * 0.6, len * 0.35, wid, 0, 0);
        context.closePath();

        const alpha = Math.min(0.95, 0.56 + lightLevel * 0.34);
        if (spec.shade === 0) {
          context.fillStyle = `rgba(5, 150, 105, ${alpha})`;
        } else if (spec.shade === 1) {
          context.fillStyle = `rgba(16, 185, 129, ${alpha})`;
        } else {
          context.fillStyle = `rgba(52, 211, 153, ${Math.min(0.95, alpha + 0.08)})`;
        }
        context.fill();

        // Subtle sunlit leaf rim highlight
        if (lightLevel > 0.2) {
          context.strokeStyle = `rgba(167, 243, 208, ${0.18 + lightLevel * 0.35})`;
          context.lineWidth = 0.8;
          context.stroke();
        }
        context.restore();
      }
      context.restore();
    };

    const drawNodeCallout = (
      sensor: Sensor,
      reading: SensorReading,
      status: DeviceStatus,
      point: Point2,
      width: number,
      height: number,
      isSelected: boolean,
    ) => {
      const style = STATUS_STYLES[status];
      const readout = formatReadout(sensor, reading.value);
      const statusTag =
        status === 'active_pump'
          ? 'ACTIVE'
          : status === 'stale'
            ? 'STALE'
            : status === 'alert'
              ? 'ALERT'
              : status === 'warn'
                ? 'WARN'
                : 'LIVE';

      context.save();
      context.font = '600 11px Inter, system-ui, sans-serif';
      const nameW = context.measureText(sensor.name).width;
      context.font = '700 13px "JetBrains Mono", ui-monospace, monospace';
      const valW = context.measureText(readout.full).width;
      context.font = '700 9px Inter, system-ui, sans-serif';
      const tagW = context.measureText(statusTag).width + 12;

      const cardW = Math.max(138, Math.ceil(Math.max(nameW + tagW + 26, valW + 30)));
      const cardH = 48;
      const rawX = point.x - cardW / 2;
      const preferAbove = point.y - cardH - 22 >= 62;
      const rawY = preferAbove ? point.y - cardH - 22 : point.y + 24;
      const cardX = Math.max(14, Math.min(width - cardW - 14, rawX));
      const cardY = Math.max(62, Math.min(height - cardH - 68, rawY));

      // Tether line from card to node reticle
      context.beginPath();
      context.moveTo(point.x, preferAbove ? point.y - 12 : point.y + 12);
      context.lineTo(
        Math.max(cardX + 12, Math.min(cardX + cardW - 12, point.x)),
        preferAbove ? cardY + cardH : cardY,
      );
      context.strokeStyle = style.hex;
      context.globalAlpha = 0.55;
      context.lineWidth = 1.25;
      context.stroke();
      context.globalAlpha = 1;

      // Frosted dark glass pill
      context.shadowColor = 'rgba(0, 0, 0, 0.55)';
      context.shadowBlur = 16;
      context.shadowOffsetY = 6;
      drawRoundedRect(context, cardX, cardY, cardW, cardH, 11);
      context.fillStyle = 'rgba(9, 15, 25, 0.92)';
      context.fill();
      context.shadowBlur = 0;
      context.shadowOffsetY = 0;

      context.strokeStyle = isSelected ? style.hex : 'rgba(255, 255, 255, 0.16)';
      context.lineWidth = isSelected ? 1.4 : 1;
      context.stroke();

      // Top highlight edge
      context.beginPath();
      context.moveTo(cardX + 10, cardY + 0.75);
      context.lineTo(cardX + cardW - 10, cardY + 0.75);
      context.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      context.lineWidth = 1;
      context.stroke();

      // Status dot + Name
      context.beginPath();
      context.arc(cardX + 12, cardY + 15, 3.2, 0, Math.PI * 2);
      context.fillStyle = style.hex;
      context.fill();

      context.textAlign = 'left';
      context.textBaseline = 'middle';
      context.font = '600 11px Inter, system-ui, sans-serif';
      context.fillStyle = '#e2e8f0';
      context.fillText(sensor.name, cardX + 20, cardY + 15);

      // Status badge on right
      const pillX = cardX + cardW - tagW - 8;
      drawRoundedRect(context, pillX, cardY + 8, tagW, 14, 7);
      context.fillStyle = `${style.hex}24`;
      context.fill();
      context.font = '700 8.5px Inter, system-ui, sans-serif';
      context.fillStyle = style.hex;
      context.textAlign = 'center';
      context.fillText(statusTag, pillX + tagW / 2, cardY + 15.5);

      // Value readout
      context.textAlign = 'left';
      context.font = '700 13px "JetBrains Mono", ui-monospace, monospace';
      context.fillStyle = style.hex;
      context.fillText(readout.full, cardX + 12, cardY + 34);

      context.restore();
    };

    const draw = (time: number) => {
      if (document.hidden) {
        animationFrame = 0;
        return;
      }

      const { width, height } = sizeRef.current;
      if (width <= 0 || height <= 0) {
        animationFrame = requestAnimationFrame(draw);
        return;
      }

      const dt = lastTime === 0 ? 0.016 : Math.min(0.05, Math.max(0.001, (time - lastTime) / 1000));
      lastTime = time;
      const timeSec = time / 1000;

      // Gentle optional auto-orbit (paused automatically while dragging)
      if (autoRotateRef.current && !dragRef.current) {
        yawRef.current += dt * 0.16;
      }

      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const pixelWidth = Math.max(1, Math.round(width * ratio));
      const pixelHeight = Math.max(1, Math.round(height * ratio));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);

      // Live telemetry snapshot for current frame
      const currentSensors = sensorListRef.current;
      const currentPositions = positionsRef.current;
      const currentLive = liveValuesRef.current;
      const currentSelectedId = selectedIdRef.current;
      const currentHoveredId = hoveredIdRef.current;
      const nowMs = Date.now();
      const twin = extractTwinTelemetry(currentSensors, currentLive, nowMs);

      // Smooth interpolation for fluid level & canopy light glow
      const lerpFactor = Math.min(1, dt * 4.5);
      smoothTankFill += (twin.tankFillRatio - smoothTankFill) * lerpFactor;
      smoothLightIntensity += (twin.lightIntensity - smoothLightIntensity) * lerpFactor;

      // Advance fluid flow phases proportional to circuit_pressure / tank_return_flow (stops at 0)
      const supplySpeed =
        twin.circuitPressure !== null
          ? twin.circuitPressure > 0
            ? 24 + Math.min(1, twin.circuitPressure / 150) * 115
            : 0
          : twin.misting
            ? 46
            : 0;
      const returnSpeed =
        twin.returnFlow !== null
          ? twin.returnFlow > 0
            ? 24 + Math.min(1, twin.returnFlow / 60) * 110
            : 0
          : twin.recoveryPumpOn
            ? 44
            : 0;
      if (supplySpeed > 0) supplyFlowPhase = (supplyFlowPhase + supplySpeed * dt) % 24;
      if (returnSpeed > 0) returnFlowPhase = (returnFlowPhase + returnSpeed * dt) % 24;

      // 1. Deep architectural night background + atmospheric radial glow
      const bg = context.createRadialGradient(
        width * 0.5,
        height * 0.48,
        24,
        width * 0.5,
        height * 0.52,
        Math.max(width, height) * 0.72,
      );
      bg.addColorStop(0, '#0d192b');
      bg.addColorStop(0.55, '#070e1a');
      bg.addColorStop(1, '#02050b');
      context.fillStyle = bg;
      context.fillRect(0, 0, width, height);

      // Ambient emerald/cyan under-glow beneath the aeroponic platform
      const floorCenter = project([0, -1.85, 0.25], width, height);
      const underGlow = context.createRadialGradient(
        floorCenter.x,
        floorCenter.y,
        12,
        floorCenter.x,
        floorCenter.y,
        Math.min(width, height) * 0.42 * zoomRef.current,
      );
      underGlow.addColorStop(
        0,
        twin.misting ? 'rgba(34, 211, 238, 0.14)' : 'rgba(16, 185, 129, 0.10)',
      );
      underGlow.addColorStop(0.6, 'rgba(6, 182, 212, 0.03)');
      underGlow.addColorStop(1, 'rgba(6, 182, 212, 0)');
      context.fillStyle = underGlow;
      context.fillRect(0, 0, width, height);

      // 2. Technical Blueprint Floor Grid & Glowing Concentric Target Rings
      const floorY = -1.85;
      for (let x = -5; x <= 5; x += 1) {
        const isMajor = x === 0 || Math.abs(x) === 5;
        line3d(
          [
            [x, floorY, -3.5],
            [x, floorY, 3.5],
          ],
          width,
          height,
          isMajor ? 'rgba(56, 189, 248, 0.18)' : 'rgba(71, 85, 105, 0.14)',
          isMajor ? 1.15 : 0.85,
        );
      }
      for (let z = -3; z <= 3; z += 1) {
        const isMajor = z === 0 || Math.abs(z) === 3;
        line3d(
          [
            [-5, floorY, z],
            [5, floorY, z],
          ],
          width,
          height,
          isMajor ? 'rgba(56, 189, 248, 0.18)' : 'rgba(71, 85, 105, 0.14)',
          isMajor ? 1.15 : 0.85,
        );
      }

      // Outer blueprint perimeter frame
      line3d(
        [
          [-5, floorY, -3.5],
          [5, floorY, -3.5],
          [5, floorY, 3.5],
          [-5, floorY, 3.5],
          [-5, floorY, -3.5],
        ],
        width,
        height,
        'rgba(56, 189, 248, 0.22)',
        1.1,
      );

      // Glowing concentric target rings under the aeroponic rig
      const pulsePhase = (timeSec * 0.35) % 1;
      drawFloorRing(
        0,
        floorY + 0.01,
        0.2,
        2.15,
        width,
        height,
        'rgba(52, 211, 153, 0.24)',
        1.2,
        56,
      );
      drawFloorRing(
        0,
        floorY + 0.01,
        0.2,
        3.25,
        width,
        height,
        'rgba(34, 211, 238, 0.28)',
        1.15,
        64,
        timeSec * 0.12,
        [10, 12],
      );
      drawFloorRing(
        0,
        floorY + 0.01,
        0.2,
        1.7 + pulsePhase * 2.9,
        width,
        height,
        `rgba(52, 211, 153, ${(1 - pulsePhase) * 0.22})`,
        1.3,
        52,
      );

      // 3. Structural Grow Gantry Frame (4 subtle vertical corner posts + top light rail)
      const gantryCorners: Array<[number, number]> = [
        [-3.05, -1.55],
        [3.05, -1.55],
        [3.05, 1.55],
        [-3.05, 1.55],
      ];
      for (const [gx, gz] of gantryCorners) {
        line3d(
          [
            [gx, floorY, gz],
            [gx, 2.75, gz],
          ],
          width,
          height,
          'rgba(100, 116, 139, 0.26)',
          1.35,
        );
      }
      line3d(
        [
          [-3.05, 2.75, -1.55],
          [3.05, 2.75, -1.55],
          [3.05, 2.75, 1.55],
          [-3.05, 2.75, 1.55],
          [-3.05, 2.75, -1.55],
        ],
        width,
        height,
        'rgba(148, 163, 184, 0.3)',
        1.35,
      );

      // Chamber support legs down to blueprint floor
      const chamberLegs: Array<[number, number]> = [
        [-2.75, -1.25],
        [2.75, -1.25],
        [2.75, 1.25],
        [-2.75, 1.25],
      ];
      for (const [lx, lz] of chamberLegs) {
        line3d(
          [
            [lx, floorY, lz],
            [lx, -1.1, lz],
          ],
          width,
          height,
          'rgba(100, 116, 139, 0.45)',
          2.2,
        );
      }

      // 4. Depth-ordered 3D Equipment Assemblies (Supply Tank, Root Chamber, Recovery Pump)
      const renderSupplyTank = () => {
        // Tank back faces
        drawSortedBox([-3.3, -1.05, 1.5], [1.8, 1.5, 1.8], width, height, {
          fill: 'rgba(15, 23, 42, 0.42)',
          stroke: 'rgba(56, 189, 248, 0.34)',
          lineWidth: 1.1,
          half: 'back',
        });

        // Dynamic translucent cyan/emerald nutrient liquid volume
        const liquidHeight = Math.max(0.1, smoothTankFill * 1.36);
        const liquidBottomY = -1.77;
        const liquidCenterY = liquidBottomY + liquidHeight / 2;
        const liquidTopY = liquidBottomY + liquidHeight;

        drawSortedBox([-3.3, liquidCenterY, 1.5], [1.62, liquidHeight, 1.62], width, height, {
          fill: twin.aerating ? 'rgba(6, 182, 212, 0.36)' : 'rgba(2, 132, 199, 0.32)',
          topFill: twin.aerating ? 'rgba(52, 211, 153, 0.48)' : 'rgba(34, 211, 238, 0.40)',
          stroke: 'rgba(56, 189, 248, 0.5)',
          lineWidth: 0.9,
          half: 'all',
        });

        // Animated water surface ripple ring
        const rippleR = 0.22 + ((timeSec * 0.45) % 0.5);
        drawFloorRing(
          -3.3,
          liquidTopY + 0.01,
          1.5,
          rippleR,
          width,
          height,
          `rgba(165, 243, 252, ${Math.max(0, 0.55 - rippleR * 0.7)})`,
          1.1,
          28,
        );

        // Aeration diffuser glow & rising bubbles when small_air_pump or large_air_pump is RUNNING
        if (twin.aerating) {
          const diffuserPt = project([-3.3, liquidBottomY + 0.05, 1.5], width, height);
          const diffGlow = context.createRadialGradient(
            diffuserPt.x,
            diffuserPt.y,
            2,
            diffuserPt.x,
            diffuserPt.y,
            24 * diffuserPt.scale * zoomRef.current,
          );
          diffGlow.addColorStop(0, 'rgba(34, 211, 238, 0.55)');
          diffGlow.addColorStop(1, 'rgba(34, 211, 238, 0)');
          context.fillStyle = diffGlow;
          context.beginPath();
          context.arc(diffuserPt.x, diffuserPt.y, 24 * diffuserPt.scale * zoomRef.current, 0, Math.PI * 2);
          context.fill();

          const bubbleCount =
            twin.largeAirOn && twin.smallAirOn ? 34 : twin.largeAirOn ? 24 : 15;
          const speedMult = twin.largeAirOn ? 1.15 : 0.78;
          for (let i = 0; i < bubbleCount; i += 1) {
            const phase = (timeSec * speedMult * (0.65 + (i % 5) * 0.11) + i * 0.173) % 1;
            const spread = twin.largeAirOn ? 0.58 : 0.42;
            const angle = i * 2.39996;
            const r = (((i * 37) % 100) / 100) * spread;
            const wobbleX = Math.sin(timeSec * 4.5 + i * 1.3) * 0.06;
            const wobbleZ = Math.cos(timeSec * 3.8 + i * 1.7) * 0.06;
            const bx = -3.3 + Math.cos(angle) * r + wobbleX;
            const bz = 1.5 + Math.sin(angle) * r + wobbleZ;
            const by = liquidBottomY + 0.04 + phase * Math.max(0.08, liquidHeight - 0.06);
            const bp = project([bx, by, bz], width, height);
            const radius =
              (twin.largeAirOn ? 2.4 : 1.75) *
              (0.65 + phase * 0.65) *
              bp.scale *
              zoomRef.current;

            context.save();
            context.globalAlpha = Math.sin(phase * Math.PI) * 0.85;
            context.beginPath();
            context.arc(bp.x, bp.y, radius, 0, Math.PI * 2);
            context.fillStyle = 'rgba(165, 243, 252, 0.35)';
            context.fill();
            context.strokeStyle = 'rgba(103, 232, 249, 0.9)';
            context.lineWidth = 0.9;
            context.stroke();
            context.restore();
          }
        }

        // Tank front acrylic shell + graduated level marks
        drawSortedBox([-3.3, -1.05, 1.5], [1.8, 1.5, 1.8], width, height, {
          fill: 'rgba(14, 165, 233, 0.07)',
          topFill: 'rgba(14, 165, 233, 0.12)',
          stroke: 'rgba(56, 189, 248, 0.52)',
          lineWidth: 1.25,
          half: 'front',
        });

        for (let tick = 1; tick <= 3; tick += 1) {
          const ty = -1.78 + tick * 0.35;
          line3d(
            [
              [-4.2, ty, 2.4],
              [-3.95, ty, 2.4],
            ],
            width,
            height,
            'rgba(186, 230, 253, 0.45)',
            1,
          );
        }
      };

      const renderRecoveryPump = () => {
        drawSortedBox([3.2, -1.42, 1.6], [1.2, 0.86, 1.2], width, height, {
          fill: 'rgba(30, 41, 59, 0.88)',
          topFill: 'rgba(51, 65, 85, 0.92)',
          stroke: twin.recoveryPumpOn
            ? 'rgba(34, 211, 238, 0.75)'
            : 'rgba(148, 163, 184, 0.35)',
          lineWidth: 1.15,
          half: 'all',
        });

        // Pump status beacon on top housing
        const beacon = project([3.2, -0.98, 1.6], width, height);
        context.save();
        if (twin.recoveryPumpOn) {
          context.shadowColor = '#22d3ee';
          context.shadowBlur = 12;
        }
        context.beginPath();
        context.arc(beacon.x, beacon.y, 4.2 * beacon.scale * zoomRef.current, 0, Math.PI * 2);
        context.fillStyle = twin.recoveryPumpOn ? '#22d3ee' : 'rgba(100, 116, 139, 0.55)';
        context.fill();
        context.restore();
      };

      const renderRootChamber = () => {
        // Back half of root chamber
        drawSortedBox([0, -0.45, 0], [5.8, 1.3, 2.8], width, height, {
          fill: 'rgba(15, 23, 42, 0.74)',
          topFill: 'rgba(20, 31, 48, 0.82)',
          stroke: 'rgba(100, 116, 139, 0.36)',
          lineWidth: 1.1,
          half: 'back',
        });

        // Internal aeroponic root tendrils dangling inside the chamber beneath each plant site
        for (let i = 0; i < PLANT_SITES.length; i += 1) {
          const site = PLANT_SITES[i];
          const rootSway = Math.sin(timeSec * 2.2 + i) * (twin.misting ? 0.08 : 0.025);
          for (let branch = -1; branch <= 1; branch += 1) {
            const dx = branch * 0.14;
            const dz = ((i + branch) % 2 === 0 ? 1 : -1) * 0.09;
            line3d(
              [
                [site[0], 0.16, site[2]],
                [site[0] + dx * 0.6 + rootSway * 0.5, -0.25, site[2] + dz * 0.5],
                [site[0] + dx + rootSway, -0.72, site[2] + dz],
              ],
              width,
              height,
              twin.misting ? 'rgba(167, 243, 208, 0.48)' : 'rgba(148, 163, 184, 0.24)',
              1.1,
            );
          }
        }

        // Internal high-pressure mist rail & nozzle emitters
        line3d(
          [
            [-2.2, -0.82, 0],
            [2.2, -0.82, 0],
          ],
          width,
          height,
          'rgba(56, 189, 248, 0.55)',
          2.6,
        );
        const nozzles: Array<{ x: number; active: boolean }> = [
          { x: -1.4, active: twin.mister1On },
          { x: 1.4, active: twin.mister2On },
        ];
        for (const nozzle of nozzles) {
          const np = project([nozzle.x, -0.78, 0], width, height);
          context.save();
          if (nozzle.active) {
            context.shadowColor = '#22d3ee';
            context.shadowBlur = 14;
          }
          context.beginPath();
          context.arc(np.x, np.y, 4 * np.scale * zoomRef.current, 0, Math.PI * 2);
          context.fillStyle = nozzle.active ? '#67e8f9' : 'rgba(100, 116, 139, 0.5)';
          context.fill();
          context.restore();
        }

        // Live Aeroponic Mist Plume Particles inside root chamber
        if (twin.misting) {
          const count = twin.mister1On && twin.mister2On ? 68 : 44;
          for (let i = 0; i < count; i += 1) {
            const phase = (timeSec * (0.68 + (i % 5) * 0.08) + i * 0.137) % 1;
            const useRight =
              twin.mister1On && twin.mister2On ? i % 2 === 1 : twin.mister2On;
            const originX = useRight ? 1.4 : -1.4;
            const swirlAngle = timeSec * 1.9 + i * 1.618 + phase * 3.8;
            const spread = 0.18 + phase * 1.38;
            const mx = Math.max(-2.65, Math.min(2.65, originX + Math.cos(swirlAngle) * spread));
            const mz = Math.max(-1.18, Math.min(1.18, Math.sin(swirlAngle) * (spread * 0.72)));
            const my = -0.82 + phase * 0.94;
            const mp = project([mx, my, mz], width, height);
            const alpha = Math.sin(phase * Math.PI) * 0.58;
            const radius = (2.6 + phase * 8.5) * mp.scale * zoomRef.current;

            const mistGrad = context.createRadialGradient(mp.x, mp.y, 0.5, mp.x, mp.y, radius);
            const isCyan = i % 3 !== 0;
            mistGrad.addColorStop(
              0,
              isCyan
                ? `rgba(165, 243, 252, ${alpha})`
                : `rgba(110, 231, 183, ${alpha * 0.92})`,
            );
            mistGrad.addColorStop(1, 'rgba(34, 211, 238, 0)');
            context.fillStyle = mistGrad;
            context.beginPath();
            context.arc(mp.x, mp.y, radius, 0, Math.PI * 2);
            context.fill();
          }
        } else {
          // Gentle idle residual vapor when misters are OFF
          for (let i = 0; i < 16; i += 1) {
            const phase = (timeSec * 0.14 + i * 0.19) % 1;
            const mx = -2.3 + (((i * 61) % 100) / 100) * 4.6 + Math.sin(timeSec * 0.6 + i) * 0.18;
            const mz = -0.95 + (((i * 43) % 100) / 100) * 1.9;
            const my = -0.78 + phase * 0.8;
            const mp = project([mx, my, mz], width, height);
            const alpha = Math.sin(phase * Math.PI) * 0.13;
            const radius = (5 + phase * 7) * mp.scale * zoomRef.current;

            const vaporGrad = context.createRadialGradient(mp.x, mp.y, 0.5, mp.x, mp.y, radius);
            vaporGrad.addColorStop(0, `rgba(148, 210, 224, ${alpha})`);
            vaporGrad.addColorStop(1, 'rgba(148, 210, 224, 0)');
            context.fillStyle = vaporGrad;
            context.beginPath();
            context.arc(mp.x, mp.y, radius, 0, Math.PI * 2);
            context.fill();
          }
        }

        // Front translucent acrylic inspection faces of root chamber
        drawSortedBox([0, -0.45, 0], [5.8, 1.3, 2.8], width, height, {
          fill: twin.misting ? 'rgba(14, 116, 144, 0.11)' : 'rgba(30, 41, 59, 0.18)',
          topFill: 'rgba(15, 23, 42, 0.52)',
          stroke: twin.misting ? 'rgba(52, 211, 153, 0.45)' : 'rgba(148, 163, 184, 0.34)',
          lineWidth: 1.25,
          half: 'front',
        });
      };

      const equipmentRenderers: Array<{ depth: number; render: () => void }> = [
        { depth: project([-3.3, -1.05, 1.5], width, height).depth, render: renderSupplyTank },
        { depth: project([0, -0.45, 0], width, height).depth, render: renderRootChamber },
        { depth: project([3.2, -1.42, 1.6], width, height).depth, render: renderRecoveryPump },
      ];
      equipmentRenderers.sort((a, b) => b.depth - a.depth);
      for (const item of equipmentRenderers) {
        item.render();
      }

      // 5. Animated Supply Manifold & Drain Return Pipes
      drawFlowPipe(
        SUPPLY_PIPE,
        width,
        height,
        4.6,
        supplyFlowPhase,
        supplySpeed > 0,
        '#38bdf8',
        'rgba(14, 165, 233, 0.38)',
      );
      drawFlowPipe(
        RETURN_PIPE,
        width,
        height,
        3.6,
        returnFlowPhase,
        returnSpeed > 0,
        '#34d399',
        'rgba(16, 185, 129, 0.32)',
      );

      // 6. Volumetric Grow Light Cone & Canopy Illumination (360°-orbit-safe, scales with light_sensor lux)
      const topCorners: Point2[] = [
        project([-2.15, 2.56, -0.52], width, height),
        project([2.15, 2.56, -0.52], width, height),
        project([2.15, 2.56, 0.52], width, height),
        project([-2.15, 2.56, 0.52], width, height),
      ];
      const botCorners: Point2[] = [
        project([-2.95, 0.24, -1.42], width, height),
        project([2.95, 0.24, -1.42], width, height),
        project([2.95, 0.24, 1.42], width, height),
        project([-2.95, 0.24, 1.42], width, height),
      ];
      let lightLeftTop = topCorners[0];
      let lightRightTop = topCorners[0];
      for (const pt of topCorners) {
        if (pt.x < lightLeftTop.x) lightLeftTop = pt;
        if (pt.x > lightRightTop.x) lightRightTop = pt;
      }
      let canopyLeftBot = botCorners[0];
      let canopyRightBot = botCorners[0];
      for (const pt of botCorners) {
        if (pt.x < canopyLeftBot.x) canopyLeftBot = pt;
        if (pt.x > canopyRightBot.x) canopyRightBot = pt;
      }

      const coneGrad = context.createLinearGradient(
        (lightLeftTop.x + lightRightTop.x) / 2,
        Math.min(lightLeftTop.y, lightRightTop.y),
        (canopyLeftBot.x + canopyRightBot.x) / 2,
        Math.max(canopyLeftBot.y, canopyRightBot.y),
      );
      const beamAlpha = 0.05 + smoothLightIntensity * 0.24;
      coneGrad.addColorStop(0, `rgba(253, 230, 138, ${beamAlpha * 1.15})`);
      coneGrad.addColorStop(0.45, `rgba(110, 231, 183, ${beamAlpha * 0.65})`);
      coneGrad.addColorStop(1, 'rgba(16, 185, 129, 0)');

      context.save();
      context.beginPath();
      context.moveTo(lightLeftTop.x, lightLeftTop.y);
      context.lineTo(lightRightTop.x, lightRightTop.y);
      context.lineTo(canopyRightBot.x, canopyRightBot.y);
      context.lineTo(canopyLeftBot.x, canopyLeftBot.y);
      context.closePath();
      context.fillStyle = coneGrad;
      context.fill();

      // Luminous canopy wash pool on chamber lid
      const deckCenter = project([0, 0.22, 0], width, height);
      const poolRadius = Math.max(40, (canopyRightBot.x - canopyLeftBot.x) * 0.52);
      const deckGlow = context.createRadialGradient(
        deckCenter.x,
        deckCenter.y,
        4,
        deckCenter.x,
        deckCenter.y,
        poolRadius,
      );
      deckGlow.addColorStop(0, `rgba(110, 231, 183, ${0.06 + smoothLightIntensity * 0.16})`);
      deckGlow.addColorStop(1, 'rgba(16, 185, 129, 0)');
      context.fillStyle = deckGlow;
      context.beginPath();
      context.ellipse(deckCenter.x, deckCenter.y, poolRadius, poolRadius * 0.42, 0, 0, Math.PI * 2);
      context.fill();
      context.restore();

      // 7. Botanical Plant Silhouettes sorted back-to-front
      const sortedSites = PLANT_SITES.map((site, index) => ({
        site,
        index,
        depth: project(site, width, height).depth,
      })).sort((a, b) => b.depth - a.depth);

      for (const entry of sortedSites) {
        drawPlantSilhouette(
          entry.site,
          entry.index,
          timeSec,
          smoothLightIntensity,
          twin.misting,
          width,
          height,
        );
      }

      // Overhead LED Grow Light Fixture Bar
      drawSortedBox([0, 2.66, 0], [4.6, 0.16, 1.15], width, height, {
        fill: 'rgba(30, 41, 59, 0.92)',
        topFill: 'rgba(51, 65, 85, 0.92)',
        stroke: `rgba(253, 224, 71, ${0.22 + smoothLightIntensity * 0.55})`,
        lineWidth: 1.1,
        half: 'all',
      });
      // Luminous LED emitter strip under the bar
      context.save();
      context.shadowColor = `rgba(253, 224, 71, ${0.3 + smoothLightIntensity * 0.65})`;
      context.shadowBlur = 12 + smoothLightIntensity * 14;
      line3d(
        [
          [-2.05, 2.57, 0],
          [2.05, 2.57, 0],
        ],
        width,
        height,
        `rgba(254, 240, 138, ${0.25 + smoothLightIntensity * 0.72})`,
        3.2,
      );
      context.restore();

      // 8. Sensor & Actuator Telemetry Nodes (depth-sorted + interactive reticle & frosted callout)
      const projectedEntries = currentSensors
        .map((sensor) => {
          const position = currentPositions.get(sensor.id) ?? baseSensorPosition(sensor);
          const point = project(position, width, height);
          const reading = getSensorReading(sensor, currentLive, nowMs);
          const status = getDeviceStatus(sensor, reading);
          return { sensor, point, reading, status };
        })
        .sort((a, b) => b.point.depth - a.point.depth);

      const nodes: ProjectedNode[] = projectedEntries.map((entry) => ({
        id: entry.sensor.id,
        x: entry.point.x,
        y: entry.point.y,
        depth: entry.point.depth,
        scale: entry.point.scale,
      }));
      projectedNodesRef.current = nodes;

      let focusedEntry: (typeof projectedEntries)[number] | null = null;

      for (const entry of projectedEntries) {
        const { sensor, point, reading, status } = entry;
        const style = STATUS_STYLES[status];
        const isSelected = currentSelectedId === sensor.id;
        const isHovered = currentHoveredId === sensor.id;

        if (isHovered || (isSelected && currentHoveredId === null)) {
          focusedEntry = entry;
        }

        // Ambient node halo
        const pulse =
          status === 'active_pump' || status === 'alert'
            ? 0.5 + 0.5 * Math.sin(timeSec * 4.2)
            : 0.35 + 0.2 * Math.sin(timeSec * 2.1);

        context.save();
        const haloRadius = (isSelected || isHovered ? 16 : 11) + pulse * 4;
        const halo = context.createRadialGradient(
          point.x,
          point.y,
          1,
          point.x,
          point.y,
          haloRadius,
        );
        halo.addColorStop(0, style.glow);
        halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
        context.fillStyle = halo;
        context.beginPath();
        context.arc(point.x, point.y, haloRadius, 0, Math.PI * 2);
        context.fill();

        // Persistent subtle ring if selected while another node is hovered
        if (isSelected && !isHovered && currentHoveredId !== null) {
          context.beginPath();
          context.arc(point.x, point.y, 12.5, 0, Math.PI * 2);
          context.strokeStyle = style.hex;
          context.lineWidth = 1.4;
          context.setLineDash([4, 4]);
          context.stroke();
          context.setLineDash([]);
        }

        // Core node orb
        context.beginPath();
        context.arc(point.x, point.y, isSelected || isHovered ? 6.8 : 4.8, 0, Math.PI * 2);
        context.fillStyle = style.hex;
        context.fill();
        context.strokeStyle = isSelected || isHovered ? '#ffffff' : 'rgba(9, 15, 25, 0.9)';
        context.lineWidth = isSelected || isHovered ? 2 : 1.5;
        context.stroke();

        // Compact floating label for non-focused nodes
        if (!isHovered && !(isSelected && currentHoveredId === null)) {
          const readout = formatReadout(sensor, reading.value);
          context.textAlign = 'center';
          context.textBaseline = 'middle';
          context.font = '500 9.5px Inter, system-ui, sans-serif';
          context.fillStyle = 'rgba(226, 232, 240, 0.78)';
          context.fillText(shortCanvasLabel(sensor.name), point.x, point.y - 13);

          context.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
          context.fillStyle = style.hex;
          context.fillText(readout.full, point.x, point.y + 14);
        }
        context.restore();
      }

      // Draw pulsing concentric targeting reticle + frosted callout pill on top for hovered/selected node
      if (focusedEntry) {
        const { sensor, point, reading, status } = focusedEntry;
        const style = STATUS_STYLES[status];
        const isSelected = currentSelectedId === sensor.id;
        const reticlePulse = (timeSec * 0.9) % 1;

        context.save();
        // Expanding radar pulse ring
        context.beginPath();
        context.arc(point.x, point.y, 11 + reticlePulse * 16, 0, Math.PI * 2);
        context.strokeStyle = style.hex;
        context.globalAlpha = (1 - reticlePulse) * 0.55;
        context.lineWidth = 1.4;
        context.stroke();
        context.globalAlpha = 1;

        // Rotating segmented targeting ring
        const rot = timeSec * 1.1;
        context.strokeStyle = style.hex;
        context.lineWidth = 1.6;
        for (let seg = 0; seg < 4; seg += 1) {
          const start = rot + seg * (Math.PI / 2) + 0.16;
          context.beginPath();
          context.arc(point.x, point.y, 15, start, start + Math.PI / 2 - 0.32);
          context.stroke();
        }

        // Cardinal crosshair ticks
        context.strokeStyle = 'rgba(255, 255, 255, 0.65)';
        context.lineWidth = 1.2;
        const ticks: Array<[number, number, number, number]> = [
          [0, -19, 0, -14],
          [0, 14, 0, 19],
          [-19, 0, -14, 0],
          [14, 0, 19, 0],
        ];
        for (const [x1, y1, x2, y2] of ticks) {
          context.beginPath();
          context.moveTo(point.x + x1, point.y + y1);
          context.lineTo(point.x + x2, point.y + y2);
          context.stroke();
        }
        context.restore();

        drawNodeCallout(sensor, reading, status, point, width, height, isSelected);
      }

      animationFrame = requestAnimationFrame(draw);
    };

    const startLoop = () => {
      if (!document.hidden && animationFrame === 0) {
        lastTime = 0;
        animationFrame = requestAnimationFrame(draw);
      }
    };

    const stopLoop = () => {
      if (animationFrame !== 0) {
        cancelAnimationFrame(animationFrame);
        animationFrame = 0;
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        startLoop();
      }
    };

    startLoop();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      stopLoop();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const findNodeAtClientPoint = useCallback((clientX: number, clientY: number): string | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    let closestId: string | null = null;
    let closestDist = 26;
    for (const node of projectedNodesRef.current) {
      const dist = Math.hypot(node.x - x, node.y - y);
      if (dist <= closestDist) {
        closestDist = dist;
        closestId = node.id;
      }
    }
    return closestId;
  }, []);

  const handleCanvasClickHitTest = useCallback(
    (clientX: number, clientY: number) => {
      const closestId = findNodeAtClientPoint(clientX, clientY);
      if (closestId !== null) {
        setSelectedId(closestId);
      }
    },
    [findNodeAtClientPoint],
  );

  const selectedReading = selected ? getSensorReading(selected, liveValues, now) : null;
  const selectedStatus =
    selected && selectedReading ? getDeviceStatus(selected, selectedReading) : null;
  const selectedReadout =
    selected && selectedReading ? formatReadout(selected, selectedReading.value) : null;
  const selectedNumValue = selectedReading ? getNumericValue(selectedReading.value) : null;
  const selectedIsOn =
    selected && selectedReading && selected.type === 'actuator'
      ? isActuatorOn(selectedReading.value)
      : false;

  const renderRosterButton = (device: Sensor) => {
    const reading = getSensorReading(device, liveValues, now);
    const status = getDeviceStatus(device, reading);
    const style = STATUS_STYLES[status];
    const readout = formatReadout(device, reading.value);
    const isSelected = selectedId === device.id;
    const isHovered = hoveredId === device.id;

    return (
      <button
        key={device.id}
        type="button"
        aria-pressed={isSelected}
        onClick={() => setSelectedId(device.id)}
        onMouseEnter={() => {
          hoveredIdRef.current = device.id;
          setHoveredId(device.id);
        }}
        onMouseLeave={() => {
          if (hoveredIdRef.current === device.id) {
            hoveredIdRef.current = null;
            setHoveredId(null);
          }
        }}
        className={`w-full flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2 text-left transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
          isSelected
            ? 'border-emerald-500/50 bg-emerald-500/[0.10] shadow-[0_0_20px_-8px_rgba(52,211,153,0.45)]'
            : isHovered
              ? 'border-white/[0.14] bg-white/[0.05]'
              : 'border-white/[0.05] bg-white/[0.02] hover:border-white/[0.12] hover:bg-white/[0.04]'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center">
            {(status === 'active_pump' || status === 'alert') && (
              <span
                className={`absolute inline-flex h-full w-full rounded-full opacity-60 animate-ping ${style.dotClass}`}
              />
            )}
            <span className={`relative inline-flex h-2 w-2 rounded-full ${style.dotClass}`} />
          </span>
          <span className="truncate text-xs font-medium text-slate-200">{device.name}</span>
        </div>
        <span
          className={`shrink-0 text-xs font-mono tabular-nums font-medium ${style.textClass}`}
        >
          {readout.full}
        </span>
      </button>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/25 bg-emerald-500/10 text-emerald-400">
            <Box className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-slate-100">
              Aeroponic Digital Twin
            </h2>
            <p className="text-xs text-slate-400">
              Real-time 3D telemetry visualization &amp; direct subsystem control
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadSensors()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#0b121c]/80 px-2.5 py-1.5 text-xs text-slate-300 transition-colors hover:border-white/[0.16] hover:text-white disabled:opacity-45"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            Sync
          </button>
          <div
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
              connected
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-red-500/30 bg-red-500/10 text-red-300'
            }`}
          >
            {connected ? <Wifi size={12} /> : <WifiOff size={12} />}
            {connected ? 'Live MQTT' : 'Disconnected'}
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-900/50 bg-red-950/40 px-4 py-3 text-sm text-red-300"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle size={15} className="shrink-0 text-red-400" />
            <span className="break-words">{error}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadSensors()}
              className="inline-flex items-center gap-1 rounded-md bg-red-900/50 px-2.5 py-1 text-xs text-red-100 hover:bg-red-900"
            >
              <RefreshCw size={12} /> Retry
            </button>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss error"
              className="text-red-300 hover:text-red-100"
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_340px]">
        {/* 3D Interactive Canvas + Floating HUD */}
        <div className="relative min-h-[580px] overflow-hidden rounded-2xl border border-white/[0.08] bg-[#030712] shadow-2xl xl:min-h-[680px]">
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={`Interactive 3D aeroponic digital twin showing ${sensorList.length} devices`}
            className={`h-full min-h-[580px] w-full touch-none xl:min-h-[680px] ${
              hoveredId ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'
            }`}
            onPointerDown={(event) => {
              dragRef.current = {
                x: event.clientX,
                y: event.clientY,
                startX: event.clientX,
                startY: event.clientY,
                moved: false,
              };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (dragRef.current) {
                const dx = event.clientX - dragRef.current.x;
                const dy = event.clientY - dragRef.current.y;
                if (
                  !dragRef.current.moved &&
                  Math.hypot(
                    event.clientX - dragRef.current.startX,
                    event.clientY - dragRef.current.startY,
                  ) > 6
                ) {
                  dragRef.current.moved = true;
                  if (autoRotateRef.current) {
                    autoRotateRef.current = false;
                    setAutoRotate(false);
                  }
                }
                dragRef.current.x = event.clientX;
                dragRef.current.y = event.clientY;
                if (dragRef.current.moved) {
                  yawRef.current += dx * 0.008;
                  pitchRef.current = Math.max(-0.15, Math.min(1.1, pitchRef.current + dy * 0.006));
                }
                return;
              }

              const hit = findNodeAtClientPoint(event.clientX, event.clientY);
              if (hit !== hoveredIdRef.current) {
                hoveredIdRef.current = hit;
                setHoveredId(hit);
              }
            }}
            onPointerUp={(event) => {
              const drag = dragRef.current;
              dragRef.current = null;
              if (drag && !drag.moved) {
                handleCanvasClickHitTest(event.clientX, event.clientY);
              }
            }}
            onPointerCancel={() => {
              dragRef.current = null;
            }}
            onPointerLeave={() => {
              if (hoveredIdRef.current !== null) {
                hoveredIdRef.current = null;
                setHoveredId(null);
              }
            }}
          />

          {/* Top-left Frosted Glass Telemetry HUD Badge */}
          <div className="pointer-events-none absolute left-3 top-3 right-3 flex flex-wrap items-center justify-between gap-2">
            <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0b121c]/75 px-3 py-2 backdrop-blur-md shadow-lg">
              <div className="flex items-center gap-2 pr-1">
                <span className="relative flex h-2 w-2">
                  <span
                    className={`absolute inline-flex h-full w-full rounded-full opacity-75 ${
                      connected ? 'bg-emerald-400 animate-ping' : 'bg-red-400'
                    }`}
                  />
                  <span
                    className={`relative inline-flex h-2 w-2 rounded-full ${
                      connected ? 'bg-emerald-400' : 'bg-red-400'
                    }`}
                  />
                </span>
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-100">
                  LIVE AEROPONIC DIGITAL TWIN
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wider ${
                    telemetry.misting
                      ? 'border-cyan-400/40 bg-cyan-400/15 text-cyan-200'
                      : 'border-white/[0.07] bg-white/[0.03] text-slate-500'
                  }`}
                >
                  <Droplets size={10} />
                  MISTING
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wider ${
                    telemetry.aerating
                      ? 'border-cyan-400/40 bg-cyan-400/15 text-cyan-200'
                      : 'border-white/[0.07] bg-white/[0.03] text-slate-500'
                  }`}
                >
                  <Wind size={10} />
                  AERATION
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wider ${
                    telemetry.hasActiveFlow
                      ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-200'
                      : 'border-white/[0.07] bg-white/[0.03] text-slate-500'
                  }`}
                >
                  <Waves size={10} />
                  FLOW
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wider ${
                    connected
                      ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
                      : 'border-red-400/35 bg-red-500/15 text-red-300'
                  }`}
                >
                  <Activity size={10} />
                  {connected ? 'MQTT LIVE' : 'MQTT OFF'}
                </span>
              </div>
            </div>
          </div>

          {/* Bottom Floating HUD Bar (Left Controls + Right Color Legend) */}
          <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-end justify-between gap-2">
            {/* Bottom-left Compact Frosted HUD Control Bar */}
            <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0b121c]/80 px-2.5 py-1.5 backdrop-blur-md shadow-lg">
              <button
                type="button"
                onClick={resetView}
                className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.08] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
              >
                <RotateCcw size={13} />
                Reset View
              </button>

              <div className="h-4 w-px bg-white/[0.08]" aria-hidden="true" />

              <button
                type="button"
                aria-pressed={autoRotate}
                onClick={() => setAutoRotate((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                  autoRotate
                    ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/35'
                    : 'text-slate-300 hover:bg-white/[0.08] hover:text-white'
                }`}
              >
                <Orbit
                  size={13}
                  className={autoRotate ? 'animate-spin' : ''}
                  style={{ animationDuration: '6s' }}
                />
                Auto-Orbit
              </button>

              <div className="h-4 w-px bg-white/[0.08]" aria-hidden="true" />

              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={() => adjustZoom(-0.15)}
                  disabled={zoom <= MIN_ZOOM}
                  className="rounded-md p-1 text-slate-300 transition-colors hover:bg-white/[0.08] hover:text-white disabled:opacity-35"
                >
                  <ZoomOut size={13} />
                </button>
                <span className="min-w-[40px] text-center text-[11px] font-mono tabular-nums text-slate-400">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={() => adjustZoom(0.15)}
                  disabled={zoom >= MAX_ZOOM}
                  className="rounded-md p-1 text-slate-300 transition-colors hover:bg-white/[0.08] hover:text-white disabled:opacity-35"
                >
                  <ZoomIn size={13} />
                </button>
              </div>

              <span className="hidden border-l border-white/[0.08] pl-2.5 text-[11px] text-slate-500 2xl:inline">
                Drag to orbit · Scroll to zoom · Click any node
              </span>
            </div>

            {/* Bottom-right Compact Color Legend */}
            <div className="pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-white/[0.08] bg-[#0b121c]/80 px-3 py-2 text-[11px] text-slate-300 backdrop-blur-md shadow-lg">
              {LEGEND_ITEMS.map((item) => (
                <div key={item.status} className="flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 rounded-full ${STATUS_STYLES[item.status].dotClass}`}
                    style={{ boxShadow: `0 0 8px ${STATUS_STYLES[item.status].hex}` }}
                  />
                  <span className="text-slate-400">{item.label}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Upgraded Right-Hand Frosted Dark Glass Device Telemetry Inspector Panel */}
        <aside className="flex flex-col rounded-2xl border border-white/[0.07] bg-[#0b121c]/80 p-4 backdrop-blur-md shadow-2xl">
          {/* Selected Device Spotlight Card */}
          {selected && selectedReading && selectedStatus && selectedReadout ? (
            <div className="mb-4 rounded-xl border border-white/[0.08] bg-slate-950/65 p-3.5 shadow-inner">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    {selected.type === 'actuator' ? (
                      <Power size={11} className="text-cyan-400" />
                    ) : (
                      <Gauge size={11} className="text-emerald-400" />
                    )}
                    <span>{selected.type}</span>
                    <span
                      className={`ml-1 inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9px] font-semibold uppercase ${
                        selectedReading.stale
                          ? 'border-slate-500/35 bg-slate-500/15 text-slate-300'
                          : STATUS_STYLES[selectedStatus].badgeClass
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          STATUS_STYLES[selectedStatus].dotClass
                        }`}
                      />
                      {selectedReading.stale ? 'STALE' : 'LIVE'}
                    </span>
                  </div>
                  <h3 className="mt-1 truncate text-sm font-semibold text-slate-100">
                    {selected.name}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  aria-label="Clear device selection"
                  className="rounded-lg p-1 text-slate-500 transition-colors hover:bg-white/[0.06] hover:text-slate-200"
                >
                  <X size={14} />
                </button>
              </div>

              {/* Large Tabular Monospace Readout */}
              <div className="mt-3 flex items-baseline gap-1.5">
                <span
                  className={`text-3xl font-bold font-mono tabular-nums tracking-tight ${STATUS_STYLES[selectedStatus].textClass}`}
                >
                  {selectedReadout.text}
                </span>
                {selectedReadout.unit && (
                  <span className="text-xs font-mono text-slate-400">{selectedReadout.unit}</span>
                )}
              </div>

              {/* Threshold Gauge Bar */}
              {selected.gauge_config && (
                <div className="mt-3">
                  <ThresholdBar
                    config={selected.gauge_config}
                    value={selectedNumValue}
                    unit={selected.unit}
                    status={selectedStatus}
                  />
                </div>
              )}

              {/* Direct Actuator Quick-Action Controls */}
              {selected.type === 'actuator' && selected.command_topic && (
                <div className="mt-3.5 space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={commandSending}
                      onClick={() => void handleActuatorCommand(selected, true)}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-all disabled:opacity-45 ${
                        selectedIsOn && !selectedReading.stale
                          ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-200 shadow-[0_0_16px_-4px_rgba(34,211,238,0.5)] hover:bg-cyan-500 hover:text-slate-950'
                          : 'border-white/[0.08] bg-white/[0.04] text-slate-200 hover:border-emerald-400/50 hover:bg-emerald-500/20 hover:text-emerald-200'
                      }`}
                    >
                      {commandSending ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Power size={12} />
                      )}
                      Turn ON
                    </button>
                    <button
                      type="button"
                      disabled={commandSending}
                      onClick={() => void handleActuatorCommand(selected, false)}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-all disabled:opacity-45 ${
                        !selectedIsOn && !selectedReading.stale
                          ? 'border-white/[0.12] bg-slate-800/80 text-slate-200 hover:border-red-500/50 hover:bg-red-500/20 hover:text-red-200'
                          : 'border-white/[0.08] bg-white/[0.04] text-slate-200 hover:border-red-500/50 hover:bg-red-500/20 hover:text-red-200'
                      }`}
                    >
                      {commandSending ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Power size={12} />
                      )}
                      Turn OFF
                    </button>
                  </div>
                  {commandError && (
                    <div
                      role="alert"
                      className="flex items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-300"
                    >
                      <AlertTriangle size={12} className="shrink-0" />
                      <span className="truncate">{commandError}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Device Metadata & History Quick Link */}
              <div className="mt-3.5 space-y-1.5 border-t border-white/[0.06] pt-3 text-[11px]">
                <div className="flex items-center justify-between gap-2 text-slate-400">
                  <span>Last sample</span>
                  <span className="truncate font-mono text-slate-300">
                    {selectedReading.timestampMs !== null
                      ? formatRelativeTime(new Date(selectedReading.timestampMs).toISOString(), now)
                      : 'No sample yet'}
                  </span>
                </div>
                {selectedReading.timestampMs !== null && (
                  <div className="text-right text-[10px] text-slate-500">
                    {formatLocalDateTime(new Date(selectedReading.timestampMs).toISOString())}
                  </div>
                )}
                <div className="truncate font-mono text-[10px] text-slate-500" title={selected.topic}>
                  {selected.topic}
                </div>
                <button
                  type="button"
                  onClick={() => navigate(`/history?sensor=${encodeURIComponent(selected.id)}`)}
                  className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-emerald-400/40 hover:bg-emerald-500/10 hover:text-emerald-200"
                >
                  <History size={13} />
                  View History
                  <ArrowUpRight size={12} className="opacity-70" />
                </button>
              </div>
            </div>
          ) : (
            <div className="mb-4 rounded-xl border border-dashed border-white/[0.09] bg-white/[0.02] p-3.5 text-center">
              <div className="mx-auto mb-1.5 flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400">
                <Cpu size={15} />
              </div>
              <p className="text-xs font-medium text-slate-200">Select a Device Node</p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Click any node on the 3D twin or below to inspect telemetry and control actuators.
              </p>
            </div>
          )}

          {/* Categorized Compact Device Roster */}
          <div className="flex items-center justify-between pb-2.5">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Telemetry Roster
            </h3>
            <span className="rounded-full bg-white/[0.05] px-2 py-0.5 text-[10px] font-mono tabular-nums text-slate-400">
              {sensorList.length} devices
            </span>
          </div>

          {loading && sensorList.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-xs text-slate-500">
              <Loader2 size={14} className="mr-2 animate-spin" /> Loading devices...
            </div>
          ) : sensorList.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              No devices discovered yet
            </div>
          ) : (
            <div className="flex-1 space-y-4 overflow-y-auto pr-1 scrollbar-thin max-h-[430px] xl:max-h-[480px]">
              {sensorDevices.length > 0 && (
                <section className="space-y-1.5">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Sensors
                    </span>
                    <span className="text-[10px] font-mono text-slate-600">
                      {sensorDevices.length}
                    </span>
                  </div>
                  <div className="space-y-1">{sensorDevices.map(renderRosterButton)}</div>
                </section>
              )}

              {actuatorDevices.length > 0 && (
                <section className="space-y-1.5">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Actuators
                    </span>
                    <span className="text-[10px] font-mono text-slate-600">
                      {actuatorDevices.length}
                    </span>
                  </div>
                  <div className="space-y-1">{actuatorDevices.map(renderRosterButton)}</div>
                </section>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
