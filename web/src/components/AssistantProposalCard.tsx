import { useState } from 'react';
import { Check, Loader2, Wand2, Zap, CalendarClock, FileText, AlertTriangle } from 'lucide-react';
import { api } from '../hooks/useApi';

interface Proposal {
  type: 'automation_update' | 'actuator_schedule_update' | 'protocol_note';
  automation_id?: string;
  schedule_id?: string;
  grow_id?: string;
  note?: string;
  changes?: Record<string, any>;
  rationale?: string;
  applied_at?: string;
}

interface AutomationsCache {
  [id: string]: { name?: string; sensor_name?: string; threshold?: number; enabled?: number };
}
interface SchedulesCache {
  [id: string]: { name?: string; actuator_name?: string; on_seconds?: number; interval_seconds?: number; enabled?: number };
}

interface Props {
  messageId: string;
  index: number;
  proposal: Proposal;
  automations?: AutomationsCache;
  schedules?: SchedulesCache;
  onApplied: (index: number, updated: Proposal) => void;
}

const TYPE_META: Record<string, { label: string; tint: string; icon: any }> = {
  automation_update: { label: 'Automation', tint: 'emerald', icon: Zap },
  actuator_schedule_update: { label: 'Schedule', tint: 'sky', icon: CalendarClock },
  protocol_note: { label: 'Protocol Note', tint: 'slate', icon: FileText },
};

function tintClasses(tint: string) {
  switch (tint) {
    case 'emerald': return { border: 'border-emerald-500/30', text: 'text-emerald-300', bg: 'bg-emerald-500/5' };
    case 'sky': return { border: 'border-sky-500/30', text: 'text-sky-300', bg: 'bg-sky-500/5' };
    default: return { border: 'border-slate-500/30', text: 'text-slate-300', bg: 'bg-slate-500/5' };
  }
}

function formatChange(key: string, value: any, before?: any): string {
  if (typeof value === 'boolean') return `${key}: ${value ? 'enabled' : 'disabled'}`;
  if (before !== undefined && before !== null) return `${key}: ${before} -> ${value}`;
  return `${key}: ${value}`;
}

export function AssistantProposalCard({ messageId, index, proposal, automations, schedules, onApplied }: Props) {
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const meta = TYPE_META[proposal.type] || TYPE_META.protocol_note;
  const tint = tintClasses(meta.tint);
  const Icon = meta.icon;
  const applied = !!proposal.applied_at;

  let targetLabel = '';
  let diffLines: string[] = [];

  if (proposal.type === 'automation_update' && proposal.automation_id) {
    const a = automations?.[proposal.automation_id];
    targetLabel = a?.name || `automation ${proposal.automation_id.slice(0, 8)}`;
    if (a?.sensor_name) targetLabel += ` (${a.sensor_name})`;
    const before: any = a || {};
    diffLines = Object.entries(proposal.changes || {}).map(([k, v]) => formatChange(k, v, (before as any)[k]));
  } else if (proposal.type === 'actuator_schedule_update' && proposal.schedule_id) {
    const s = schedules?.[proposal.schedule_id];
    targetLabel = s?.name || `schedule ${proposal.schedule_id.slice(0, 8)}`;
    if (s?.actuator_name) targetLabel += ` (${s.actuator_name})`;
    const before: any = s || {};
    diffLines = Object.entries(proposal.changes || {}).map(([k, v]) => formatChange(k, v, (before as any)[k]));
  } else if (proposal.type === 'protocol_note') {
    targetLabel = 'Add note to current pending timepoint';
    if (proposal.note) diffLines = [proposal.note];
  }

  const apply = async () => {
    if (applying || applied) return;
    setApplying(true);
    setError(null);
    try {
      const result = await api.ai.applyProposal(messageId, index);
      onApplied(index, result.proposal || { ...proposal, applied_at: result.applied_at });
    } catch (err: any) {
      setError(err.message || 'Failed to apply');
    }
    setApplying(false);
  };

  return (
    <div className={`mt-2 rounded-lg border ${tint.border} ${tint.bg} p-3`}>
      <div className="flex items-start gap-2">
        <div className={`flex-shrink-0 mt-0.5 ${tint.text}`}>
          <Icon size={14} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <span className={`text-[10px] uppercase tracking-wide font-medium ${tint.text}`}>{meta.label}</span>
            <span className="text-xs text-gray-300 truncate">{targetLabel}</span>
          </div>
          {diffLines.length > 0 && (
            <ul className="text-xs text-gray-400 space-y-0.5 mb-2">
              {diffLines.map((line, i) => (
                <li key={i} className="font-mono whitespace-pre-wrap break-words">{line}</li>
              ))}
            </ul>
          )}
          {proposal.rationale && (
            <p className="text-xs text-gray-500 italic mb-2">{proposal.rationale}</p>
          )}
          {error && (
            <div className="flex items-center gap-1 text-xs text-red-400 mb-2">
              <AlertTriangle size={12} /> {error}
            </div>
          )}
          <div className="flex items-center gap-2">
            {applied ? (
              <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                <Check size={12} /> Applied {proposal.applied_at}
              </span>
            ) : (
              <button
                onClick={apply}
                disabled={applying}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-purple-600 hover:bg-purple-500 disabled:bg-purple-900 disabled:opacity-60 text-white text-xs font-medium transition-colors"
              >
                {applying ? <Loader2 size={12} className="animate-spin" /> : <Wand2 size={12} />}
                {applying ? 'Applying...' : 'Apply'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
