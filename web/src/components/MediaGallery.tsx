import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { api } from '../hooks/useApi';
import type { Media, AiConversation, AiMessage as ApiAiMessage } from '../types';
import { Modal } from './Modal';
import { useConfirm } from './ConfirmDialog';
import { toast } from '../stores/toastStore';
import { formatBytes } from '../utils/format';
import { formatLocalDateTime } from '../utils/time';
import {
  Upload,
  Image as ImageIcon,
  Film,
  File,
  X,
  Sparkles,
  Send,
  Loader2,
  History,
  Trash2,
  AlertTriangle,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Camera,
  CloudUpload,
} from 'lucide-react';

const ALLOWED_MEDIA_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm';
const ALLOWED_MEDIA_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
]);

type GalleryFilter = 'all' | 'images' | 'videos' | 'auto_capture' | 'upload';

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

interface Props {
  growId?: string;
  timepointId?: string;
}

interface PanelMessage {
  role: 'user' | 'assistant';
  text: string;
  model?: string | null;
  duration_ms?: number | null;
}

function AiPanel({ media, onClose }: { media: Media; onClose: () => void }) {
  const [messages, setMessages] = useState<PanelMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [aiAvailable, setAiAvailable] = useState<boolean | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeMediaIdRef = useRef<string>(media.id);
  const activeLoadTokenRef = useRef(0);

  useEffect(() => {
    activeMediaIdRef.current = media.id;
    activeLoadTokenRef.current += 1;

    // Immediately reset state whenever the selected image changes.
    setConversationId(null);
    setConversations([]);
    setMessages([]);
    setShowHistory(false);
    setError(null);
    setLoading(false);
    setAiAvailable(null);

    const controller = new AbortController();
    let cancelled = false;

    const init = async () => {
      try {
        const status = await api.ai.status(controller.signal);
        if (cancelled) return;
        const available = Boolean(status.configured && status.connected);
        setAiAvailable(available);

        if (!available) return;

        const convList = await api.ai.conversations({ media_id: media.id }, controller.signal);
        if (cancelled) return;
        setConversations(convList);

        if (convList.length > 0) {
          const detail = await api.ai.conversation(convList[0].id, controller.signal);
          if (cancelled) return;
          setConversationId(convList[0].id);
          setMessages(
            (detail.messages || []).map((m: ApiAiMessage) => ({
              role: m.role,
              text: m.content,
              model: m.model,
              duration_ms: m.duration_ms,
            })),
          );
        }
      } catch (err) {
        if (cancelled || isAbortError(err)) return;
        setAiAvailable(false);
        setError(getErrorMessage(err, 'Failed to load AI assistant.'));
      }
    };

    void init();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [media.id]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  const loadConversation = async (id: string) => {
    const token = ++activeLoadTokenRef.current;
    const expectedMediaId = media.id;
    setError(null);
    try {
      const c = await api.ai.conversation(id);
      if (activeMediaIdRef.current !== expectedMediaId || activeLoadTokenRef.current !== token) return;
      setConversationId(id);
      setMessages(
        (c.messages || []).map((m: ApiAiMessage) => ({
          role: m.role,
          text: m.content,
          model: m.model,
          duration_ms: m.duration_ms,
        })),
      );
      setShowHistory(false);
    } catch (err) {
      if (activeMediaIdRef.current !== expectedMediaId) return;
      setError(getErrorMessage(err, 'Failed to load conversation history.'));
    }
  };

  const startNew = () => {
    activeLoadTokenRef.current += 1;
    setConversationId(null);
    setMessages([]);
    setShowHistory(false);
    setError(null);
  };

  const send = async () => {
    const prompt = input.trim();
    if (!prompt || loading) return;
    const expectedMediaId = media.id;
    const currentConvId = conversationId;

    setInput('');
    setError(null);
    setMessages((prev) => [...prev, { role: 'user', text: prompt }]);
    setLoading(true);
    try {
      const res = await api.ai.analyze(expectedMediaId, prompt, undefined, currentConvId || undefined);
      if (activeMediaIdRef.current !== expectedMediaId) return;
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', text: res.response, model: res.model, duration_ms: res.duration_ms },
      ]);
      if (res.conversation_id) {
        setConversationId(res.conversation_id);
        api.ai
          .conversations({ media_id: expectedMediaId })
          .then((list) => {
            if (activeMediaIdRef.current === expectedMediaId) {
              setConversations(list);
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      if (activeMediaIdRef.current !== expectedMediaId) return;
      const errMsg = getErrorMessage(err, 'AI analysis failed.');
      setError(errMsg);
      setMessages((prev) => [...prev, { role: 'assistant', text: `Error: ${errMsg}` }]);
    } finally {
      if (activeMediaIdRef.current === expectedMediaId) {
        setLoading(false);
      }
    }
  };

  if (aiAvailable === null) {
    return (
      <div className="flex items-center justify-center p-8 text-slate-400 text-xs gap-2">
        <Loader2 size={15} className="animate-spin text-violet-400" aria-hidden="true" />
        <span>Checking AI vision availability...</span>
      </div>
    );
  }

  if (!aiAvailable) {
    return (
      <div className="p-6 text-center space-y-2.5">
        <div className="w-10 h-10 rounded-xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mx-auto">
          <Sparkles size={18} className="text-slate-500" aria-hidden="true" />
        </div>
        <p className="text-sm font-medium text-slate-300">AI Inference Offline</p>
        {error && <p className="text-xs text-red-300">{error}</p>}
        <p className="text-xs text-slate-500 leading-relaxed">
          Configure{' '}
          <code className="bg-white/[0.06] px-1.5 py-0.5 rounded text-slate-300">AI_BASE_URL</code>{' '}
          (or{' '}
          <code className="bg-white/[0.06] px-1.5 py-0.5 rounded text-slate-300">OLLAMA_HOST</code>
          ) in{' '}
          <code className="bg-white/[0.06] px-1.5 py-0.5 rounded text-slate-300">.env</code> to
          analyze plant imagery.
        </p>
        <button
          type="button"
          onClick={onClose}
          className="pio-btn-secondary mt-2 px-3 py-1.5 rounded-xl text-xs font-medium"
        >
          Close Panel
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.07] bg-white/[0.02]">
        <div className="flex items-center gap-2 text-xs font-semibold text-violet-200">
          <Sparkles size={13} className="text-violet-400" aria-hidden="true" />
          <span>AI Vision Analysis</span>
        </div>
        <div className="flex items-center gap-1">
          {conversations.length > 0 && (
            <button
              type="button"
              onClick={() => setShowHistory((open) => !open)}
              aria-label="Toggle chat history"
              aria-expanded={showHistory}
              className={`p-1.5 rounded-lg transition-colors ${
                showHistory
                  ? 'bg-violet-500/20 text-violet-200'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.06]'
              }`}
              title="Chat history"
            >
              <History size={13} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close AI panel"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-white/[0.06] transition-colors"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="px-4 py-2 bg-red-950/50 border-b border-red-500/30 text-xs text-red-200"
        >
          {error}
        </div>
      )}

      {showHistory && (
        <div className="border-b border-white/[0.07] bg-black/30 max-h-36 overflow-y-auto scrollbar-thin">
          <button
            type="button"
            onClick={startNew}
            className="w-full text-left px-4 py-2 text-xs font-medium text-emerald-300 hover:bg-white/[0.04] transition-colors"
          >
            + New analysis thread
          </button>
          {conversations.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => void loadConversation(c.id)}
              className={`w-full text-left px-4 py-2 text-xs truncate hover:bg-white/[0.04] transition-colors ${
                c.id === conversationId ? 'text-slate-100 bg-white/[0.06]' : 'text-slate-400'
              }`}
            >
              {c.title}{' '}
              {c.message_count != null && (
                <span className="text-slate-500 font-mono">· {c.message_count}</span>
              )}
            </button>
          ))}
        </div>
      )}

      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto p-4 space-y-3 min-h-0 scrollbar-thin overscroll-contain"
      >
        {messages.length === 0 && (
          <div className="text-center py-6 space-y-3">
            <div className="w-10 h-10 rounded-xl bg-violet-500/15 border border-violet-500/25 flex items-center justify-center mx-auto">
              <Sparkles size={18} className="text-violet-300" aria-hidden="true" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-300">Inspect this frame with Vision AI</p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Ask about leaf turgor, chlorosis, pests, or root zone morphology.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5 justify-center pt-1">
              {[
                'Does this plant look healthy?',
                'What deficiencies do you see?',
                'Describe canopy & leaf condition',
              ].map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setInput(q)}
                  className="text-[11px] px-2.5 py-1 rounded-full bg-white/[0.05] border border-white/[0.09] text-slate-300 hover:bg-violet-500/15 hover:border-violet-400/35 hover:text-violet-200 transition-colors"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`text-xs sm:text-sm ${m.role === 'user' ? 'text-right' : ''}`}>
            <div
              className={`inline-block max-w-full rounded-xl px-3.5 py-2.5 text-left border ${
                m.role === 'user'
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-50'
                  : 'bg-white/[0.04] border-white/[0.08] text-slate-200'
              }`}
            >
              <p className="whitespace-pre-wrap break-words leading-relaxed">{m.text}</p>
              {m.model && (
                <p className="text-[10px] font-mono text-slate-500 mt-1.5">
                  {m.model} · {((m.duration_ms || 0) / 1000).toFixed(1)}s
                </p>
              )}
            </div>
          </div>
        ))}
        {loading && (
          <div className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-violet-500/10 border border-violet-500/20 text-xs text-violet-200">
            <Loader2 size={13} className="animate-spin" aria-hidden="true" />
            Analyzing image...
          </div>
        )}
      </div>

      <div className="p-3 border-t border-white/[0.07] bg-black/25">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            aria-label="Ask AI about this image"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about this image..."
            className="pio-input flex-1 px-3 py-2 text-xs sm:text-sm"
            disabled={loading}
          />
          <button
            type="submit"
            aria-label="Send message"
            disabled={loading || !input.trim()}
            className="pio-btn-primary px-3 py-2 rounded-xl inline-flex items-center justify-center shrink-0"
          >
            <Send size={14} aria-hidden="true" />
          </button>
        </form>
      </div>
    </div>
  );
}

export function MediaGallery({ growId, timepointId }: Props) {
  const { confirm, dialog } = useConfirm();
  const [media, setMedia] = useState<Media[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [filter, setFilter] = useState<GalleryFilter>('all');
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Media | null>(null);
  const [showAi, setShowAi] = useState(false);

  const mountedRef = useRef(true);
  const confirmingDeleteRef = useRef(false);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const params: Record<string, string> = {};
      if (growId) params.grow_id = growId;
      if (timepointId) params.timepoint_id = timepointId;
      const list = await api.media.list(params, signal);
      if (signal?.aborted || !mountedRef.current) return;
      setMedia(list);
    } catch (err) {
      if (signal?.aborted || isAbortError(err) || !mountedRef.current) return;
      setError(getErrorMessage(err, 'Failed to load media files.'));
    } finally {
      if (!signal?.aborted && mountedRef.current) {
        setLoading(false);
      }
    }
  }, [growId, timepointId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => {
      controller.abort();
    };
  }, [load]);

  const counts = useMemo(() => {
    let images = 0;
    let videos = 0;
    let autoCapture = 0;
    let uploads = 0;
    let totalBytes = 0;
    for (const m of media) {
      totalBytes += m.size || 0;
      if (m.mime_type.startsWith('image/')) images += 1;
      if (m.mime_type.startsWith('video/')) videos += 1;
      if (m.source === 'auto_capture') autoCapture += 1;
      if (m.source === 'upload' || m.source === 'manual') uploads += 1;
    }
    return { all: media.length, images, videos, auto_capture: autoCapture, upload: uploads, totalBytes };
  }, [media]);

  const filteredMedia = useMemo(() => {
    switch (filter) {
      case 'images':
        return media.filter((m) => m.mime_type.startsWith('image/'));
      case 'videos':
        return media.filter((m) => m.mime_type.startsWith('video/'));
      case 'auto_capture':
        return media.filter((m) => m.source === 'auto_capture');
      case 'upload':
        return media.filter((m) => m.source === 'upload' || m.source === 'manual');
      default:
        return media;
    }
  }, [media, filter]);

  const previewIndex = useMemo(() => {
    if (!preview) return -1;
    return filteredMedia.findIndex((m) => m.id === preview.id);
  }, [filteredMedia, preview]);

  const uploadFiles = async (incoming: FileList | File[]) => {
    const allFiles = Array.from(incoming);
    if (allFiles.length === 0 || uploading) return;

    const acceptedFiles = allFiles.filter((file) => ALLOWED_MEDIA_TYPES.has(file.type));
    const rejectedCount = allFiles.length - acceptedFiles.length;

    if (acceptedFiles.length === 0) {
      const msg = 'Unsupported file type. Upload JPEG, PNG, WebP, GIF, MP4, or WebM files.';
      setError(msg);
      toast.error('Unsupported file type', msg);
      return;
    }

    setUploading(true);
    if (rejectedCount > 0) {
      const warn = `Skipped ${rejectedCount} unsupported file${rejectedCount !== 1 ? 's' : ''}. Allowed: JPEG, PNG, WebP, GIF, MP4, WebM.`;
      setError(warn);
      toast.warning('Some files skipped', warn);
    } else {
      setError(null);
    }

    try {
      const meta: Record<string, string | undefined> = {};
      if (growId) meta.grow_id = growId;
      if (timepointId) meta.timepoint_id = timepointId;
      const uploaded = await api.media.upload(acceptedFiles, meta);
      toast.success(
        'Upload complete',
        `Added ${uploaded.length} file${uploaded.length === 1 ? '' : 's'} to gallery.`,
      );
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, 'Upload failed.');
      setError(msg);
      toast.error('Upload failed', msg);
    } finally {
      if (mountedRef.current) {
        setUploading(false);
      }
    }
  };

  const handleUploadInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    try {
      if (files && files.length > 0) {
        await uploadFiles(files);
      }
    } finally {
      e.target.value = '';
    }
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setDragActive(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void uploadFiles(e.dataTransfer.files);
    }
  };

  const handleDelete = async (item: Media) => {
    if (deleting) return;
    confirmingDeleteRef.current = true;
    let accepted = false;
    try {
      accepted = await confirm({
        title: `Delete "${item.original_name}"?`,
        description: 'This permanently removes the file from storage and cannot be undone.',
        confirmLabel: 'Delete File',
        variant: 'danger',
      });
    } finally {
      confirmingDeleteRef.current = false;
    }
    if (!accepted) return;

    setDeleting(true);
    setError(null);
    try {
      await api.media.delete(item.id);
      if (preview?.id === item.id) {
        setPreview(null);
        setShowAi(false);
      }
      toast.success('File deleted', `Removed "${item.original_name}".`);
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, `Failed to delete "${item.original_name}".`);
      setError(msg);
      toast.error('Delete failed', msg);
    } finally {
      if (mountedRef.current) {
        setDeleting(false);
      }
    }
  };

  const getIcon = (mime: string) => {
    if (mime.startsWith('image/')) return ImageIcon;
    if (mime.startsWith('video/')) return Film;
    return File;
  };

  const sourceLabel = (source: string) => {
    if (source === 'auto_capture') return 'Auto';
    if (source === 'upload') return 'Upload';
    return 'Manual';
  };

  const closeLightbox = () => {
    if (deleting || confirmingDeleteRef.current) return;
    setPreview(null);
    setShowAi(false);
  };

  const stepPreview = (delta: -1 | 1) => {
    if (previewIndex < 0 || filteredMedia.length < 2) return;
    const nextIdx = (previewIndex + delta + filteredMedia.length) % filteredMedia.length;
    const nextItem = filteredMedia[nextIdx];
    setPreview(nextItem);
    if (!nextItem.mime_type.startsWith('image/')) {
      setShowAi(false);
    }
  };

  const filterPills: { key: GalleryFilter; label: string; count: number }[] = [
    { key: 'all', label: 'All', count: counts.all },
    { key: 'images', label: 'Photos', count: counts.images },
    { key: 'videos', label: 'Videos', count: counts.videos },
    { key: 'auto_capture', label: 'Auto-Capture', count: counts.auto_capture },
    { key: 'upload', label: 'Uploads', count: counts.upload },
  ];

  return (
    <div
      className="relative space-y-4"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {dialog}

      {/* Sleek Glass Filter Toolbar */}
      <div className="pio-card p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div
            role="group"
            aria-label="Filter media files"
            className="pio-panel p-1 inline-flex flex-wrap items-center gap-1"
          >
            {filterPills.map((pill) => {
              const active = filter === pill.key;
              return (
                <button
                  key={pill.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(pill.key)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                    active
                      ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/35'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04] border border-transparent'
                  }`}
                >
                  <span>{pill.label}</span>
                  <span className="font-mono text-[10px] opacity-75">{pill.count}</span>
                </button>
              );
            })}
          </div>

          <span className="hidden sm:inline-flex pio-badge bg-white/[0.04] border-white/[0.08] text-slate-400 font-mono text-[11px]">
            {counts.all} {counts.all === 1 ? 'file' : 'files'}
            {counts.totalBytes > 0 ? ` · ${formatBytes(counts.totalBytes)}` : ''}
          </span>
        </div>

        <label
          className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs sm:text-sm font-medium transition-all ${
            uploading
              ? 'bg-white/[0.06] text-slate-400 border border-white/[0.08] cursor-not-allowed'
              : 'pio-btn-primary cursor-pointer'
          }`}
        >
          {uploading ? (
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          ) : (
            <Upload size={14} aria-hidden="true" />
          )}
          {uploading ? 'Uploading...' : 'Upload Media'}
          <input
            type="file"
            multiple
            className="hidden"
            onChange={(e) => void handleUploadInput(e)}
            accept={ALLOWED_MEDIA_ACCEPT}
            disabled={uploading}
          />
        </label>
      </div>

      {/* Inline error banner */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-950/40 backdrop-blur-md px-4 py-3 text-sm text-red-200"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle size={15} className="shrink-0 text-red-400" aria-hidden="true" />
            <span className="break-words">{error}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void load()}
              className="pio-btn-danger inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs"
            >
              <RefreshCw size={11} aria-hidden="true" /> Retry
            </button>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss error"
              className="p-1 rounded-lg opacity-70 hover:opacity-100 hover:bg-white/[0.06]"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Glowing Drag-and-Drop Overlay */}
      {dragActive && (
        <div className="pointer-events-none absolute inset-0 z-20 rounded-2xl border-2 border-dashed border-emerald-400/80 bg-[#050910]/85 backdrop-blur-md flex flex-col items-center justify-center gap-3 p-6 shadow-[inset_0_0_60px_rgba(16,185,129,0.22)]">
          <div className="w-14 h-14 rounded-2xl bg-emerald-500/20 border border-emerald-400/50 flex items-center justify-center shadow-[0_0_30px_rgba(16,185,129,0.4)]">
            <CloudUpload size={26} className="text-emerald-300" aria-hidden="true" />
          </div>
          <p className="text-base font-semibold text-emerald-200">Drop files to upload to darkroom</p>
          <p className="text-xs text-slate-400">Supports JPEG, PNG, WebP, GIF, MP4, and WebM</p>
        </div>
      )}

      {/* Grid Skeleton / Empty / Darkroom Media Grid */}
      {loading && media.length === 0 ? (
        <div
          aria-label="Loading media gallery"
          className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3"
        >
          {Array.from({ length: 10 }).map((_, idx) => (
            <div
              key={idx}
              className="aspect-square rounded-2xl overflow-hidden border border-white/[0.06] bg-[#0b121c]/70 relative"
            >
              <div className="w-full h-full pio-shimmer" />
              <div className="absolute inset-x-3 bottom-3 space-y-1.5">
                <div className="h-2.5 w-2/3 rounded pio-shimmer" />
                <div className="h-2 w-1/3 rounded pio-shimmer" />
              </div>
            </div>
          ))}
        </div>
      ) : media.length === 0 ? (
        <div
          className={`pio-card flex flex-col items-center justify-center py-16 px-6 text-center border-2 border-dashed transition-all ${
            dragActive
              ? 'border-emerald-400 bg-emerald-950/25 shadow-[0_0_36px_-8px_rgba(16,185,129,0.45)]'
              : 'border-white/[0.1]'
          }`}
        >
          <div className="w-14 h-14 rounded-2xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mb-4">
            <ImageIcon className="w-7 h-7 text-slate-500" aria-hidden="true" />
          </div>
          <p className="text-sm font-semibold text-slate-200">
            {dragActive ? 'Release to upload media' : 'Darkroom gallery is empty'}
          </p>
          <p className="text-xs text-slate-400 mt-1 max-w-sm">
            Drag and drop images or videos anywhere here, or click Upload Media above to attach snapshots.
          </p>
        </div>
      ) : filteredMedia.length === 0 ? (
        <div className="pio-card py-12 px-6 text-center space-y-3">
          <p className="text-sm text-slate-400">No files match the current filter.</p>
          <button
            type="button"
            onClick={() => setFilter('all')}
            className="pio-btn-secondary px-3.5 py-1.5 rounded-xl text-xs font-medium"
          >
            Show all {counts.all} files
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
          {filteredMedia.map((m) => {
            const Icon = getIcon(m.mime_type);
            const isAuto = m.source === 'auto_capture';

            return (
              <button
                key={m.id}
                type="button"
                aria-label={`Preview ${m.original_name}`}
                onClick={() => {
                  setPreview(m);
                  setShowAi(false);
                }}
                className="group relative aspect-square rounded-2xl overflow-hidden bg-[#070c14] border border-white/[0.08] hover:border-emerald-400/45 shadow-[0_8px_24px_rgba(0,0,0,0.35)] hover:shadow-[0_14px_34px_rgba(0,0,0,0.5),0_0_24px_-8px_rgba(16,185,129,0.28)] transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
              >
                {m.mime_type.startsWith('image/') ? (
                  <img
                    src={api.media.fileUrl(m.id)}
                    alt={m.original_name}
                    className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                    loading="lazy"
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center h-full gap-2 px-3 bg-gradient-to-br from-[#0b121c] to-[#050910]">
                    <div className="w-11 h-11 rounded-xl bg-white/[0.05] border border-white/[0.09] flex items-center justify-center group-hover:scale-105 transition-transform">
                      <Icon size={22} className="text-cyan-400/80" aria-hidden="true" />
                    </div>
                    <span className="text-[11px] text-slate-300 truncate max-w-full">
                      {m.original_name}
                    </span>
                  </div>
                )}

                {/* Top source badge */}
                <div className="absolute top-2 right-2">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium backdrop-blur-md border ${
                      isAuto
                        ? 'bg-cyan-500/25 border-cyan-400/40 text-cyan-100'
                        : 'bg-black/60 border-white/15 text-slate-200'
                    }`}
                  >
                    {isAuto && <Camera size={9} aria-hidden="true" />}
                    {sourceLabel(m.source)}
                  </span>
                </div>

                {/* Subtle bottom gradient metadata caption */}
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-2.5 pt-6 pb-2 text-left">
                  <span className="text-[10px] font-mono text-slate-100 truncate block">
                    {formatLocalDateTime(m.captured_at)}
                  </span>
                  <div className="flex items-center justify-between gap-1 mt-0.5">
                    <span className="text-[10px] font-mono text-slate-400">
                      {formatBytes(m.size)}
                    </span>
                    {m.mime_type.startsWith('image/') && (
                      <span className="inline-flex items-center gap-0.5 text-[10px] text-violet-300 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity">
                        <Sparkles size={9} aria-hidden="true" /> AI
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Upgraded Darkroom Lightbox Modal with Side-by-Side AI Vision Panel */}
      <Modal
        open={preview !== null}
        title={preview?.original_name ?? 'Media Preview'}
        description={
          preview
            ? `${formatBytes(preview.size)} · ${formatLocalDateTime(preview.captured_at)}${
                preview.width && preview.height ? ` · ${preview.width}×${preview.height}` : ''
              }${preview.source === 'auto_capture' ? ' · Auto-captured' : ''}`
            : undefined
        }
        onClose={closeLightbox}
        maxWidthClass="max-w-6xl"
      >
        {preview && (
          <div className={`flex ${showAi ? 'flex-col lg:flex-row' : 'flex-col'} gap-4`}>
            {/* Darkroom Image / Video Stage */}
            <div className={`flex flex-col ${showAi ? 'lg:flex-1 min-w-0' : 'w-full'} min-h-0`}>
              <div className="pio-panel relative rounded-2xl overflow-hidden bg-[#04070d] flex items-center justify-center p-2 sm:p-3 min-h-[260px]">
                {preview.mime_type.startsWith('image/') ? (
                  <img
                    src={api.media.fileUrl(preview.id)}
                    alt={preview.original_name}
                    className={`object-contain rounded-xl ${
                      showAi ? 'max-h-[42vh] lg:max-h-[66vh]' : 'max-h-[66vh]'
                    } max-w-full`}
                  />
                ) : preview.mime_type.startsWith('video/') ? (
                  <video
                    src={api.media.fileUrl(preview.id)}
                    controls
                    className={`rounded-xl ${
                      showAi ? 'max-h-[42vh] lg:max-h-[66vh]' : 'max-h-[66vh]'
                    } max-w-full`}
                  />
                ) : (
                  <div className="text-center text-slate-400 py-12 space-y-2">
                    <File size={44} className="mx-auto text-slate-500" aria-hidden="true" />
                    <p className="text-sm">{preview.original_name}</p>
                  </div>
                )}

                {filteredMedia.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() => stepPreview(-1)}
                      aria-label="Previous media item"
                      className="absolute left-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-black/65 hover:bg-black/85 border border-white/15 text-slate-200 backdrop-blur-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
                    >
                      <ChevronLeft size={18} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => stepPreview(1)}
                      aria-label="Next media item"
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-black/65 hover:bg-black/85 border border-white/15 text-slate-200 backdrop-blur-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
                    >
                      <ChevronRight size={18} aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>

              {/* Lightbox Action Footer */}
              <div className="flex flex-wrap items-center justify-between gap-3 w-full mt-4 pt-3.5 border-t border-white/[0.07]">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDelete(preview)}
                    disabled={deleting}
                    aria-label={`Delete ${preview.original_name}`}
                    className="pio-btn-danger inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium"
                  >
                    {deleting ? (
                      <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 size={12} aria-hidden="true" />
                    )}
                    {deleting ? 'Deleting...' : 'Delete'}
                  </button>

                  {previewIndex >= 0 && filteredMedia.length > 1 && (
                    <span className="font-mono text-xs text-slate-500 px-2">
                      {previewIndex + 1} / {filteredMedia.length}
                    </span>
                  )}
                </div>

                {preview.mime_type.startsWith('image/') && !showAi && (
                  <button
                    type="button"
                    onClick={() => setShowAi(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-medium bg-gradient-to-r from-violet-500/25 via-purple-500/25 to-emerald-500/20 hover:from-violet-500/35 hover:to-emerald-500/30 text-violet-100 border border-violet-400/40 shadow-[0_0_20px_-6px_rgba(139,92,246,0.5)] transition-all"
                  >
                    <Sparkles size={13} aria-hidden="true" /> Ask AI Vision
                  </button>
                )}
              </div>
            </div>

            {/* Frosted AI Vision Analysis Chat Panel */}
            {showAi && preview.mime_type.startsWith('image/') && (
              <div className="pio-panel lg:w-96 w-full rounded-2xl bg-[#070c14]/90 backdrop-blur-xl border-violet-500/25 flex flex-col max-h-[52vh] lg:max-h-[70vh] min-h-0 overflow-hidden shadow-[0_12px_36px_rgba(0,0,0,0.45)]">
                <AiPanel media={preview} onClose={() => setShowAi(false)} />
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
