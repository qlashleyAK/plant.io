import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  FileText,
  Loader2,
  Wand2,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { api } from '../hooks/useApi';
import { toast } from '../stores/toastStore';
import { useConfirm } from './ConfirmDialog';
import { formatLocalDateTime } from '../utils/time';
import type { ActuatorSchedule, AiProposal, Automation, Grow } from '../types';

export interface AssistantProposalCardProps {
  messageId: string;
  index: number;
  proposal: AiProposal;
  automations?: Record<string, Partial<Automation>>;
  schedules?: Record<string, Partial<ActuatorSchedule>>;
  grows?: Record<string, Partial<Grow>>;
  onApplied: (index: number, updated: AiProposal) => void;
}

interface TypeMeta {
  label: string;
  confirmNoun: string;
  tint: 'emerald' | 'sky' | 'violet';
  icon: LucideIcon;
}

interface DiffItem {
  kind: 'change' | 'note';
  key?: string;
  beforeText?: string;
  afterText: string;
  plainSummary: string;
}

const TYPE_META: Record<AiProposal['type'], TypeMeta> = {
  automation_update: {
    label: 'Automation Update',
    confirmNoun: 'automation',
    tint: 'emerald',
    icon: Zap,
  },
  actuator_schedule_update: {
    label: 'Schedule Change',
    confirmNoun: 'schedule',
    tint: 'sky',
    icon: CalendarClock,
  },
  protocol_note: {
    label: 'Protocol Note',
    confirmNoun: 'protocol note',
    tint: 'violet',
    icon: FileText,
  },
};

function tintClasses(tint: TypeMeta['tint']) {
  switch (tint) {
    case 'emerald':
      return {
        border: 'border-emerald-500/25',
        accentBar: 'from-emerald-400/70 via-emerald-500/40 to-transparent',
        badge: 'bg-emerald-500/[0.12] border-emerald-500/30 text-emerald-300',
        icon: 'text-emerald-400',
      };
    case 'sky':
      return {
        border: 'border-cyan-500/25',
        accentBar: 'from-cyan-400/70 via-sky-500/40 to-transparent',
        badge: 'bg-cyan-500/[0.12] border-cyan-500/30 text-cyan-300',
        icon: 'text-cyan-400',
      };
    default:
      return {
        border: 'border-violet-500/25',
        accentBar: 'from-violet-400/70 via-purple-500/40 to-transparent',
        badge: 'bg-violet-500/[0.12] border-violet-500/30 text-violet-300',
        icon: 'text-violet-400',
      };
  }
}

function getRecordField(source: unknown, key: string): unknown {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return undefined;
  return (source as Record<string, unknown>)[key];
}

function toBooleanLabel(value: unknown): string | null {
  if (typeof value === 'boolean') return value ? 'enabled' : 'disabled';
  if (typeof value === 'number') {
    if (value === 1) return 'enabled';
    if (value === 0) return 'disabled';
    return null;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'enabled' || normalized === 'on') {
      return 'enabled';
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'disabled' || normalized === 'off') {
      return 'disabled';
    }
  }
  return null;
}

function formatSafeValue(value: unknown): string {
  if (value === null || value === undefined) return 'unset';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return '[unserializable]';
  }
}

function buildDiffItem(key: string, value: unknown, before?: unknown): DiffItem {
  const isBooleanField = key === 'enabled' || typeof value === 'boolean';
  const afterText = isBooleanField
    ? (toBooleanLabel(value) ?? formatSafeValue(value))
    : formatSafeValue(value);

  if (before !== undefined && before !== null) {
    const beforeText = isBooleanField
      ? (toBooleanLabel(before) ?? formatSafeValue(before))
      : formatSafeValue(before);
    return {
      kind: 'change',
      key,
      beforeText,
      afterText,
      plainSummary: `${key}: ${beforeText} → ${afterText}`,
    };
  }

  return {
    kind: 'change',
    key,
    afterText,
    plainSummary: `${key}: ${afterText}`,
  };
}

export function AssistantProposalCard({
  messageId,
  index,
  proposal,
  automations,
  schedules,
  grows,
  onApplied,
}: AssistantProposalCardProps) {
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { confirm, dialog: confirmDialog } = useConfirm();

  const meta = TYPE_META[proposal.type] ?? TYPE_META.protocol_note;
  const tint = tintClasses(meta.tint);
  const Icon = meta.icon;
  const applied = Boolean(proposal.applied_at);

  const auditBeforeRaw = getRecordField(proposal.audit, 'before');
  const auditBefore =
    auditBeforeRaw && typeof auditBeforeRaw === 'object' && !Array.isArray(auditBeforeRaw)
      ? (auditBeforeRaw as Record<string, unknown>)
      : undefined;

  let targetLabel = '';
  let diffItems: DiffItem[] = [];

  if (proposal.type === 'automation_update' && proposal.automation_id) {
    const liveRow = automations?.[proposal.automation_id];
    const fallbackName = typeof auditBefore?.name === 'string' ? auditBefore.name : undefined;
    targetLabel = liveRow?.name || fallbackName || `automation ${proposal.automation_id.slice(0, 8)}`;
    if (liveRow?.sensor_name) targetLabel += ` (${liveRow.sensor_name})`;

    const beforeSource: unknown = applied ? auditBefore : liveRow;
    diffItems = Object.entries(proposal.changes ?? {}).map(([key, val]) =>
      buildDiffItem(key, val, getRecordField(beforeSource, key)),
    );
  } else if (proposal.type === 'actuator_schedule_update' && proposal.schedule_id) {
    const liveRow = schedules?.[proposal.schedule_id];
    const fallbackName = typeof auditBefore?.name === 'string' ? auditBefore.name : undefined;
    targetLabel = liveRow?.name || fallbackName || `schedule ${proposal.schedule_id.slice(0, 8)}`;
    if (liveRow?.actuator_name) targetLabel += ` (${liveRow.actuator_name})`;

    const beforeSource: unknown = applied ? auditBefore : liveRow;
    diffItems = Object.entries(proposal.changes ?? {}).map(([key, val]) =>
      buildDiffItem(key, val, getRecordField(beforeSource, key)),
    );
  } else if (proposal.type === 'protocol_note') {
    const growName = proposal.grow_id ? grows?.[proposal.grow_id]?.name : undefined;
    targetLabel = growName
      ? `Add note to ${growName} (pending timepoint)`
      : proposal.grow_id
        ? `Add note to grow ${proposal.grow_id.slice(0, 8)} (pending timepoint)`
        : 'Add note to current pending timepoint';
    if (proposal.note) {
      diffItems = [
        {
          kind: 'note',
          afterText: proposal.note,
          plainSummary: proposal.note,
        },
      ];
    }
  }

  const apply = async () => {
    if (applying || applied) return;

    const isHardwareMutation =
      proposal.type === 'actuator_schedule_update' || proposal.type === 'automation_update';
    const changesSummary =
      diffItems.length > 0
        ? diffItems.map((item) => item.plainSummary).join('; ')
        : 'No parameter details provided';

    const accepted = await confirm({
      title: isHardwareMutation ? `Apply ${meta.label}?` : 'Add Protocol Note?',
      description: isHardwareMutation
        ? `Target: ${targetLabel}. Changes: ${changesSummary}. Applying will immediately update the live ${meta.confirmNoun}.`
        : `${targetLabel}: ${changesSummary}`,
      confirmLabel: isHardwareMutation ? 'Apply Change' : 'Add Note',
      variant: isHardwareMutation ? 'danger' : 'primary',
    });
    if (!accepted) return;

    setApplying(true);
    setError(null);
    try {
      const result = await api.ai.applyProposal(messageId, index);
      const updated: AiProposal = result.proposal ?? {
        ...proposal,
        applied_at: result.applied_at,
        audit: result.audit,
      };
      onApplied(index, updated);
      toast.success(
        isHardwareMutation ? `${meta.label} applied` : 'Protocol note added',
        targetLabel || undefined,
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Failed to apply proposal';
      setError(errMsg);
      toast.error('Failed to apply proposal', errMsg);
    } finally {
      setApplying(false);
    }
  };

  const formattedAppliedAt = proposal.applied_at
    ? formatLocalDateTime(proposal.applied_at) || proposal.applied_at
    : '';

  return (
    <div
      className={`mt-3 relative overflow-hidden rounded-xl bg-[#070d16]/85 backdrop-blur-md border ${tint.border} shadow-[0_6px_24px_rgba(0,0,0,0.32),inset_0_1px_0_rgba(255,255,255,0.04)]`}
    >
      <div
        aria-hidden="true"
        className={`h-[2px] w-full bg-gradient-to-r ${tint.accentBar}`}
      />
      <div className="p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className={`pio-badge text-[11px] shrink-0 ${tint.badge}`}>
              <Icon size={12} className={tint.icon} aria-hidden="true" />
              {meta.label}
            </span>
            {targetLabel && (
              <span className="text-xs font-medium text-slate-200 truncate" title={targetLabel}>
                {targetLabel}
              </span>
            )}
          </div>
          {applied && (
            <span className="pio-badge bg-emerald-500/[0.12] border-emerald-500/30 text-emerald-300 text-[11px] shrink-0">
              <CheckCircle2 size={12} aria-hidden="true" />
              <span>Applied{formattedAppliedAt ? ` · ${formattedAppliedAt}` : ''}</span>
            </span>
          )}
        </div>

        {diffItems.length > 0 && (
          <div className="pio-panel p-2.5 space-y-1.5">
            {diffItems.map((item, i) =>
              item.kind === 'change' ? (
                <div
                  key={`${item.key ?? 'change'}-${i}`}
                  className="flex flex-wrap items-center gap-1.5 font-mono text-xs"
                >
                  <span className="text-slate-400 mr-1">{item.key}:</span>
                  {item.beforeText !== undefined && (
                    <>
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-red-500/10 border border-red-500/25 text-red-300 line-through decoration-red-400/50 break-all">
                        {item.beforeText}
                      </span>
                      <ArrowRight size={12} className="text-slate-500 shrink-0" aria-hidden="true" />
                    </>
                  )}
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-emerald-500/[0.12] border border-emerald-500/30 text-emerald-300 font-medium break-all">
                    {item.afterText}
                  </span>
                </div>
              ) : (
                <p
                  key={`note-${i}`}
                  className="font-mono text-xs text-slate-200 whitespace-pre-wrap break-words leading-relaxed"
                >
                  {item.afterText}
                </p>
              ),
            )}
          </div>
        )}

        {proposal.rationale && (
          <p className="text-xs text-slate-400 leading-relaxed">{proposal.rationale}</p>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-xs text-red-300"
          >
            <AlertTriangle size={13} className="shrink-0 mt-0.5 text-red-400" aria-hidden="true" />
            <span className="break-words">{error}</span>
          </div>
        )}

        {!applied && (
          <div className="flex items-center justify-end pt-0.5">
            <button
              type="button"
              onClick={apply}
              disabled={applying}
              className="pio-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs"
            >
              {applying ? (
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              ) : (
                <Wand2 size={12} aria-hidden="true" />
              )}
              {applying ? 'Applying...' : 'Apply Proposal'}
            </button>
          </div>
        )}
      </div>
      {confirmDialog}
    </div>
  );
}
