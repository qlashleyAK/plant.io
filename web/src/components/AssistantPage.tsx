import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Sparkles, Send, Loader2, TrendingUp, FileText, Wand2, AlertTriangle,
  Paperclip, Image as ImageIcon, Plus, MessageSquare, Trash2, X,
} from 'lucide-react';
import { api } from '../hooks/useApi';
import { AssistantImagePicker } from './AssistantImagePicker';
import { AssistantProposalCard } from './AssistantProposalCard';

interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model?: string | null;
  duration_ms?: number | null;
  context?: any;
  created_at: string;
}

interface Conversation {
  id: string;
  grow_id?: string | null;
  media_id?: string | null;
  title: string;
  model?: string | null;
  created_at: string;
  updated_at: string;
  message_count?: number;
}

interface Attachment {
  id: string;
  previewUrl: string;
  originalName?: string;
}

function parseContext(raw: any): any {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch { return {}; }
}

function stripProposalFence(text: string): string {
  return text.replace(/```(?:json)?\s*\{[\s\S]*?"proposals"[\s\S]*?\}\s*```/m, '').trim();
}

export function AssistantPage() {
  const [aiStatus, setAiStatus] = useState<{ configured: boolean; connected?: boolean } | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [grows, setGrows] = useState<any[]>([]);
  const [growId, setGrowId] = useState<string>('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [automations, setAutomations] = useState<Record<string, any>>({});
  const [schedules, setSchedules] = useState<Record<string, any>>({});
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.ai.status().then(setAiStatus).catch(() => setAiStatus({ configured: false, connected: false }));
    api.grows.list().then(setGrows).catch(() => setGrows([]));
    refreshConversations();
    refreshReferenceData();
  }, []);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, sending]);

  const refreshConversations = async () => {
    try {
      const list = await api.ai.conversations();
      setConversations(list);
    } catch {
      setConversations([]);
    }
  };

  const refreshReferenceData = async () => {
    try {
      const [a, s] = await Promise.all([
        api.automations.list().catch(() => []),
        api.schedules.list().catch(() => []),
      ]);
      const aMap: Record<string, any> = {};
      (a as any[]).forEach((row: any) => { aMap[row.id] = row; });
      setAutomations(aMap);
      const sMap: Record<string, any> = {};
      (s as any[]).forEach((row: any) => { sMap[row.id] = row; });
      setSchedules(sMap);
    } catch {}
  };

  const loadConversation = async (id: string) => {
    setLoading(true);
    try {
      const conv = await api.ai.conversation(id);
      setActiveConvId(id);
      setMessages((conv.messages || []).map((m: any) => ({ ...m, context: parseContext(m.context) })));
      setGrowId(conv.grow_id || '');
    } catch {
      setMessages([]);
    }
    setLoading(false);
  };

  const newChat = () => {
    setActiveConvId(null);
    setMessages([]);
    setAttachments([]);
    setInput('');
  };

  const deleteConversation = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm('Delete this conversation?')) return;
    try {
      await api.ai.deleteConversation(id);
      if (id === activeConvId) newChat();
      refreshConversations();
    } catch {}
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

  const send = async (prompt?: string) => {
    const text = (prompt ?? input).trim();
    if (!text || sending) return;
    setInput('');
    setSending(true);

    const optimistic: AiMessage = {
      id: `tmp-${Date.now()}`,
      role: 'user',
      content: text,
      created_at: new Date().toISOString(),
      context: attachments.length > 0 ? { attachments: attachments.map((a) => ({ type: 'media', id: a.id })) } : undefined,
    };
    setMessages((prev) => [...prev, optimistic]);

    const attachmentPayload = attachments.map((a) => ({ type: 'media' as const, id: a.id }));
    setAttachments([]);

    try {
      const res = await api.ai.chat({
        message: text,
        conversation_id: activeConvId || undefined,
        grow_id: growId || undefined,
        attachments: attachmentPayload.length > 0 ? attachmentPayload : undefined,
      });

      if (!activeConvId && res.conversation_id) {
        setActiveConvId(res.conversation_id);
        refreshConversations();
      } else if (res.conversation_id) {
        refreshConversations();
      }

      if (res.conversation_id) {
        const conv = await api.ai.conversation(res.conversation_id);
        setMessages((conv.messages || []).map((m: any) => ({ ...m, context: parseContext(m.context) })));
      }
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          content: `Error: ${err.message}`,
          created_at: new Date().toISOString(),
        },
      ]);
    }
    setSending(false);
  };

  const onProposalApplied = (messageId: string, index: number, updated: any) => {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== messageId) return m;
        const ctx = { ...(m.context || {}) };
        const proposals = Array.isArray(ctx.proposals) ? [...ctx.proposals] : [];
        proposals[index] = updated;
        ctx.proposals = proposals;
        return { ...m, context: ctx };
      }),
    );
    refreshReferenceData();
  };

  const quickActions = useMemo(() => [
    {
      label: 'Analyze recent grow health',
      icon: TrendingUp,
      prompt: 'Look at the last 24 hours of telemetry and any recent timepoint data for the selected grow. What\'s the overall health story? Flag any trends outside normal ranges.',
      requiresGrow: true,
    },
    {
      label: 'Review today\'s captures',
      icon: ImageIcon,
      prompt: 'I\'ve attached some recent captures. Describe what you see and flag anything noteworthy about plant health.',
      requiresAttachments: true,
    },
    {
      label: 'Suggest parameter tweaks',
      icon: Wand2,
      prompt: 'Based on the current telemetry and existing automations/schedules, what specific parameter changes (if any) would improve conditions for the plants? Use the proposal JSON block to recommend concrete changes.',
      requiresGrow: true,
    },
    {
      label: 'Check for issues',
      icon: AlertTriangle,
      prompt: 'Review all available data and call out any anomalies, overdue timepoints, out-of-range sensor readings, or automations that look misconfigured.',
      requiresGrow: false,
    },
  ], []);

  if (aiStatus && aiStatus.configured === false) {
    return (
      <div className="max-w-3xl mx-auto mt-24 text-center">
        <Sparkles size={32} className="mx-auto text-gray-700 mb-3" />
        <p className="text-gray-400 text-sm">Assistant not configured</p>
        <p className="text-xs text-gray-600 mt-1">
          Set <code className="bg-gray-800 px-1.5 py-0.5 rounded text-[11px]">OLLAMA_HOST</code> in docker-compose.yml to enable.
        </p>
      </div>
    );
  }

  return (
    <div className="flex gap-4 h-[calc(100vh-140px)] lg:h-[calc(100vh-80px)]">
      <aside className="hidden md:flex flex-col w-64 flex-shrink-0 bg-gray-900/40 border border-gray-800 rounded-xl overflow-hidden">
        <div className="px-3 h-12 flex items-center justify-between border-b border-gray-800">
          <span className="text-xs font-medium uppercase tracking-wide text-gray-400">Chats</span>
          <button
            onClick={newChat}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs bg-purple-600 hover:bg-purple-500 text-white transition-colors"
          >
            <Plus size={12} /> New
          </button>
        </div>
        <div className="flex-1 overflow-auto p-2 space-y-1">
          {conversations.length === 0 && (
            <div className="text-center text-xs text-gray-600 py-8">No chats yet</div>
          )}
          {conversations.map((c) => {
            const grow = grows.find((g: any) => g.id === c.grow_id);
            const isActive = c.id === activeConvId;
            return (
              <button
                key={c.id}
                onClick={() => loadConversation(c.id)}
                className={`group w-full text-left px-2.5 py-2 rounded-lg transition-colors flex items-start gap-2 ${
                  isActive ? 'bg-purple-600/15 border border-purple-500/30' : 'hover:bg-gray-900 border border-transparent'
                }`}
              >
                <MessageSquare size={12} className={`mt-0.5 flex-shrink-0 ${isActive ? 'text-purple-300' : 'text-gray-500'}`} />
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-medium text-gray-200 truncate">{c.title || 'Conversation'}</div>
                  <div className="text-[10px] text-gray-500 truncate">
                    {grow?.name || 'No grow'}
                    {typeof c.message_count === 'number' ? ` · ${c.message_count} msg` : ''}
                  </div>
                </div>
                <button
                  onClick={(e) => deleteConversation(c.id, e)}
                  className="opacity-0 group-hover:opacity-100 text-gray-500 hover:text-red-400 transition-opacity"
                  title="Delete"
                >
                  <Trash2 size={12} />
                </button>
              </button>
            );
          })}
        </div>
      </aside>

      <section className="flex-1 flex flex-col bg-gray-900/40 border border-gray-800 rounded-xl overflow-hidden">
        <div className="flex items-center justify-between px-4 h-12 border-b border-gray-800">
          <div className="flex items-center gap-2">
            <Sparkles size={14} className="text-purple-400" />
            <h1 className="text-sm font-semibold text-gray-100">Assistant</h1>
            {aiStatus?.connected === false && (
              <span className="text-[10px] text-red-400 bg-red-950/40 px-1.5 py-0.5 rounded">Ollama offline</span>
            )}
          </div>
          <button
            onClick={newChat}
            className="md:hidden inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs bg-purple-600 hover:bg-purple-500 text-white"
          >
            <Plus size={12} /> New
          </button>
        </div>

        <div ref={scrollRef} className="flex-1 overflow-auto px-4 py-4 space-y-4">
          {loading && (
            <div className="flex items-center justify-center py-10 text-gray-500">
              <Loader2 size={14} className="animate-spin mr-2" /> Loading...
            </div>
          )}

          {!loading && messages.length === 0 && (
            <div className="py-8">
              <div className="text-center mb-6">
                <Sparkles size={28} className="mx-auto text-purple-400/70 mb-2" />
                <h2 className="text-lg font-medium text-gray-200">How can I help?</h2>
                <p className="text-xs text-gray-500 mt-1">
                  Ask about any grow, attach captured images, and I'll propose concrete changes you can apply.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-w-2xl mx-auto">
                {quickActions.map((qa) => (
                  <button
                    key={qa.label}
                    onClick={() => send(qa.prompt)}
                    disabled={
                      sending ||
                      (qa.requiresGrow && !growId) ||
                      (qa.requiresAttachments && attachments.length === 0)
                    }
                    className="flex items-start gap-2 text-left bg-gray-900/60 hover:bg-gray-900 disabled:opacity-40 border border-gray-800 rounded-lg px-3 py-2.5 transition-colors"
                    title={qa.requiresGrow && !growId ? 'Select a grow first' : qa.requiresAttachments && attachments.length === 0 ? 'Attach images first' : ''}
                  >
                    <qa.icon size={14} className="text-purple-400 mt-0.5 flex-shrink-0" />
                    <div>
                      <div className="text-xs font-medium text-gray-200">{qa.label}</div>
                      <div className="text-[10px] text-gray-500 mt-0.5 line-clamp-2">{qa.prompt}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => {
            const ctx = m.context || {};
            const isUser = m.role === 'user';
            const proposals: any[] = Array.isArray(ctx.proposals) ? ctx.proposals : [];
            const attachList: any[] = Array.isArray(ctx.attachments) ? ctx.attachments : [];
            const displayText = isUser ? m.content : stripProposalFence(m.content);
            return (
              <div key={m.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[85%] rounded-xl px-3 py-2 ${
                    isUser
                      ? 'bg-purple-600/20 border border-purple-500/20 text-gray-200'
                      : 'bg-gray-900/70 border border-gray-800 text-gray-300'
                  }`}
                >
                  {!isUser && (
                    <div className="flex items-center gap-1 mb-1">
                      <Sparkles size={10} className="text-purple-400" />
                      <span className="text-[10px] uppercase tracking-wide text-purple-400">Assistant</span>
                    </div>
                  )}
                  {attachList.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mb-1.5">
                      {attachList.map((a: any) => (
                        <a
                          key={a.id}
                          href={api.media.fileUrl(a.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="block w-16 h-16 rounded-md overflow-hidden bg-gray-800 border border-gray-700"
                        >
                          <img src={api.media.fileUrl(a.id)} alt="" className="w-full h-full object-cover" />
                        </a>
                      ))}
                    </div>
                  )}
                  <div className="text-sm whitespace-pre-wrap break-words">{displayText}</div>
                  {!isUser && proposals.length > 0 && (
                    <div>
                      {proposals.map((p: any, idx: number) => (
                        <AssistantProposalCard
                          key={idx}
                          messageId={m.id}
                          index={idx}
                          proposal={p}
                          automations={automations}
                          schedules={schedules}
                          onApplied={(i, updated) => onProposalApplied(m.id, i, updated)}
                        />
                      ))}
                    </div>
                  )}
                  {!isUser && (m.model || m.duration_ms) && (
                    <div className="mt-1.5 text-[10px] text-gray-600">
                      {m.model}{m.duration_ms ? ` · ${(m.duration_ms / 1000).toFixed(1)}s` : ''}
                      {ctx.phase ? ` · ${ctx.phase}` : ''}
                      {typeof ctx.day === 'number' ? ` · day ${ctx.day}` : ''}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {sending && (
            <div className="flex justify-start">
              <div className="bg-gray-900/70 border border-gray-800 rounded-xl px-3 py-2 text-gray-400 text-sm flex items-center gap-2">
                <Loader2 size={12} className="animate-spin text-purple-400" /> Thinking...
              </div>
            </div>
          )}
        </div>

        <div className="border-t border-gray-800 px-4 py-3 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-gray-400">
              Scope:
              <select
                value={growId}
                onChange={(e) => setGrowId(e.target.value)}
                className="bg-gray-900 border border-gray-800 rounded-md px-1.5 py-1 text-xs text-gray-200"
              >
                <option value="">No grow</option>
                {grows.map((g: any) => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
              </select>
            </label>
            {attachments.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {attachments.map((a) => (
                  <div
                    key={a.id}
                    className="relative w-10 h-10 rounded-md overflow-hidden bg-gray-800 border border-gray-700"
                  >
                    <img src={a.previewUrl} alt="" className="w-full h-full object-cover" />
                    <button
                      onClick={() => removeAttachment(a.id)}
                      className="absolute top-0 right-0 w-4 h-4 flex items-center justify-center bg-black/70 hover:bg-red-600 text-white rounded-bl-md"
                      title="Remove"
                    >
                      <X size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <form
            onSubmit={(e) => { e.preventDefault(); send(); }}
            className="flex items-end gap-2"
          >
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="flex-shrink-0 w-9 h-9 rounded-md bg-gray-900 hover:bg-gray-800 border border-gray-800 text-gray-300 flex items-center justify-center"
              title="Attach captured images"
            >
              <Paperclip size={14} />
            </button>
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder="Ask the assistant..."
              rows={1}
              disabled={sending}
              className="flex-1 bg-gray-900 border border-gray-800 rounded-md px-3 py-2 text-sm text-gray-200 resize-none min-h-[36px] max-h-32 focus:outline-none focus:border-purple-500/40"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="flex-shrink-0 w-9 h-9 rounded-md bg-purple-600 hover:bg-purple-500 disabled:bg-purple-900 disabled:opacity-60 text-white flex items-center justify-center"
            >
              {sending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
            </button>
          </form>
          <p className="text-[10px] text-gray-600">
            Enter to send · Shift+Enter for newline{growId ? ' · grow context enabled' : ''}
          </p>
        </div>
      </section>

      {pickerOpen && (
        <AssistantImagePicker
          initialGrowId={growId || undefined}
          onClose={() => setPickerOpen(false)}
          onConfirm={addAttachments}
        />
      )}
    </div>
  );
}
