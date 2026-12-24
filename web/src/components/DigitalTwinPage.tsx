import { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Maximize2, RotateCcw, Wifi, WifiOff } from 'lucide-react';
import { api } from '../hooks/useApi';
import { useSensorStore } from '../stores/sensorStore';
import type { Sensor } from '../types';

type Point3 = [number, number, number];
type Point2 = { x: number; y: number; scale: number };

const COLORS = {
  frame: '#64748b',
  pipe: '#0ea5e9',
  water: '#0284c7',
  chamber: '#1f2937',
  canopy: '#059669',
  mist: '#bae6fd',
  text: '#e5e7eb',
  muted: '#94a3b8',
  live: '#34d399',
  stale: '#f59e0b',
};

function sensorPosition(sensor: Sensor): Point3 {
  const key = `${sensor.id} ${sensor.name}`.toLowerCase();
  if (key.includes('tank') || key.includes('ph') || key.includes('rtd')) return [-3.2, -1.2, 1.4];
  if (key.includes('pressure')) return [-0.8, -0.3, 1.5];
  if (key.includes('flow')) return [2.6, -1.2, 1.4];
  if (key.includes('light')) return [0, 2.7, 0];
  if (key.includes('humidity') || key.includes('hygro')) return [2.8, 1.8, -0.5];
  if (key.includes('temperature') || key.includes('temp')) return [-2.8, 1.8, -0.5];
  if (sensor.type === 'actuator' && key.includes('mister')) return [key.includes('2') ? 1.4 : -1.4, 0.3, 0];
  if (sensor.type === 'actuator' && key.includes('recovery')) return [2.7, -1.1, 1.2];
  if (sensor.type === 'actuator' && key.includes('air')) return [key.includes('big') ? 2.8 : 2.1, -1.1, 2.1];
  return [0, 0.2, 0];
}

function isOn(value: number | string | undefined): boolean {
  if (typeof value === 'number') return value > 0.5;
  return ['ON', 'TRUE', '1', 'OPEN'].includes(String(value || '').toUpperCase());
}

function formatValue(sensor: Sensor, value: number | string | undefined): string {
  if (value === undefined) return '—';
  if (typeof value === 'number') {
    const precision = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2;
    return `${value.toFixed(precision)}${sensor.unit ? ` ${sensor.unit}` : ''}`;
  }
  return `${value}${sensor.unit ? ` ${sensor.unit}` : ''}`;
}

export function DigitalTwinPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const { sensors, liveValues, connected, setSensors } = useSensorStore();
  const [yaw, setYaw] = useState(-0.65);
  const [pitch, setPitch] = useState(0.38);
  const [zoom, setZoom] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    api.sensors.list().then(setSensors).catch(console.error);
  }, [setSensors]);

  const sensorList = useMemo(() => Array.from(sensors.values()), [sensors]);
  const selected = selectedId ? sensors.get(selectedId) : undefined;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    let animationFrame = 0;

    const project = (point: Point3, width: number, height: number): Point2 => {
      const [x, y, z] = point;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const rotatedX = x * cosY - z * sinY;
      const rotatedZ = x * sinY + z * cosY;
      const cosP = Math.cos(pitch);
      const sinP = Math.sin(pitch);
      const rotatedY = y * cosP - rotatedZ * sinP;
      const depth = y * sinP + rotatedZ * cosP;
      const perspective = 7 / (7 + depth);
      const unit = Math.min(width, height) * 0.085 * zoom * perspective;
      return {
        x: width / 2 + rotatedX * unit,
        y: height / 2 - rotatedY * unit + height * 0.05,
        scale: perspective,
      };
    };

    const line3d = (points: Point3[], width: number, height: number, color: string, lineWidth = 2) => {
      context.beginPath();
      points.forEach((point, index) => {
        const projected = project(point, width, height);
        if (index === 0) context.moveTo(projected.x, projected.y);
        else context.lineTo(projected.x, projected.y);
      });
      context.strokeStyle = color;
      context.lineWidth = lineWidth;
      context.stroke();
    };

    const box3d = (center: Point3, size: Point3, width: number, height: number, fill: string) => {
      const [cx, cy, cz] = center;
      const [sx, sy, sz] = size.map((value) => value / 2) as Point3;
      const vertices: Point3[] = [
        [cx - sx, cy - sy, cz - sz], [cx + sx, cy - sy, cz - sz],
        [cx + sx, cy + sy, cz - sz], [cx - sx, cy + sy, cz - sz],
        [cx - sx, cy - sy, cz + sz], [cx + sx, cy - sy, cz + sz],
        [cx + sx, cy + sy, cz + sz], [cx - sx, cy + sy, cz + sz],
      ];
      const faces = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [0, 3, 7, 4]];
      for (const face of faces) {
        context.beginPath();
        face.forEach((index, faceIndex) => {
          const point = project(vertices[index], width, height);
          if (faceIndex === 0) context.moveTo(point.x, point.y);
          else context.lineTo(point.x, point.y);
        });
        context.closePath();
        context.fillStyle = fill;
        context.fill();
        context.strokeStyle = 'rgba(148,163,184,0.35)';
        context.lineWidth = 1;
        context.stroke();
      }
    };

    const draw = (time: number) => {
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const pixelWidth = Math.max(1, Math.round(rect.width * ratio));
      const pixelHeight = Math.max(1, Math.round(rect.height * ratio));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const width = rect.width;
      const height = rect.height;
      context.clearRect(0, 0, width, height);

      const background = context.createRadialGradient(width / 2, height / 2, 20, width / 2, height / 2, width * 0.65);
      background.addColorStop(0, '#111827');
      background.addColorStop(1, '#030712');
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);

      for (let x = -5; x <= 5; x += 1) line3d([[x, -1.8, -3.5], [x, -1.8, 3.5]], width, height, 'rgba(71,85,105,0.18)', 1);
      for (let z = -3; z <= 3; z += 1) line3d([[-5, -1.8, z], [5, -1.8, z]], width, height, 'rgba(71,85,105,0.18)', 1);

      box3d([0, -0.4, 0], [5.8, 1.2, 2.8], width, height, 'rgba(31,41,55,0.88)');
      box3d([-3.3, -1.05, 1.5], [1.8, 1.5, 1.8], width, height, 'rgba(2,132,199,0.45)');
      box3d([3.2, -1.3, 1.6], [1.2, 0.8, 1.2], width, height, 'rgba(55,65,81,0.9)');

      line3d([[-2.5, -1.1, 1.4], [-1.4, -1.1, 1.4], [-1.4, -0.5, 0], [2.9, -0.5, 0], [2.9, -1.2, 1.4]], width, height, COLORS.pipe, 5);
      line3d([[2.9, -1.2, 1.4], [3.7, -1.2, 1.4], [3.7, -1.1, 2.5], [-2.8, -1.1, 2.5], [-2.8, -0.8, 1.5]], width, height, '#0369a1', 3);

      const sites: Point3[] = [];
      for (let row = 0; row < 2; row += 1) {
        for (let column = 0; column < 4; column += 1) {
          sites.push([-2.1 + column * 1.4, 0.45, -0.75 + row * 1.5]);
        }
      }
      sites.forEach((site, index) => {
        const sway = Math.sin(time / 900 + index) * 0.05;
        line3d([[site[0], -0.2, site[2]], [site[0] + sway, 1.05, site[2]]], width, height, '#22c55e', 3);
        const leaf = project([site[0] + sway, 1.15, site[2]], width, height);
        context.beginPath();
        context.arc(leaf.x, leaf.y, 9 * leaf.scale * zoom, 0, Math.PI * 2);
        context.fillStyle = 'rgba(16,185,129,0.78)';
        context.fill();
      });

      const misting = sensorList.some((sensor) =>
        sensor.type === 'actuator' && sensor.name.toLowerCase().includes('mister') &&
        isOn(liveValues.get(sensor.id)?.value));
      if (misting) {
        for (let index = 0; index < 38; index += 1) {
          const phase = (time / 1300 + index * 0.137) % 1;
          const x = -2.5 + ((index * 47) % 100) / 100 * 5;
          const z = -1.1 + ((index * 71) % 100) / 100 * 2.2;
          const point = project([x, 0.1 + phase * 0.8, z], width, height);
          context.globalAlpha = (1 - phase) * 0.65;
          context.fillStyle = COLORS.mist;
          context.beginPath();
          context.arc(point.x, point.y, 2.2 * point.scale, 0, Math.PI * 2);
          context.fill();
        }
        context.globalAlpha = 1;
      }

      const now = Date.now();
      sensorList.forEach((sensor) => {
        const position = sensorPosition(sensor);
        const point = project(position, width, height);
        const live = liveValues.get(sensor.id);
        const stale = !live || now - live.timestamp > 60_000;
        const selectedSensor = selectedId === sensor.id;
        context.beginPath();
        context.arc(point.x, point.y, selectedSensor ? 8 : 5, 0, Math.PI * 2);
        context.fillStyle = stale ? COLORS.stale : COLORS.live;
        context.fill();
        if (selectedSensor) {
          context.strokeStyle = '#ffffff';
          context.lineWidth = 2;
          context.stroke();
        }
        context.font = `${selectedSensor ? 12 : 10}px sans-serif`;
        context.fillStyle = COLORS.text;
        context.textAlign = 'center';
        context.fillText(sensor.name, point.x, point.y - 12);
        context.fillStyle = stale ? COLORS.stale : COLORS.live;
        context.fillText(formatValue(sensor, live?.value), point.x, point.y + 18);
      });

      animationFrame = requestAnimationFrame(draw);
    };
    animationFrame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(animationFrame);
  }, [liveValues, pitch, selectedId, sensorList, yaw, zoom]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Box className="h-5 w-5 text-emerald-500" />
          <div>
            <h2 className="text-lg font-semibold text-gray-100">Aeroponic Digital Twin</h2>
            <p className="text-xs text-gray-500">Drag to orbit · scroll to zoom · select a device for details</p>
          </div>
        </div>
        <div className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ${
          connected ? 'bg-emerald-950/50 text-emerald-400' : 'bg-red-950/50 text-red-400'
        }`}>
          {connected ? <Wifi size={12} /> : <WifiOff size={12} />}
          {connected ? 'Live MQTT' : 'Disconnected'}
        </div>
      </div>

      <div className="grid min-h-[620px] grid-cols-1 overflow-hidden rounded-xl border border-gray-800 bg-gray-950 xl:grid-cols-[1fr_280px]">
        <div className="relative min-h-[500px]">
          <canvas ref={canvasRef}
            className="h-full min-h-[500px] w-full cursor-grab touch-none active:cursor-grabbing"
            onPointerDown={(event) => {
              dragRef.current = { x: event.clientX, y: event.clientY };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (!dragRef.current) return;
              const dx = event.clientX - dragRef.current.x;
              const dy = event.clientY - dragRef.current.y;
              dragRef.current = { x: event.clientX, y: event.clientY };
              setYaw((value) => value + dx * 0.008);
              setPitch((value) => Math.max(-0.15, Math.min(1.1, value + dy * 0.006)));
            }}
            onPointerUp={() => { dragRef.current = null; }}
            onPointerCancel={() => { dragRef.current = null; }}
            onWheel={(event) => {
              event.preventDefault();
              setZoom((value) => Math.max(0.65, Math.min(1.7, value - event.deltaY * 0.001)));
            }} />
          <button onClick={() => { setYaw(-0.65); setPitch(0.38); setZoom(1); }}
            className="absolute bottom-3 left-3 flex items-center gap-1.5 rounded-lg border border-gray-700 bg-gray-950/80 px-2.5 py-1.5 text-xs text-gray-300 backdrop-blur hover:border-gray-600">
            <RotateCcw size={13} /> Reset view
          </button>
          <div className="absolute bottom-3 right-3 flex items-center gap-1.5 text-xs text-gray-500">
            <Maximize2 size={12} /> {Math.round(zoom * 100)}%
          </div>
        </div>

        <aside className="border-t border-gray-800 bg-gray-900/65 p-4 xl:border-l xl:border-t-0">
          <h3 className="mb-3 text-xs font-medium uppercase tracking-wider text-gray-500">Live devices</h3>
          <div className="max-h-[460px] space-y-1.5 overflow-y-auto pr-1">
            {sensorList.map((sensor) => {
              const live = liveValues.get(sensor.id);
              const stale = !live || Date.now() - live.timestamp > 60_000;
              return (
                <button key={sensor.id} onClick={() => setSelectedId(sensor.id)}
                  className={`w-full rounded-lg border p-2.5 text-left transition-colors ${
                    selectedId === sensor.id
                      ? 'border-emerald-700 bg-emerald-950/30'
                      : 'border-gray-800 bg-gray-950/50 hover:border-gray-700'
                  }`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-gray-300">{sensor.name}</span>
                    <span className={`h-2 w-2 shrink-0 rounded-full ${stale ? 'bg-amber-500' : 'bg-emerald-400'}`} />
                  </div>
                  <div className="mt-1 text-sm font-medium text-gray-100">{formatValue(sensor, live?.value)}</div>
                </button>
              );
            })}
          </div>
          {selected && <div className="mt-4 border-t border-gray-800 pt-4 text-xs">
            <div className="font-medium text-gray-200">{selected.name}</div>
            <div className="mt-1 break-all font-mono text-gray-500">{selected.topic}</div>
            <div className="mt-2 text-gray-500">Type: <span className="text-gray-300">{selected.type}</span></div>
            <div className="text-gray-500">Last update: <span className="text-gray-300">
              {liveValues.get(selected.id)
                ? new Date(liveValues.get(selected.id)!.timestamp).toLocaleTimeString()
                : 'No live sample'}
            </span></div>
          </div>}
        </aside>
      </div>
    </div>
  );
}
