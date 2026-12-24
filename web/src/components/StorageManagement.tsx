import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Database, HardDrive, Loader2, RefreshCw, Save, Trash2 } from 'lucide-react';
import { DataPolicy, PruneResult, storageApi, StorageStatus } from '../hooks/useStorageApi';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const power = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** power).toFixed(power === 0 ? 0 : 1)} ${units[power]}`;
}

function NumberField({ label, value, min, max, onChange }: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="space-y-1">
      <span className="text-xs text-gray-500">{label}</span>
      <input type="number" min={min} max={max} value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-gray-200" />
    </label>
  );
}

export function StorageManagement() {
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [policy, setPolicy] = useState<DataPolicy | null>(null);
  const [olderThanDays, setOlderThanDays] = useState(30);
  const [includeTelemetry, setIncludeTelemetry] = useState(true);
  const [includeMedia, setIncludeMedia] = useState(false);
  const [preview, setPreview] = useState<PruneResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [nextStatus, nextPolicy] = await Promise.all([storageApi.status(), storageApi.policy()]);
      setStatus(nextStatus);
      setPolicy(nextPolicy);
      setOlderThanDays(nextPolicy.telemetry_retention_days);
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const savePolicy = async () => {
    if (!policy) return;
    setBusy('save');
    try {
      setPolicy(await storageApi.updatePolicy(policy));
      setMessage({ error: false, text: 'Storage policy saved.' });
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const request = {
    older_than_days: olderThanDays,
    telemetry: includeTelemetry,
    media: includeMedia,
    preserve_active_grow_media: policy?.preserve_active_grow_media ?? true,
  };

  const previewPrune = async () => {
    setBusy('preview');
    try {
      setPreview(await storageApi.prune({ ...request, dry_run: true }));
      setMessage(null);
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const executePrune = async () => {
    if (!preview || !window.confirm(
      `Delete ${preview.telemetry_rows.toLocaleString()} telemetry rows and ${preview.media_rows.toLocaleString()} media objects?`,
    )) return;
    setBusy('prune');
    try {
      const result = await storageApi.prune({ ...request, dry_run: false, confirm: 'PRUNE' });
      setPreview(null);
      setMessage({
        error: Boolean(result.media_failures?.length),
        text: `Deleted ${result.telemetry_rows.toLocaleString()} telemetry rows and ${result.media_rows.toLocaleString()} media objects.`,
      });
      await refresh();
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const compact = async () => {
    if (!window.confirm('Compact SQLite now? This may briefly block writes.')) return;
    setBusy('compact');
    try {
      const result = await storageApi.compact();
      setMessage({ error: false, text: `Compaction reclaimed ${formatBytes(result.reclaimed_bytes)}.` });
      await refresh();
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  if (loading && !status) {
    return <div className="flex items-center gap-2 text-sm text-gray-500">
      <Loader2 size={16} className="animate-spin" /> Loading storage status…
    </div>;
  }

  const usageColor = status?.filesystem.level === 'critical'
    ? 'text-red-400'
    : status?.filesystem.level === 'warning' ? 'text-amber-400' : 'text-emerald-400';

  return (
    <div className="space-y-4">
      {message && <div className={`rounded-lg border px-3 py-2 text-sm ${
        message.error
          ? 'border-red-800 bg-red-950/40 text-red-300'
          : 'border-emerald-800 bg-emerald-950/40 text-emerald-300'
      }`}>{message.text}</div>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-gray-800 bg-gray-900/60 p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2"><HardDrive size={16} className="text-emerald-500" />
              <h3 className="text-sm font-medium text-gray-200">Disk usage</h3></div>
            <button onClick={() => void refresh()} className="text-gray-500 hover:text-gray-300">
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
          {status && <div className="space-y-3 text-sm">
            <div className="flex items-end justify-between">
              <span className={`text-2xl font-semibold ${usageColor}`}>{status.filesystem.used_percent}%</span>
              <span className="text-xs text-gray-500">{formatBytes(status.filesystem.free_bytes)} free</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-gray-800">
              <div className={status.filesystem.level === 'critical' ? 'h-full bg-red-500' :
                status.filesystem.level === 'warning' ? 'h-full bg-amber-500' : 'h-full bg-emerald-500'}
                style={{ width: `${Math.min(status.filesystem.used_percent, 100)}%` }} />
            </div>
            <div className="flex justify-between text-xs text-gray-500">
              <span>{formatBytes(status.filesystem.used_bytes)} used</span>
              <span>{formatBytes(status.filesystem.total_bytes)} total</span>
            </div>
          </div>}
        </div>

        <div className="rounded-xl border border-gray-800 bg-gray-900/60 p-4">
          <div className="mb-3 flex items-center gap-2"><Database size={16} className="text-emerald-500" />
            <h3 className="text-sm font-medium text-gray-200">Data footprint</h3></div>
          {status && <div className="space-y-2 text-sm">
            <div className="flex justify-between"><span className="text-gray-500">SQLite</span><span>{formatBytes(status.database.main_bytes)}</span></div>
            <div className="flex justify-between"><span className="text-gray-500">WAL</span><span>{formatBytes(status.database.wal_bytes)}</span></div>
            <div className="flex justify-between"><span className="text-gray-500">Media</span><span>{status.media.count.toLocaleString()} · {formatBytes(status.media.bytes)}</span></div>
            <div className="flex justify-between"><span className="text-gray-500">Telemetry high-water</span><span>{status.database.telemetry_high_water.toLocaleString()}</span></div>
          </div>}
        </div>

        <div className="rounded-xl border border-gray-800 bg-gray-900/60 p-4">
          <div className="mb-3 flex items-center gap-2"><AlertTriangle size={16} className="text-amber-400" />
            <h3 className="text-sm font-medium text-gray-200">Disk alerts</h3></div>
          {policy && <div className="grid grid-cols-2 gap-3">
            <NumberField label="Warning %" value={policy.disk_warning_percent} min={50} max={95}
              onChange={(value) => setPolicy({ ...policy, disk_warning_percent: value })} />
            <NumberField label="Critical %" value={policy.disk_critical_percent} min={51} max={99}
              onChange={(value) => setPolicy({ ...policy, disk_critical_percent: value })} />
          </div>}
        </div>
      </div>

      {policy && <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-gray-800 bg-gray-900/60 p-4">
          <h3 className="mb-3 text-sm font-medium text-gray-200">Retention policy</h3>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Telemetry days" value={policy.telemetry_retention_days} min={1} max={3650}
              onChange={(value) => setPolicy({ ...policy, telemetry_retention_days: value })} />
            <NumberField label="Media days" value={policy.media_retention_days} min={1} max={3650}
              onChange={(value) => setPolicy({ ...policy, media_retention_days: value })} />
          </div>
          <label className="mt-3 flex items-center gap-2 text-sm text-gray-400">
            <input type="checkbox" checked={policy.auto_prune_enabled}
              onChange={(event) => setPolicy({ ...policy, auto_prune_enabled: event.target.checked })} />
            Run retention pruning daily
          </label>
          <label className="mt-2 flex items-center gap-2 text-sm text-gray-400">
            <input type="checkbox" checked={policy.preserve_active_grow_media}
              onChange={(event) => setPolicy({ ...policy, preserve_active_grow_media: event.target.checked })} />
            Preserve media linked to active grows
          </label>
          <button onClick={() => void savePolicy()} disabled={busy !== null}
            className="mt-4 flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-sm text-white disabled:opacity-50">
            {busy === 'save' ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save policy
          </button>
        </div>

        <div className="rounded-xl border border-gray-800 bg-gray-900/60 p-4">
          <h3 className="mb-3 text-sm font-medium text-gray-200">Prune data now</h3>
          <NumberField label="Delete data older than days" value={olderThanDays} min={1} max={3650}
            onChange={(value) => { setOlderThanDays(value); setPreview(null); }} />
          <div className="mt-3 flex gap-4 text-sm text-gray-400">
            <label className="flex items-center gap-2"><input type="checkbox" checked={includeTelemetry}
              onChange={(event) => { setIncludeTelemetry(event.target.checked); setPreview(null); }} /> Telemetry</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={includeMedia}
              onChange={(event) => { setIncludeMedia(event.target.checked); setPreview(null); }} /> Media</label>
          </div>
          {preview && <div className="mt-3 rounded-lg border border-gray-700 bg-gray-950/60 p-3 text-sm">
            <div>{preview.telemetry_rows.toLocaleString()} telemetry rows</div>
            <div>{preview.media_rows.toLocaleString()} media objects ({formatBytes(preview.media_bytes)})</div>
            <div className="mt-1 text-xs text-gray-500">Before {preview.cutoff} UTC</div>
          </div>}
          <div className="mt-4 flex flex-wrap gap-2">
            <button onClick={() => void previewPrune()} disabled={busy !== null}
              className="rounded-lg border border-gray-700 px-3 py-2 text-sm text-gray-300 disabled:opacity-50">
              {busy === 'preview' ? 'Checking…' : 'Preview'}
            </button>
            <button onClick={() => void executePrune()} disabled={!preview || busy !== null}
              className="flex items-center gap-2 rounded-lg bg-red-700 px-3 py-2 text-sm text-white disabled:opacity-40">
              {busy === 'prune' ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />} Delete preview
            </button>
            <button onClick={() => void compact()} disabled={busy !== null}
              className="rounded-lg border border-gray-700 px-3 py-2 text-sm text-gray-300 disabled:opacity-50">
              {busy === 'compact' ? 'Compacting…' : 'Compact SQLite'}
            </button>
          </div>
        </div>
      </div>}
    </div>
  );
}
