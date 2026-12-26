import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Cpu,
  History,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Paperclip,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Sprout,
  Trash2,
  TrendingUp,
  Wand2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { api } from '../hooks/useApi';
import { toast } from '../stores/toastStore';
import { AssistantImagePicker } from './AssistantImagePicker';
import { AssistantProposalCard } from './AssistantProposalCard';
import { useConfirm } from './ConfirmDialog';
import { Modal } from './Modal';
import { formatLocalDateTime } from '../utils/time';
import type {
  ActuatorSchedule,
  AiConversation,
  AiMessage,
  AiMessageAttachment,
  AiMessageContext,
  AiProposal,
  AiStatus,
  Automation,
  Grow,
} from '../types';

interface ParsedAiMessage extends Omit<AiMessage, 'context'> {
  context: AiMessageContext;
}

interface Attachment {
  id: string;
  previewUrl: string;
  originalName?: string;
}

interface QuickActionItem {
  label: string;
  icon: LucideIcon;
  iconWrapClass: string;
  iconClass: string;
  prompt: string;
  requiresGrow: boolean;
  requiresAttachments: boolean;
}

const PROPOSAL_FENCE_RE =
  /```(?:json)?\s*(\{(?:(?!```)[\s\S])*?"proposals"(?:(?!```)[\s\S])*?\})\s*```/g;

function parseContext(raw: AiMessage['context']): AiMessageContext {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as AiMessageContext;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function normalizeMessages(raw: AiMessage[] | undefined): ParsedAiMessage[] {
  return (raw ?? []).map((m) => ({
    ...m,
    context: parseContext(m.context),
  }));
}

function getProviderLabel(provider: AiStatus['provider']): string {
  if (provider === 'openai') return 'OpenAI-Compatible';
  if (provider === 'ollama') return 'Ollama';
  return 'AI';
}

export function stripProposalFence(text: string, hasProposals = true): string {
  if (!hasProposals) return text;
  return text.replace(PROPOSAL_FENCE_RE, '').trim();
}

export function AssistantPage() {
  const scopeSelectId = useId();
  const modelSelectId = useId();
  const { confirm, dialog: confirmDialog } = useConfirm();

  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [statusChecking, setStatusChecking] = useState(false);
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ParsedAiMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendingViewEpoch, setSendingViewEpoch] = useState<number | null>(null);
  const [currentViewEpoch, setCurrentViewEpoch] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [grows, setGrows] = useState<Grow[]>([]);
  const [growId, setGrowId] = useState<string>('');
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [lightboxMedia, setLightboxMedia] = useState<{ id: string; title: string } | null>(null);
  const [automations, setAutomations] = useState<Record<string, Automation>>({});
  const [schedules, setSchedules] = useState<Record<string, ActuatorSchedule>>({});

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const loadRequestIdRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const viewEpochRef = useRef(0);
  const activeConvIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadAbortRef.current?.abort();
    };
  }, []);

  const refreshAiStatus = useCallback(async () => {
    setStatusChecking(true);
    try {
      const status = await api.ai.status();
      if (mountedRef.current) setAiStatus(status);
    } catch {
      if (mountedRef.current) setAiStatus({ configured: false, connected: false });
    } finally {
      if (mountedRef.current) setStatusChecking(false);
    }
  }, []);

  const refreshConversations = useCallback(async () => {
    try {
      const list = await api.ai.conversations();
      if (mountedRef.current) setConversations(list);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Failed to load conversations');
      }
    }
  }, []);

  const refreshReferenceData = useCallback(async () => {
    try {
      const [aList, sList] = await Promise.all([
        api.automations.list().catch(() => [] as Automation[]),
        api.schedules.list().catch(() => [] as ActuatorSchedule[]),
      ]);
      if (!mountedRef.current) return;
      const aMap: Record<string, Automation> = {};
      for (const row of aList) aMap[row.id] = row;
      setAutomations(aMap);
      const sMap: Record<string, ActuatorSchedule> = {};
      for (const row of sList) sMap[row.id] = row;
      setSchedules(sMap);
    } catch {
      // Non-blocking reference lookup
    }
  }, []);

  useEffect(() => {
    void refreshAiStatus();
    api.grows
      .list()
      .then((rows) => {
        if (mountedRef.current) setGrows(rows);
      })
      .catch(() => {
        if (mountedRef.current) setGrows([]);
      });
    void refreshConversations();
    void refreshReferenceData();
  }, [refreshAiStatus, refreshConversations, refreshReferenceData]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, sending]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [input]);

  const growsById = useMemo(() => {
    const map: Record<string, Grow> = {};
    for (const g of grows) map[g.id] = g;
    return map;
  }, [grows]);

  const loadConversation = async (id: string) => {
    const requestId = ++loadRequestIdRef.current;
    const nextEpoch = ++viewEpochRef.current;
    setCurrentViewEpoch(nextEpoch);
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;

    activeConvIdRef.current = id;
    setActiveConvId(id);
    setHistoryOpen(false);
    setError(null);
    setLoading(true);

    try {
      const conv = await api.ai.conversation(id, controller.signal);
      if (controller.signal.aborted || requestId !== loadRequestIdRef.current || !mountedRef.current) {
        return;
      }
      setMessages(normalizeMessages(conv.messages));
      setGrowId(conv.grow_id || '');
    } catch (err) {
      if (controller.signal.aborted || requestId !== loadRequestIdRef.current || !mountedRef.current) {
        return;
      }
      setMessages([]);
      setError(err instanceof Error ? err.message : 'Failed to load conversation');
    } finally {
      if (requestId === loadRequestIdRef.current && mountedRef.current) {
        setLoading(false);
      }
    }
  };

  const newChat = () => {
    loadRequestIdRef.current += 1;
    const nextEpoch = ++viewEpochRef.current;
    setCurrentViewEpoch(nextEpoch);
    loadAbortRef.current?.abort();
    activeConvIdRef.current = null;
    setActiveConvId(null);
    setMessages([]);
    setAttachments([]);
    setInput('');
    setError(null);
    setLoading(false);
    setHistoryOpen(false);
  };

  const deleteConversation = async (id: string) => {
    const target = conversations.find((c) => c.id === id);
    const accepted = await confirm({
      title: 'Delete conversation?',
      description: `This will permanently remove "${target?.title || 'this conversation'}" and its message history.`,
      confirmLabel: 'Delete',
      variant: 'danger',
    });
    if (!accepted) return;

    setError(null);
    try {
      await api.ai.deleteConversation(id);
      if (id === activeConvIdRef.current) {
        newChat();
      }
      await refreshConversations();
      toast.success('Conversation deleted', target?.title || undefined);
    } catch (err) {
      if (mountedRef.current) {
        const msg = err instanceof Error ? err.message : 'Failed to delete conversation';
        setError(msg);
        toast.error('Failed to delete conversation', msg);
      }
    }
  };

  const addAttachments = (mediaIds: string[]) => {
    const next: Attachment[] = mediaIds.map((id) => ({
      id,
      previewUrl: api.media.fileUrl(id),
    }));
    setAttachments((prev) => {
      const seen = new Set(prev.map((a) => a.id));
      return [...prev, ...next.filter((a) => !seen.has(a.id))];
    });
    setPickerOpen(false);
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const isOffline = aiStatus?.connected === false;
  const isOnline = aiStatus?.connected === true;
  const providerLabel = getProviderLabel(aiStatus?.provider);
  const availableModels = useMemo(() => aiStatus?.models ?? [], [aiStatus?.models]);
  const singleModel = availableModels.length === 1 ? availableModels[0] : null;
  const singleModelName =
    singleModel?.name || aiStatus?.default_model || aiStatus?.text_model || null;

  useEffect(() => {
    if (!selectedModel) return;
    if (availableModels.length <= 1 || !availableModels.some((m) => m.name === selectedModel)) {
      setSelectedModel('');
    }
  }, [availableModels, selectedModel]);

  const send = async (prompt?: string) => {
    const text = (prompt ?? input).trim();
    if (!text || sending || isOffline) return;

    const capturedViewEpoch = viewEpochRef.current;
    const targetConvId = activeConvIdRef.current;
    const savedInput = prompt === undefined ? input : '';
    const savedAttachments = [...attachments];
    const optimisticId = `tmp-${Date.now()}`;

    setError(null);
    if (prompt === undefined) setInput('');
    setAttachments([]);
    setSending(true);
    setSendingViewEpoch(capturedViewEpoch);

    const optimistic: ParsedAiMessage = {
      id: optimisticId,
      role: 'user',
      content: text,
      created_at: new Date().toISOString(),
      context:
        savedAttachments.length > 0
          ? { attachments: savedAttachments.map((a) => ({ type: 'media', id: a.id })) }
          : {},
    };
    setMessages((prev) => [...prev, optimistic]);

    const attachmentPayload = savedAttachments.map((a) => ({ type: 'media' as const, id: a.id }));

    try {
      const res = await api.ai.chat({
        message: text,
        conversation_id: targetConvId || undefined,
        grow_id: growId || undefined,
        attachments: attachmentPayload.length > 0 ? attachmentPayload : undefined,
        model: selectedModel || undefined,
      });

      void refreshConversations();

      if (!mountedRef.current || viewEpochRef.current !== capturedViewEpoch) {
        return;
      }

      const resolvedConvId = res.conversation_id || targetConvId;
      if (resolvedConvId) {
        activeConvIdRef.current = resolvedConvId;
        setActiveConvId(resolvedConvId);
        const conv = await api.ai.conversation(resolvedConvId);
        if (!mountedRef.current || viewEpochRef.current !== capturedViewEpoch) {
          return;
        }
        setMessages(normalizeMessages(conv.messages));
      }
    } catch (err) {
      void refreshConversations();
      if (!mountedRef.current || viewEpochRef.current !== capturedViewEpoch) {
        return;
      }
      setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
      if (savedInput) {
        setInput((curr) => curr || savedInput);
      }
      if (savedAttachments.length > 0) {
        setAttachments((curr) => (curr.length > 0 ? curr : savedAttachments));
      }
      const msg = err instanceof Error ? err.message : 'Failed to send message';
      setError(msg);
      toast.error('Assistant request failed', msg);
    } finally {
      if (mountedRef.current) {
        setSending(false);
        setSendingViewEpoch(null);
      }
    }
  };

  const onProposalApplied = (messageId: string, index: number, updated: AiProposal) => {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== messageId) return m;
        const proposals = Array.isArray(m.context.proposals) ? [...m.context.proposals] : [];
        proposals[index] = updated;
        return { ...m, context: { ...m.context, proposals } };
      }),
    );
    void refreshReferenceData();
  };

  const quickActions = useMemo<QuickActionItem[]>(
    () => [
      {
        label: 'Analyze recent grow health',
        icon: TrendingUp,
        iconWrapClass: 'bg-emerald-500/15 border-emerald-500/25',
        iconClass: 'text-emerald-300',
        prompt:
          "Look at the last 24 hours of telemetry and any recent timepoint data for the selected grow. What's the overall health story? Flag any trends outside normal ranges.",
        requiresGrow: true,
        requiresAttachments: false,
      },
      {
        label: "Review today's captures",
        icon: ImageIcon,
        iconWrapClass: 'bg-cyan-500/15 border-cyan-500/25',
        iconClass: 'text-cyan-300',
        prompt:
          "I've attached some recent captures. Describe what you see and flag anything noteworthy about plant health.",
        requiresGrow: false,
        requiresAttachments: true,
      },
      {
        label: 'Suggest parameter tweaks',
        icon: Wand2,
        iconWrapClass: 'bg-violet-500/15 border-violet-500/25',
        iconClass: 'text-violet-300',
        prompt:
          'Based on the current telemetry and existing automations/schedules, what specific parameter changes (if any) would improve conditions for the plants? Use the proposal JSON block to recommend concrete changes.',
        requiresGrow: true,
        requiresAttachments: false,
      },
      {
        label: 'Check for issues',
        icon: AlertTriangle,
        iconWrapClass: 'bg-amber-500/15 border-amber-500/25',
        iconClass: 'text-amber-300',
        prompt:
          'Review all available data and call out any anomalies, overdue timepoints, out-of-range sensor readings, or automations that look misconfigured.',
        requiresGrow: false,
        requiresAttachments: false,
      },
    ],
    [],
  );

  const renderConversationList = () => (
    <div className="flex-1 overflow-y-auto scrollbar-thin p-2 space-y-1">
      {conversations.length === 0 && (
        <div className="flex flex-col items-center justify-center text-center py-10 px-3">
          <div className="w-9 h-9 rounded-xl bg-white/[0.04] border border-white/[0.07] flex items-center justify-center mb-2">
            <MessageSquare size={15} className="text-slate-500" aria-hidden="true" />
          </div>
          <p className="text-xs font-medium text-slate-400">No conversations yet</p>
          <p className="text-[11px] text-slate-500 mt-0.5">Start a new chat to analyze your grow.</p>
        </div>
      )}
      {conversations.map((c) => {
        const grow = c.grow_id ? growsById[c.grow_id] : undefined;
        const isActive = c.id === activeConvId;
        const title = c.title || 'Conversation';
        return (
          <div
            key={c.id}
            className={`group relative flex items-center gap-1 rounded-xl border transition-all ${
              isActive
                ? 'bg-gradient-to-r from-emerald-500/[0.15] via-emerald-500/[0.07] to-transparent border-emerald-500/25 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]'
                : 'border-transparent hover:bg-white/[0.04] hover:border-white/[0.06]'
            }`}
          >
            {isActive && (
              <span
                aria-hidden="true"
                className="absolute left-0 top-1/2 -translate-y-1/2 h-6 w-[3px] rounded-r-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.85)]"
              />
            )}
            <button
              type="button"
              onClick={() => void loadConversation(c.id)}
              aria-current={isActive ? 'true' : undefined}
              className="flex-1 min-w-0 flex items-start gap-2.5 text-left px-3 py-2.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 rounded-xl"
            >
              <MessageSquare
                size={13}
                aria-hidden="true"
                className={`mt-0.5 flex-shrink-0 ${
                  isActive ? 'text-emerald-400' : 'text-slate-500 group-hover:text-slate-300'
                }`}
              />
              <div className="flex-1 min-w-0">
                <div
                  className={`text-xs font-medium truncate ${
                    isActive ? 'text-emerald-200' : 'text-slate-200'
                  }`}
                >
                  {title}
                </div>
                <div className="text-[10px] font-mono text-slate-500 truncate mt-0.5">
                  {grow?.name || 'No grow'}
                  {typeof c.message_count === 'number' ? ` · ${c.message_count} msg` : ''}
                </div>
              </div>
            </button>
            <button
              type="button"
              onClick={() => void deleteConversation(c.id)}
              aria-label={`Delete conversation ${title}`}
              title="Delete conversation"
              className="mr-1.5 p-1.5 rounded-lg text-slate-500 hover:text-red-300 hover:bg-red-500/10 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
            >
              <Trash2 size={12} aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );

  if (aiStatus && aiStatus.configured === false) {
    return (
      <div className="max-w-xl mx-auto mt-16 pio-card p-8 text-center relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-20 left-1/2 -translate-x-1/2 w-64 h-64 rounded-full bg-violet-500/15 blur-3xl"
        />
        <div className="relative space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-emerald-500/20 via-violet-500/20 to-cyan-500/15 border border-white/[0.1] flex items-center justify-center shadow-[0_0_28px_-6px_rgba(139,92,246,0.45)]">
            <Sparkles size={26} className="text-violet-300" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-base font-semibold text-slate-100">AI Grow Copilot Not Configured</h1>
            <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
              Point Plant.io at an OpenAI-compatible or Ollama server by setting{' '}
              <code className="font-mono bg-white/[0.06] border border-white/[0.08] px-1.5 py-0.5 rounded-md text-[11px] text-emerald-300">
                AI_BASE_URL
              </code>{' '}
              (or{' '}
              <code className="font-mono bg-white/[0.06] border border-white/[0.08] px-1.5 py-0.5 rounded-md text-[11px] text-emerald-300">
                OLLAMA_HOST
              </code>
              ) in{' '}
              <code className="font-mono bg-white/[0.06] border border-white/[0.08] px-1.5 py-0.5 rounded-md text-[11px] text-slate-200">
                .env
              </code>{' '}
              and restarting the API service.
            </p>
          </div>
          <div className="pt-1">
            <button
              type="button"
              onClick={() => void refreshAiStatus()}
              disabled={statusChecking}
              className="pio-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium"
            >
              <RefreshCw size={12} className={statusChecking ? 'animate-spin' : ''} aria-hidden="true" />
              Recheck Connection
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-4 h-[calc(100vh-132px)] lg:h-[calc(100vh-104px)] min-h-[520px]">
      {/* Desktop Conversation Sidebar */}
      <aside className="hidden md:flex flex-col w-64 lg:w-72 flex-shrink-0 pio-panel overflow-hidden backdrop-blur-md">
        <div className="px-3.5 py-3 flex items-center justify-between gap-2 border-b border-white/[0.06] bg-white/[0.015]">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-400">
              Conversations
            </span>
            {conversations.length > 0 && (
              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-full bg-white/[0.06] border border-white/[0.08] text-slate-300">
                {conversations.length}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={newChat}
            className="pio-btn-primary inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs"
          >
            <Plus size={12} aria-hidden="true" /> New
          </button>
        </div>
        {renderConversationList()}
      </aside>

      {/* Main Frosted Glass Chat Workspace */}
      <section className="flex-1 flex flex-col min-w-0 pio-card overflow-hidden relative">
        {/* Header Bar: Title, AI Provider Beacon, Model & Grow Scope Controls */}
        <header className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5 border-b border-white/[0.07] bg-white/[0.015] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              aria-label="Open chat history"
              aria-expanded={historyOpen}
              className="md:hidden pio-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium"
            >
              <History size={13} aria-hidden="true" />
              <span>Chats</span>
              {conversations.length > 0 && (
                <span className="font-mono text-[10px] text-slate-400">({conversations.length})</span>
              )}
            </button>

            <div className="flex items-center justify-center w-8 h-8 rounded-xl bg-gradient-to-br from-emerald-500/20 via-violet-500/20 to-cyan-500/15 border border-emerald-400/25 shadow-[0_0_16px_-4px_rgba(16,185,129,0.45)] shrink-0">
              <Sparkles size={15} className="text-emerald-300" aria-hidden="true" />
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-sm font-semibold text-slate-100 tracking-tight truncate">
                  AI Grow Copilot
                </h1>
                {isOnline && (
                  <span
                    className={`pio-badge font-mono text-[10px] py-0.5 px-2 shrink-0 ${
                      aiStatus?.provider === 'openai'
                        ? 'bg-cyan-500/[0.1] border-cyan-500/30 text-cyan-300'
                        : 'bg-emerald-500/[0.1] border-emerald-500/25 text-emerald-300'
                    }`}
                    title={
                      aiStatus?.host
                        ? `${providerLabel} connected to ${aiStatus.host}`
                        : `${providerLabel} online`
                    }
                  >
                    <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
                      <span
                        className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 motion-reduce:hidden ${
                          aiStatus?.provider === 'openai' ? 'bg-cyan-400' : 'bg-emerald-400'
                        }`}
                      />
                      <span
                        className={`relative inline-flex rounded-full h-1.5 w-1.5 ${
                          aiStatus?.provider === 'openai' ? 'bg-cyan-400' : 'bg-emerald-400'
                        }`}
                      />
                    </span>
                    {providerLabel} · ONLINE
                  </span>
                )}
                {isOffline && (
                  <span className="pio-badge bg-red-500/[0.12] border-red-500/30 text-red-300 font-mono text-[10px] py-0.5 px-2 shrink-0">
                    <span className="inline-flex rounded-full h-1.5 w-1.5 bg-red-400" aria-hidden="true" />
                    {providerLabel} · OFFLINE
                    <button
                      type="button"
                      onClick={() => void refreshAiStatus()}
                      disabled={statusChecking}
                      aria-label={`Retry ${providerLabel} connection status`}
                      title="Retry connection"
                      className="ml-0.5 text-red-300 hover:text-red-100 transition-colors"
                    >
                      <RefreshCw size={10} className={statusChecking ? 'animate-spin' : ''} aria-hidden="true" />
                    </button>
                  </span>
                )}
                {!aiStatus && (
                  <span className="pio-badge bg-white/[0.04] border-white/[0.08] text-slate-400 font-mono text-[10px] py-0.5 px-2 shrink-0">
                    <Loader2 size={10} className="animate-spin" aria-hidden="true" />
                    CHECKING
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Scope Selector */}
            <div className="flex items-center gap-1.5">
              <label htmlFor={scopeSelectId} className="sr-only">
                Grow context scope
              </label>
              <div className="relative flex items-center">
                <Sprout
                  size={12}
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 text-emerald-400/80"
                />
                <select
                  id={scopeSelectId}
                  value={growId}
                  onChange={(e) => setGrowId(e.target.value)}
                  className="pio-input pl-7 pr-7 py-1.5 text-xs max-w-[160px] sm:max-w-[190px] truncate"
                >
                  <option value="">All / No grow</option>
                  {grows.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Model Selector (dropdown for multiple models, clean badge for single/default model) */}
            {availableModels.length > 1 ? (
              <div className="flex items-center gap-1.5">
                <label htmlFor={modelSelectId} className="sr-only">
                  AI model
                </label>
                <div className="relative flex items-center">
                  <Cpu
                    size={12}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-2.5 text-violet-400/80"
                  />
                  <select
                    id={modelSelectId}
                    value={selectedModel}
                    onChange={(e) => setSelectedModel(e.target.value)}
                    className="pio-input pl-7 pr-7 py-1.5 text-xs font-mono max-w-[165px] truncate"
                  >
                    <option value="">Auto model</option>
                    {availableModels.map((m) => (
                      <option key={m.name} value={m.name}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : (
              singleModelName && (
                <span
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white/[0.04] border border-white/[0.08] font-mono text-[11px] text-slate-300 max-w-[200px] truncate"
                  title={singleModel?.vision ? `${singleModelName} (Vision)` : singleModelName}
                >
                  <Cpu size={11} className="text-violet-400 shrink-0" aria-hidden="true" />
                  <span className="truncate">{singleModelName}</span>
                  {singleModel?.vision && (
                    <span className="text-[9px] uppercase tracking-wider px-1 py-0.5 rounded bg-violet-500/20 border border-violet-500/30 text-violet-200 shrink-0">
                      Vision
                    </span>
                  )}
                </span>
              )
            )}

            <button
              type="button"
              onClick={newChat}
              className="md:hidden pio-btn-primary inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs shrink-0"
            >
              <Plus size={12} aria-hidden="true" /> New
            </button>
          </div>
        </header>

        {/* Inline Error Banner */}
        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 px-4 py-2.5 bg-red-500/[0.1] border-b border-red-500/25 text-xs text-red-200 shrink-0"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle size={14} className="shrink-0 text-red-400" aria-hidden="true" />
              <span className="truncate">{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss error"
              className="p-1 rounded-lg text-red-300 hover:text-red-100 hover:bg-red-500/15 shrink-0 transition-colors"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Messages Viewport */}
        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto scrollbar-thin px-4 sm:px-6 py-5 space-y-5 relative"
        >
          {loading && (
            <div className="flex flex-col items-center justify-center py-14 text-slate-400 gap-2.5">
              <Loader2 size={18} className="animate-spin text-emerald-400" aria-hidden="true" />
              <span className="text-xs font-mono">Loading conversation history…</span>
            </div>
          )}

          {!loading && messages.length === 0 && (
            <div className="relative py-6 sm:py-10 flex flex-col items-center">
              {/* Subtle ambient violet + emerald copilot glow */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 w-[28rem] max-w-full h-56 opacity-90"
              >
                <div className="absolute left-8 top-4 w-48 h-48 rounded-full bg-violet-500/[0.12] blur-3xl" />
                <div className="absolute right-8 top-6 w-48 h-48 rounded-full bg-emerald-500/[0.14] blur-3xl" />
              </div>

              <div className="relative text-center max-w-lg mb-8">
                <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-emerald-500/25 via-violet-500/20 to-cyan-500/15 border border-emerald-400/25 shadow-[0_0_32px_-6px_rgba(16,185,129,0.5),0_0_24px_-8px_rgba(139,92,246,0.4)] flex items-center justify-center mb-4">
                  <Sparkles size={26} className="text-emerald-300" aria-hidden="true" />
                </div>
                <h2 className="text-xl font-semibold text-slate-50 tracking-tight">
                  How can I help with your grow?
                </h2>
                <p className="text-xs sm:text-sm text-slate-400 mt-2 leading-relaxed">
                  Inspect 24h telemetry trends, attach camera captures for visual diagnostics, and
                  review safe one-click schedule or automation proposals.
                </p>
              </div>

              <div className="relative grid grid-cols-1 sm:grid-cols-2 gap-3 w-full max-w-2xl">
                {quickActions.map((qa) => {
                  const Icon = qa.icon;
                  const missingGrow = qa.requiresGrow && !growId;
                  const missingAttachments = qa.requiresAttachments && attachments.length === 0;
                  const isDisabled = sending || isOffline || missingGrow || missingAttachments;
                  const hint = isOffline
                    ? `${providerLabel} offline`
                    : missingGrow
                      ? 'Select a grow'
                      : missingAttachments
                        ? 'Attach image'
                        : null;

                  return (
                    <button
                      key={qa.label}
                      type="button"
                      onClick={() => void send(qa.prompt)}
                      disabled={isDisabled}
                      title={
                        isOffline
                          ? `${providerLabel} is offline`
                          : missingGrow
                            ? 'Select a grow first'
                            : missingAttachments
                              ? 'Attach images first'
                              : ''
                      }
                      className="pio-card-interactive group flex items-start gap-3 text-left p-3.5 disabled:opacity-45 disabled:hover:translate-y-0 disabled:hover:border-white/[0.07] disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
                    >
                      <div
                        className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5 ${qa.iconWrapClass}`}
                      >
                        <Icon size={16} className={qa.iconClass} aria-hidden="true" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-100 group-hover:text-emerald-200 transition-colors">
                            {qa.label}
                          </span>
                          {hint && (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-white/[0.05] border border-white/[0.08] text-slate-400 shrink-0">
                              {hint}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400 mt-1 line-clamp-2 leading-relaxed">
                          {qa.prompt}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {messages.map((m) => {
            const ctx = m.context;
            const isUser = m.role === 'user';
            const proposals: AiProposal[] = Array.isArray(ctx.proposals) ? ctx.proposals : [];
            const attachList: AiMessageAttachment[] = Array.isArray(ctx.attachments)
              ? ctx.attachments
              : [];
            const displayText = isUser
              ? m.content
              : stripProposalFence(m.content, proposals.length > 0);

            if (isUser) {
              return (
                <div key={m.id} className="flex justify-end">
                  <div className="max-w-[85%] sm:max-w-[75%] rounded-2xl rounded-br-sm bg-emerald-500/[0.13] border border-emerald-500/25 backdrop-blur-md px-4 py-3 text-slate-100 shadow-[0_6px_24px_rgba(0,0,0,0.22),inset_0_1px_0_rgba(255,255,255,0.06)]">
                    {attachList.length > 0 && (
                      <div className="flex flex-wrap gap-2 mb-2.5">
                        {attachList.map((a) => {
                          const title = a.captured_at
                            ? `Image captured ${formatLocalDateTime(a.captured_at) || a.captured_at}`
                            : `Attached image ${a.id.slice(0, 8)}`;
                          return (
                            <button
                              key={a.id}
                              type="button"
                              onClick={() => setLightboxMedia({ id: a.id, title })}
                              aria-label={`Preview ${title}`}
                              className="group relative block w-16 h-16 rounded-xl overflow-hidden bg-black/40 border border-emerald-400/25 hover:border-emerald-300 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                            >
                              <img
                                src={api.media.fileUrl(a.id)}
                                alt={title}
                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                              />
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <div className="text-sm leading-relaxed whitespace-pre-wrap break-words text-slate-100">
                      {displayText}
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <div key={m.id} className="flex items-start gap-3 justify-start">
                {/* Glowing Botanical Sparkles Avatar Medallion */}
                <div
                  aria-hidden="true"
                  className="w-8 h-8 rounded-xl bg-gradient-to-br from-emerald-500/25 via-violet-500/20 to-cyan-500/15 border border-emerald-400/25 shadow-[0_0_18px_-4px_rgba(16,185,129,0.5),0_0_14px_-6px_rgba(139,92,246,0.45)] flex items-center justify-center shrink-0 mt-0.5"
                >
                  <Sparkles size={14} className="text-emerald-300" />
                </div>

                <div className="max-w-[88%] sm:max-w-[82%] min-w-0 rounded-2xl rounded-tl-sm bg-[#0d1624]/85 backdrop-blur-md border border-white/[0.08] px-4 py-3.5 text-slate-200 shadow-[0_8px_28px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.04)]">
                  <div className="flex flex-wrap items-center gap-2 mb-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-emerald-300/90">
                      Copilot
                    </span>
                    {ctx.phase && (
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-emerald-300">
                        {ctx.phase}
                      </span>
                    )}
                    {typeof ctx.day === 'number' && (
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-md bg-white/[0.05] border border-white/[0.08] text-slate-400">
                        Day {ctx.day}
                      </span>
                    )}
                  </div>

                  {attachList.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-2.5">
                      {attachList.map((a) => {
                        const title = a.captured_at
                          ? `Image captured ${formatLocalDateTime(a.captured_at) || a.captured_at}`
                          : `Attached image ${a.id.slice(0, 8)}`;
                        return (
                          <button
                            key={a.id}
                            type="button"
                            onClick={() => setLightboxMedia({ id: a.id, title })}
                            aria-label={`Preview ${title}`}
                            className="group block w-16 h-16 rounded-xl overflow-hidden bg-black/40 border border-white/[0.1] hover:border-emerald-400/70 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                          >
                            <img
                              src={api.media.fileUrl(a.id)}
                              alt={title}
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                            />
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {displayText && (
                    <div className="text-[14px] leading-relaxed whitespace-pre-wrap break-words text-slate-200">
                      {displayText}
                    </div>
                  )}

                  {proposals.length > 0 && (
                    <div>
                      {proposals.map((p, idx) => (
                        <AssistantProposalCard
                          key={idx}
                          messageId={m.id}
                          index={idx}
                          proposal={p}
                          automations={automations}
                          schedules={schedules}
                          grows={growsById}
                          onApplied={(i, updated) => onProposalApplied(m.id, i, updated)}
                        />
                      ))}
                    </div>
                  )}

                  {(m.model || m.duration_ms) && (
                    <div className="mt-2.5 pt-2 border-t border-white/[0.06] flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10px] text-slate-500">
                      {m.model && <span>{m.model}</span>}
                      {m.duration_ms ? <span>· {(m.duration_ms / 1000).toFixed(1)}s</span> : null}
                      {ctx.had_vision ? <span>· vision</span> : null}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {/* Animated Three-Dot "Analyzing..." Pulse Bubble */}
          {sending && sendingViewEpoch === currentViewEpoch && (
            <div className="flex items-start gap-3 justify-start" role="status" aria-live="polite">
              <div
                aria-hidden="true"
                className="w-8 h-8 rounded-xl bg-gradient-to-br from-emerald-500/25 via-violet-500/20 to-cyan-500/15 border border-emerald-400/25 shadow-[0_0_18px_-4px_rgba(16,185,129,0.5)] flex items-center justify-center shrink-0 mt-0.5"
              >
                <Sparkles size={14} className="text-emerald-300 animate-pulse motion-reduce:animate-none" />
              </div>
              <div className="rounded-2xl rounded-tl-sm bg-[#0d1624]/85 backdrop-blur-md border border-white/[0.08] px-4 py-3 text-slate-300 text-xs flex items-center gap-3 shadow-[0_6px_24px_rgba(0,0,0,0.25)]">
                <span className="inline-flex items-center gap-1" aria-hidden="true">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-bounce [animation-delay:0ms] motion-reduce:animate-none" />
                  <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-bounce [animation-delay:150ms] motion-reduce:animate-none" />
                  <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-bounce [animation-delay:300ms] motion-reduce:animate-none" />
                </span>
                <span className="font-mono text-slate-300">Analyzing...</span>
              </div>
            </div>
          )}
        </div>

        {/* Sleek Floating Pill Composer */}
        <div className="px-4 sm:px-5 pb-4 pt-2 bg-gradient-to-t from-[#050910]/80 via-[#050910]/40 to-transparent shrink-0">
          <div className="bg-[#070c14]/95 border border-white/[0.1] rounded-2xl focus-within:border-emerald-500/50 focus-within:ring-2 focus-within:ring-emerald-500/15 shadow-xl transition-all p-2.5 space-y-2">
            {attachments.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 px-1 pt-0.5">
                {attachments.map((a) => {
                  const label = a.originalName || `Capture ${a.id.slice(0, 6)}`;
                  return (
                    <div
                      key={a.id}
                      className="inline-flex items-center gap-2 pl-1 pr-2 py-1 rounded-xl bg-white/[0.05] border border-white/[0.1] text-xs text-slate-200"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setLightboxMedia({
                            id: a.id,
                            title: a.originalName || `Attachment ${a.id.slice(0, 8)}`,
                          })
                        }
                        aria-label={`Preview attached image ${label}`}
                        className="w-7 h-7 rounded-lg overflow-hidden bg-slate-900 border border-white/[0.08] shrink-0 block focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                      >
                        <img src={a.previewUrl} alt="" className="w-full h-full object-cover" />
                      </button>
                      <span className="max-w-[120px] truncate text-[11px] font-mono text-slate-300">
                        {label}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeAttachment(a.id)}
                        aria-label="Remove attachment"
                        title="Remove"
                        className="p-0.5 rounded-md text-slate-400 hover:text-red-300 hover:bg-red-500/15 transition-colors"
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
              className="flex items-end gap-2"
            >
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                disabled={sending}
                aria-label="Attach captured images"
                title="Attach captured images"
                className="pio-btn-secondary relative flex-shrink-0 w-9 h-9 rounded-xl flex items-center justify-center"
              >
                <Paperclip size={15} aria-hidden="true" />
                {attachments.length > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-emerald-500 text-[10px] font-mono font-semibold text-white flex items-center justify-center shadow">
                    {attachments.length}
                  </span>
                )}
              </button>

              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
                aria-label="Message to assistant"
                placeholder={
                  isOffline
                    ? `${providerLabel} is offline — check AI_BASE_URL / OLLAMA_HOST in .env...`
                    : 'Ask about sensor trends, plant health, or parameter tweaks...'
                }
                rows={1}
                disabled={sending || isOffline}
                className="flex-1 bg-transparent border-0 px-1.5 py-2 text-sm text-slate-100 placeholder-slate-500 resize-none min-h-[36px] max-h-32 overflow-y-auto scrollbar-thin focus:outline-none disabled:opacity-50"
              />

              <button
                type="submit"
                disabled={sending || isOffline || !input.trim()}
                aria-label="Send message"
                title={isOffline ? `${providerLabel} is offline` : 'Send message'}
                className="pio-btn-primary flex-shrink-0 h-9 px-3.5 rounded-xl inline-flex items-center justify-center gap-1.5 text-xs"
              >
                {sending ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Send size={14} aria-hidden="true" />
                )}
                <span className="hidden sm:inline">Send</span>
              </button>
            </form>
          </div>

          <div className="mt-2 px-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            <span>
              {isOffline ? (
                <>
                  {providerLabel} is unreachable · check{' '}
                  <code className="font-mono text-slate-400">AI_BASE_URL</code> /{' '}
                  <code className="font-mono text-slate-400">OLLAMA_HOST</code> in{' '}
                  <code className="font-mono text-slate-400">.env</code>
                </>
              ) : (
                'Enter to send · Shift+Enter for newline'
              )}
            </span>
            {growId && growsById[growId] && (
              <span className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald-400/90">
                <Sprout size={11} aria-hidden="true" />
                Context: {growsById[growId].name}
              </span>
            )}
          </div>
        </div>
      </section>

      {/* Mobile Chat History Drawer Modal */}
      <Modal
        open={historyOpen}
        title="Conversations"
        description="Switch to a previous grow analysis session or start a new chat"
        onClose={() => setHistoryOpen(false)}
        maxWidthClass="max-w-md"
      >
        <div className="flex flex-col max-h-[65vh] space-y-3">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={newChat}
              className="pio-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs"
            >
              <Plus size={12} aria-hidden="true" /> New Chat
            </button>
          </div>
          <div className="pio-panel flex-1 flex flex-col overflow-hidden min-h-[200px]">
            {renderConversationList()}
          </div>
        </div>
      </Modal>

      {/* In-App Image Attachment Lightbox */}
      <Modal
        open={Boolean(lightboxMedia)}
        title={lightboxMedia?.title || 'Image preview'}
        onClose={() => setLightboxMedia(null)}
        maxWidthClass="max-w-4xl"
      >
        {lightboxMedia && (
          <div className="flex items-center justify-center bg-black/80 border border-white/[0.08] rounded-xl overflow-hidden">
            <img
              src={api.media.fileUrl(lightboxMedia.id)}
              alt={lightboxMedia.title}
              className="max-w-full max-h-[72vh] object-contain"
            />
          </div>
        )}
      </Modal>

      {pickerOpen && (
        <AssistantImagePicker
          initialGrowId={growId || undefined}
          onClose={() => setPickerOpen(false)}
          onConfirm={addAttachments}
        />
      )}

      {confirmDialog}
    </div>
  );
}
