import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Cpu,
  Database,
  ExternalLink,
  Eye,
  HardDrive,
  Loader2,
  MessageSquare,
  Radio,
  RefreshCw,
  Search,
  Server,
  Settings,
  Shield,
  Sparkles,
  Workflow,
  X,
} from 'lucide-react';
import { useSensorStore } from '../stores/sensorStore';
import { api } from '../hooks/useApi';
import { getMqttUrl } from '../hooks/useMqtt';
import { useNow } from '../hooks/useNow';
import type { AiStatus } from '../types';
import { formatLocalDateTime, formatRelativeTime } from '../utils/time';
import { StorageManagement } from './StorageManagement';

type DeviceFilter = 'all' | 'sensor' | 'actuator';

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

function formatContextLength(contextLength?: number): string | null {
  if (typeof contextLength !== 'number' || !Number.isFinite(contextLength) || contextLength <= 0) {
    return null;
  }
  if (contextLength >= 1_000_000) {
    const millions =
      contextLength % 1_048_576 === 0
        ? contextLength / 1_048_576
        : Number((contextLength / 1_000_000).toFixed(1));
    return `${millions}M ctx`;
  }
  if (contextLength >= 1000) {
    const k =
      contextLength % 1024 === 0
        ? contextLength / 1024
        : Math.round(contextLength / 1000);
    return `${k}k ctx`;
  }
  return `${Math.round(contextLength)} ctx`;
}

export function SettingsPage() {
  const deviceSearchId = useId();
  const sensors = useSensorStore((s) => s.sensors);
  const connected = useSensorStore((s) => s.connected);
  const setSensors = useSensorStore((s) => s.setSensors);
  const now = useNow(15_000);

  const sensorList = useMemo(() => Array.from(sensors.values()), [sensors]);
  const mqttUrl = useMemo(() => getMqttUrl(), []);
  const isLocalHost =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [aiLoading, setAiLoading] = useState(true);
  const [aiFetchError, setAiFetchError] = useState<string | null>(null);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [deviceQuery, setDeviceQuery] = useState('');
  const [deviceFilter, setDeviceFilter] = useState<DeviceFilter>('all');

  const aiAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const fetchAiStatus = useCallback(async () => {
    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;

    setAiLoading(true);
    try {
      const status = await api.ai.status(controller.signal);
      if (!controller.signal.aborted && mountedRef.current) {
        setAiStatus(status);
        setAiFetchError(null);
      }
    } catch (err) {
      if (!controller.signal.aborted && !isAbortError(err) && mountedRef.current) {
        setAiStatus(null);
        setAiFetchError(
          err instanceof Error && err.message ? err.message : 'Failed to fetch AI status',
        );
      }
    } finally {
      if (!controller.signal.aborted && mountedRef.current) {
        setAiLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const devicesController = new AbortController();

    void fetchAiStatus();

    if (useSensorStore.getState().sensors.size === 0) {
      api.sensors
        .list(devicesController.signal)
        .then((list) => {
          if (!devicesController.signal.aborted && mountedRef.current) {
            setSensors(list);
            setDevicesError(null);
          }
        })
        .catch((err) => {
          if (!devicesController.signal.aborted && !isAbortError(err) && mountedRef.current) {
            setDevicesError(
              err instanceof Error && err.message
                ? err.message
                : 'Failed to load discovered devices',
            );
          }
        });
    }

    return () => {
      mountedRef.current = false;
      aiAbortRef.current?.abort();
      devicesController.abort();
    };
  }, [fetchAiStatus, setSensors]);

  const deviceCounts = useMemo(() => {
    let sensorCount = 0;
    let actuatorCount = 0;
    for (const item of sensorList) {
      if (item.type === 'sensor') sensorCount += 1;
      else actuatorCount += 1;
    }
    return { all: sensorList.length, sensor: sensorCount, actuator: actuatorCount };
  }, [sensorList]);

  const filteredDevices = useMemo(() => {
    const q = deviceQuery.trim().toLowerCase();
    return sensorList.filter((device) => {
      if (deviceFilter !== 'all' && device.type !== deviceFilter) return false;
      if (!q) return true;
      return (
        device.name.toLowerCase().includes(q) ||
        device.id.toLowerCase().includes(q) ||
        device.topic.toLowerCase().includes(q)
      );
    });
  }, [sensorList, deviceQuery, deviceFilter]);

  const renderAiProviderBadge = () => {
    if (aiStatus?.provider === 'openai') {
      return (
        <span className="pio-badge bg-cyan-500/[0.12] border-cyan-500/30 text-cyan-300 font-mono text-[10px]">
          OpenAI-Compatible
        </span>
      );
    }
    if (aiStatus?.provider === 'ollama') {
      return (
        <span className="pio-badge bg-emerald-500/[0.12] border-emerald-500/30 text-emerald-300 font-mono text-[10px]">
          Ollama
        </span>
      );
    }
    return null;
  };

  const renderAiStatusBadge = () => {
    if (aiLoading && !aiStatus && !aiFetchError) {
      return (
        <span className="pio-badge bg-white/[0.04] border-white/[0.08] text-slate-400 font-mono text-[10px]">
          <Loader2 size={10} className="animate-spin" aria-hidden="true" />
          CHECKING
        </span>
      );
    }
    if (aiFetchError) {
      return (
        <span className="pio-badge bg-red-500/15 border-red-500/35 text-red-300 font-mono text-[10px]">
          <AlertTriangle size={10} aria-hidden="true" />
          ERROR
        </span>
      );
    }
    if (!aiStatus?.configured) {
      return (
        <span className="pio-badge bg-white/[0.04] border-white/[0.1] text-slate-400 font-mono text-[10px]">
          UNCONFIGURED
        </span>
      );
    }
    if (aiStatus.connected) {
      return (
        <span className="pio-badge bg-emerald-500/[0.12] border-emerald-500/30 text-emerald-300 font-mono text-[10px]">
          <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 motion-reduce:hidden" />
            <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-400" />
          </span>
          CONNECTED
        </span>
      );
    }
    return (
      <span className="pio-badge bg-red-500/15 border-red-500/35 text-red-300 font-mono text-[10px]">
        <span className="inline-flex rounded-full h-1.5 w-1.5 bg-red-400" aria-hidden="true" />
        OFFLINE
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500/20 via-cyan-500/15 to-transparent border border-emerald-400/25 flex items-center justify-center shadow-[0_0_20px_-6px_rgba(16,185,129,0.5)] shrink-0">
            <Settings size={18} className="text-emerald-300" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-slate-100 tracking-tight">
              System Telemetry &amp; Console
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Storage health, MQTT &amp; service endpoints, AI inference engine status, and discovered hardware.
            </p>
          </div>
        </div>
      </div>

      {/* Storage Telemetry, Retention & Maintenance */}
      <StorageManagement />

      {/* System Connectivity & AI Engine Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* System Connectivity Card */}
        <section className="lg:col-span-2 pio-card p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-white/[0.07]">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/25 flex items-center justify-center shrink-0">
                <Radio size={16} className="text-emerald-300" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-100">System Connectivity</h2>
                <p className="text-xs text-slate-400">
                  Live telemetry broker, core services, and administrative launchpads
                </p>
              </div>
            </div>

            <span
              role="status"
              className={`pio-badge font-mono text-[10px] uppercase tracking-wider ${
                connected
                  ? 'bg-emerald-500/[0.12] border-emerald-500/30 text-emerald-300 shadow-[0_0_14px_-4px_rgba(16,185,129,0.5)]'
                  : 'bg-red-500/15 border-red-500/35 text-red-300'
              }`}
            >
              {connected ? (
                <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 motion-reduce:hidden" />
                  <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-400" />
                </span>
              ) : (
                <span className="inline-flex rounded-full h-1.5 w-1.5 bg-red-400" aria-hidden="true" />
              )}
              MQTT {connected ? 'ONLINE' : 'OFFLINE'}
            </span>
          </div>

          {/* MQTT & Runtime Endpoints Panel */}
          <div className="pio-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/[0.06]">
              <span className="text-xs text-slate-400 flex items-center gap-1.5">
                <Activity size={13} className="text-emerald-400" aria-hidden="true" />
                MQTT WebSocket Endpoint
              </span>
              <span
                className="font-mono text-xs text-emerald-300 bg-emerald-500/[0.08] border border-emerald-500/20 px-2.5 py-1 rounded-lg break-all"
                title={mqttUrl}
              >
                {mqttUrl}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <div className="text-[11px] text-slate-500">REST API</div>
                <div className="font-mono text-slate-200 mt-0.5">/api</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">MQTT Broker</div>
                <div className="font-mono text-slate-200 mt-0.5">:1883</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Capture Daemon</div>
                <div className="font-mono text-slate-200 mt-0.5">pio-capture</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Object Store</div>
                <div className="font-mono text-slate-200 mt-0.5">MinIO (S3)</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Media Bucket</div>
                <div className="font-mono text-slate-200 mt-0.5">plantio-media</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Database Engine</div>
                <div className="font-mono text-slate-200 mt-0.5">SQLite (WAL)</div>
              </div>
            </div>
          </div>

          {/* Service Launch Cards: Node-RED & MinIO */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <a
              href="/nodered/"
              target="_blank"
              rel="noopener noreferrer"
              className="pio-card-interactive group p-4 flex items-start justify-between gap-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
            >
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-rose-500/15 border border-rose-500/25 flex items-center justify-center shrink-0">
                  <Workflow size={16} className="text-rose-300" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-100 group-hover:text-emerald-200 transition-colors">
                    Node-RED Flows
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Visual hardware wiring &amp; MQTT automation flows
                  </p>
                  <span className="inline-flex items-center gap-1 mt-2 font-mono text-[11px] px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.08] text-slate-300">
                    /nodered/
                  </span>
                </div>
              </div>
              <ExternalLink
                size={14}
                className="text-slate-500 group-hover:text-emerald-300 transition-colors shrink-0 mt-0.5"
                aria-hidden="true"
              />
            </a>

            {isLocalHost ? (
              <a
                href={`http://${window.location.hostname}:9090`}
                target="_blank"
                rel="noopener noreferrer"
                className="pio-card-interactive group p-4 flex items-start justify-between gap-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-500/25 flex items-center justify-center shrink-0">
                    <HardDrive size={16} className="text-cyan-300" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-100 group-hover:text-emerald-200 transition-colors">
                      MinIO Admin Console
                    </div>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Local S3 bucket browser &amp; object policy console
                    </p>
                    <span className="inline-flex items-center gap-1 mt-2 font-mono text-[11px] px-2 py-0.5 rounded-md bg-cyan-500/10 border border-cyan-500/25 text-cyan-300">
                      local admin (:9090)
                    </span>
                  </div>
                </div>
                <ExternalLink
                  size={14}
                  className="text-slate-500 group-hover:text-emerald-300 transition-colors shrink-0 mt-0.5"
                  aria-hidden="true"
                />
              </a>
            ) : (
              <div
                className="pio-panel p-4 flex items-start justify-between gap-3"
                title="Bound to 127.0.0.1:9090 on the host for security"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-white/[0.05] border border-white/[0.08] flex items-center justify-center shrink-0">
                    <Shield size={16} className="text-slate-400" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-200">MinIO Admin Console</div>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Bound to host loopback only for network security
                    </p>
                    <span className="inline-flex items-center gap-1 mt-2 font-mono text-[11px] px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.08] text-slate-400">
                      local admin (:9090)
                    </span>
                  </div>
                </div>
                <Server size={14} className="text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />
              </div>
            )}
          </div>
        </section>

        {/* AI Inference Engine Status Card */}
        <section className="pio-card p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-white/[0.07]">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-violet-500/20 via-purple-500/15 to-emerald-500/15 border border-violet-400/25 flex items-center justify-center shrink-0">
                  <Sparkles size={16} className="text-violet-300" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h2 className="text-sm font-semibold text-slate-100 truncate">
                      AI Inference Engine
                    </h2>
                    {renderAiProviderBadge()}
                  </div>
                  <p className="text-xs text-slate-400 truncate mt-0.5">
                    Vision &amp; text inference
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {renderAiStatusBadge()}
                <button
                  type="button"
                  onClick={() => void fetchAiStatus()}
                  disabled={aiLoading}
                  aria-label="Refresh AI status"
                  title="Refresh AI status"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] transition-colors disabled:opacity-50"
                >
                  <RefreshCw size={12} className={aiLoading ? 'animate-spin' : ''} aria-hidden="true" />
                </button>
              </div>
            </div>

            {aiLoading && !aiStatus && !aiFetchError ? (
              <div className="space-y-2.5" role="status" aria-label="Checking AI inference engine">
                <div className="h-9 rounded-xl pio-shimmer" />
                <div className="h-14 rounded-xl pio-shimmer" />
              </div>
            ) : aiFetchError ? (
              <div
                role="alert"
                className="rounded-xl border border-red-500/30 bg-red-500/[0.08] p-3.5 space-y-1.5"
              >
                <div className="text-xs font-semibold text-red-200 flex items-center gap-1.5">
                  <AlertTriangle size={13} className="text-red-400 shrink-0" aria-hidden="true" />
                  Status check failed
                </div>
                <p className="text-xs text-red-300/90 break-words leading-relaxed">{aiFetchError}</p>
              </div>
            ) : !aiStatus?.configured ? (
              <div className="pio-panel p-3.5 space-y-2">
                <div className="text-xs font-medium text-slate-300">Engine not configured</div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Set{' '}
                  <code className="font-mono bg-white/[0.06] border border-white/[0.08] px-1.5 py-0.5 rounded text-[11px] text-emerald-300">
                    AI_BASE_URL
                  </code>{' '}
                  (OpenAI-compatible or Ollama) in{' '}
                  <code className="font-mono bg-white/[0.06] border border-white/[0.08] px-1.5 py-0.5 rounded text-[11px] text-slate-200">
                    .env
                  </code>{' '}
                  to enable the AI copilot and scheduled visual reviews.
                </p>
              </div>
            ) : (
              <div className="space-y-3.5">
                {aiStatus.host && (
                  <div className="pio-panel px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-400 shrink-0">Host</span>
                    <span
                      className="font-mono text-slate-200 truncate min-w-0"
                      title={aiStatus.host}
                    >
                      {aiStatus.host}
                    </span>
                  </div>
                )}

                {/* Vision & Text Model Pills */}
                {(aiStatus.default_model || aiStatus.text_model) && (
                  <div className="space-y-2">
                    <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                      Active Models
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {aiStatus.default_model && (
                        <div
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-violet-500/[0.12] border border-violet-500/30 text-xs max-w-full"
                          title={`Vision model: ${aiStatus.default_model}`}
                        >
                          <Eye size={12} className="text-violet-300 shrink-0" aria-hidden="true" />
                          <span className="text-[10px] uppercase tracking-wider text-violet-300/80 shrink-0">
                            Vision
                          </span>
                          <span className="font-mono text-violet-100 truncate">
                            {aiStatus.default_model}
                          </span>
                        </div>
                      )}
                      {aiStatus.text_model && (
                        <div
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-cyan-500/[0.12] border border-cyan-500/30 text-xs max-w-full"
                          title={`Text model: ${aiStatus.text_model}`}
                        >
                          <MessageSquare size={12} className="text-cyan-300 shrink-0" aria-hidden="true" />
                          <span className="text-[10px] uppercase tracking-wider text-cyan-300/80 shrink-0">
                            Text
                          </span>
                          <span className="font-mono text-cyan-100 truncate">
                            {aiStatus.text_model}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {aiStatus.error && (
                  <div
                    role="alert"
                    className="rounded-xl border border-red-500/30 bg-red-500/[0.08] px-3 py-2 text-xs text-red-300 break-words"
                  >
                    {aiStatus.error}
                  </div>
                )}

                {aiStatus.models && aiStatus.models.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                      <span>Available Models</span>
                      <span className="font-mono">{aiStatus.models.length}</span>
                    </div>
                    <div className="pio-panel p-2 max-h-44 overflow-y-auto scrollbar-thin space-y-1">
                      {aiStatus.models.map((m) => {
                        const ctxLabel = formatContextLength(m.context_length);
                        const hasSize =
                          typeof m.size_gb === 'number' &&
                          Number.isFinite(m.size_gb) &&
                          m.size_gb > 0;
                        return (
                          <div
                            key={m.name}
                            className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2 py-1.5 rounded-lg bg-white/[0.02] hover:bg-white/[0.04] border border-white/[0.04] text-xs transition-colors"
                          >
                            <span
                              className="font-mono text-slate-200 truncate min-w-0 flex-1"
                              title={m.name}
                            >
                              {m.name}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {m.vision && (
                                <span
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-violet-500/[0.14] border border-violet-500/30 text-[10px] font-medium text-violet-200"
                                  title="Supports image/vision input"
                                >
                                  <Eye size={10} className="text-violet-300" aria-hidden="true" />
                                  Vision
                                </span>
                              )}
                              {ctxLabel && (
                                <span
                                  className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-cyan-500/[0.1] border border-cyan-500/25 font-mono text-[10px] text-cyan-200"
                                  title={
                                    m.context_length
                                      ? `Context window: ${m.context_length.toLocaleString()} tokens`
                                      : undefined
                                  }
                                >
                                  {ctxLabel}
                                </span>
                              )}
                              {hasSize && (
                                <span className="font-mono text-[10px] text-slate-400">
                                  {m.size_gb} GB
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Discovered Devices Table */}
      <section className="pio-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-white/[0.07] bg-white/[0.015]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-500/25 flex items-center justify-center shrink-0">
              <Cpu size={16} className="text-cyan-300" aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-100">Discovered Devices</h2>
                <span className="font-mono text-[11px] px-2 py-0.5 rounded-full bg-white/[0.05] border border-white/[0.08] text-slate-300">
                  {deviceCounts.all} registered
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Auto-discovered MQTT sensors and controllable actuators with live heartbeat timestamps
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
            {/* Search Input */}
            <div className="relative flex-1 sm:w-60">
              <label htmlFor={deviceSearchId} className="sr-only">
                Search discovered devices
              </label>
              <Search
                size={13}
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
              />
              <input
                id={deviceSearchId}
                type="text"
                value={deviceQuery}
                onChange={(e) => setDeviceQuery(e.target.value)}
                placeholder="Search name, ID, topic..."
                className="pio-input w-full pl-8 pr-7 py-1.5 text-xs"
              />
              {deviceQuery && (
                <button
                  type="button"
                  onClick={() => setDeviceQuery('')}
                  aria-label="Clear device search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-slate-500 hover:text-slate-200 transition-colors"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </div>

            {/* Type Filter Pills */}
            <div
              role="group"
              aria-label="Filter devices by type"
              className="inline-flex items-center p-0.5 rounded-xl bg-black/40 border border-white/[0.08]"
            >
              {(
                [
                  { id: 'all', label: `All (${deviceCounts.all})` },
                  { id: 'sensor', label: `Sensors (${deviceCounts.sensor})` },
                  { id: 'actuator', label: `Actuators (${deviceCounts.actuator})` },
                ] as const
              ).map((tab) => {
                const active = deviceFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setDeviceFilter(tab.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all ${
                      active
                        ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/30 shadow-sm'
                        : 'text-slate-400 hover:text-slate-200 border border-transparent'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {devicesError ? (
          <div role="alert" className="px-5 py-8 text-center space-y-2">
            <AlertTriangle size={20} className="mx-auto text-red-400" aria-hidden="true" />
            <p className="text-sm font-medium text-red-200">Failed to load discovered devices</p>
            <p className="text-xs text-red-300/80">{devicesError}</p>
          </div>
        ) : sensorList.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <Database size={22} className="mx-auto text-slate-600 mb-2" aria-hidden="true" />
            <p className="text-sm font-medium text-slate-300">No devices discovered yet</p>
            <p className="text-xs text-slate-500 mt-1">
              Sensors and actuators will appear here automatically once they publish over MQTT.
            </p>
          </div>
        ) : filteredDevices.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-sm font-medium text-slate-300">No devices match your filter</p>
            <p className="text-xs text-slate-500 mt-1">
              Try clearing the search query or switching device type filter.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto scrollbar-thin">
            <table className="w-full text-sm min-w-[700px]">
              <thead>
                <tr className="border-b border-white/[0.07] bg-black/20 text-[11px] uppercase tracking-[0.1em] text-slate-500">
                  <th className="text-left px-5 py-3 font-medium">ID</th>
                  <th className="text-left px-4 py-3 font-medium">Name</th>
                  <th className="text-left px-4 py-3 font-medium">Type</th>
                  <th className="text-left px-4 py-3 font-medium">MQTT Topic</th>
                  <th className="text-left px-4 py-3 font-medium">Last Reading</th>
                  <th className="text-left px-5 py-3 font-medium">Last Seen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {filteredDevices.map((s) => {
                  const readingRel = formatRelativeTime(s.last_reading, now);
                  const readingAbs = formatLocalDateTime(s.last_reading);
                  const seenRel = formatRelativeTime(s.last_seen, now);
                  const seenAbs = formatLocalDateTime(s.last_seen);
                  return (
                    <tr key={s.id} className="hover:bg-white/[0.025] transition-colors">
                      <td className="px-5 py-3 font-mono text-xs text-slate-300 whitespace-nowrap">
                        {s.id}
                      </td>
                      <td className="px-4 py-3 text-slate-100 font-medium whitespace-nowrap">
                        {s.name}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`pio-badge font-mono text-[10px] uppercase tracking-wider ${
                            s.type === 'sensor'
                              ? 'bg-cyan-500/[0.12] border-cyan-500/30 text-cyan-300'
                              : 'bg-amber-500/[0.12] border-amber-500/30 text-amber-300'
                          }`}
                        >
                          {s.type}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="font-mono text-xs text-slate-300 px-2 py-0.5 rounded-md bg-white/[0.03] border border-white/[0.06]">
                          {s.topic}
                        </span>
                      </td>
                      <td
                        className="px-4 py-3 font-mono text-xs text-slate-300 whitespace-nowrap"
                        title={readingAbs || undefined}
                      >
                        {readingRel || '—'}
                      </td>
                      <td
                        className="px-5 py-3 whitespace-nowrap"
                        title={seenAbs || undefined}
                      >
                        <div className="font-mono text-xs text-slate-300">{seenRel || '—'}</div>
                        {seenAbs && (
                          <div className="font-mono text-[10px] text-slate-500 mt-0.5">
                            {seenAbs}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
