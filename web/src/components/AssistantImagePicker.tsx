import { useEffect, useMemo, useState } from 'react';
import { X, Check, Loader2, ImageIcon } from 'lucide-react';
import { api } from '../hooks/useApi';

interface Props {
  initialGrowId?: string;
  onClose: () => void;
  onConfirm: (mediaIds: string[]) => void;
}

type Range = '24h' | '7d' | '30d' | 'all';

function rangeToFrom(range: Range): string | undefined {
  const now = Date.now();
  const day = 86400000;
  if (range === '24h') return new Date(now - day).toISOString();
  if (range === '7d') return new Date(now - 7 * day).toISOString();
  if (range === '30d') return new Date(now - 30 * day).toISOString();
  return undefined;
}

export function AssistantImagePicker({ initialGrowId, onClose, onConfirm }: Props) {
  const [growId, setGrowId] = useState<string>(initialGrowId || '');
  const [cameraId, setCameraId] = useState<string>('');
  const [source, setSource] = useState<string>('');
  const [range, setRange] = useState<Range>('7d');

  const [grows, setGrows] = useState<any[]>([]);
  const [cameras, setCameras] = useState<any[]>([]);
  const [media, setMedia] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    api.grows.list().then(setGrows).catch(() => setGrows([]));
    api.cameras.list().then(setCameras).catch(() => setCameras([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const params: Record<string, string> = { limit: '60' };
    if (growId) params.grow_id = growId;
    if (cameraId) params.camera_id = cameraId;
    if (source) params.source = source;
    const from = rangeToFrom(range);
    if (from) params.from = from;

    api.media
      .list(params)
      .then((rows) => {
        if (cancelled) return;
        setMedia(rows.filter((r: any) => r.mime_type?.startsWith('image/')));
      })
      .catch(() => !cancelled && setMedia([]))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [growId, cameraId, source, range]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const confirm = () => {
    onConfirm(Array.from(selected));
  };

  const selectionLabel = useMemo(() => {
    const n = selected.size;
    if (n === 0) return 'Select images';
    return `Attach ${n} image${n === 1 ? '' : 's'}`;
  }, [selected]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div
        className="bg-gray-950 border border-gray-800 rounded-xl w-full max-w-5xl max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 h-14 border-b border-gray-800">
          <div className="flex items-center gap-2">
            <ImageIcon size={16} className="text-purple-400" />
            <h2 className="text-sm font-semibold text-gray-100">Attach captured images</h2>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-md text-gray-400 hover:text-gray-200 hover:bg-gray-900">
            <X size={16} />
          </button>
        </div>

        <div className="px-5 py-3 border-b border-gray-800 grid grid-cols-2 sm:grid-cols-4 gap-3">
          <label className="text-xs text-gray-400">
            Grow
            <select
              value={growId}
              onChange={(e) => setGrowId(e.target.value)}
              className="mt-1 w-full bg-gray-900 border border-gray-800 rounded-md px-2 py-1.5 text-sm text-gray-200"
            >
              <option value="">All grows</option>
              {grows.map((g: any) => (
                <option key={g.id} value={g.id}>{g.name}</option>
              ))}
            </select>
          </label>
          <label className="text-xs text-gray-400">
            Camera
            <select
              value={cameraId}
              onChange={(e) => setCameraId(e.target.value)}
              className="mt-1 w-full bg-gray-900 border border-gray-800 rounded-md px-2 py-1.5 text-sm text-gray-200"
            >
              <option value="">All cameras</option>
              {cameras.map((c: any) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          <label className="text-xs text-gray-400">
            Source
            <select
              value={source}
              onChange={(e) => setSource(e.target.value)}
              className="mt-1 w-full bg-gray-900 border border-gray-800 rounded-md px-2 py-1.5 text-sm text-gray-200"
            >
              <option value="">Any</option>
              <option value="auto_capture">Auto capture</option>
              <option value="manual">Manual</option>
              <option value="upload">Upload</option>
            </select>
          </label>
          <label className="text-xs text-gray-400">
            Time range
            <select
              value={range}
              onChange={(e) => setRange(e.target.value as Range)}
              className="mt-1 w-full bg-gray-900 border border-gray-800 rounded-md px-2 py-1.5 text-sm text-gray-200"
            >
              <option value="24h">Last 24h</option>
              <option value="7d">Last 7 days</option>
              <option value="30d">Last 30 days</option>
              <option value="all">All time</option>
            </select>
          </label>
        </div>

        <div className="flex-1 overflow-auto px-5 py-4">
          {loading ? (
            <div className="flex items-center justify-center py-16 text-gray-500">
              <Loader2 size={16} className="animate-spin mr-2" /> Loading...
            </div>
          ) : media.length === 0 ? (
            <div className="text-center py-16 text-gray-500">
              <ImageIcon size={24} className="mx-auto mb-2 text-gray-700" />
              <p className="text-sm">No images match these filters</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
              {media.map((m: any) => {
                const isSelected = selected.has(m.id);
                return (
                  <button
                    key={m.id}
                    onClick={() => toggle(m.id)}
                    className={`group relative aspect-square rounded-lg overflow-hidden bg-gray-900 border-2 transition-colors ${
                      isSelected ? 'border-purple-500' : 'border-transparent hover:border-gray-700'
                    }`}
                  >
                    <img
                      src={api.media.fileUrl(m.id)}
                      alt={m.original_name}
                      loading="lazy"
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent px-2 py-1 text-[10px] text-gray-300 truncate text-left">
                      {m.captured_at}
                    </div>
                    {isSelected && (
                      <div className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-purple-600 flex items-center justify-center">
                        <Check size={14} className="text-white" />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between px-5 h-14 border-t border-gray-800">
          <span className="text-xs text-gray-500">{selected.size} selected / {media.length} shown</span>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="px-3 py-1.5 text-sm text-gray-300 hover:text-gray-100"
            >
              Cancel
            </button>
            <button
              onClick={confirm}
              disabled={selected.size === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-purple-600 hover:bg-purple-500 disabled:bg-purple-900 disabled:opacity-60 text-white text-sm font-medium transition-colors"
            >
              <Check size={14} /> {selectionLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
