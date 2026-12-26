import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { api } from '../hooks/useApi';
import type {
  GrowDetail as GrowDetailType,
  Timepoint,
  CheckField,
  Camera as CameraType,
  AiReviewConfig,
  ProtocolPhase,
} from '../types';
import { TimepointEntry } from './TimepointEntry';
import { MediaGallery } from './MediaGallery';
import { useConfirm } from './ConfirmDialog';
import { toast } from '../stores/toastStore';
import { formatLocalDateOnly, formatLocalDateTime } from '../utils/time';
import { safeParseArray } from '../utils/format';
import {
  ArrowLeft,
  Plus,
  Clock,
  CheckCircle2,
  Circle,
  FlaskConical,
  Camera,
  Leaf,
  Scissors,
  Eye,
  ListChecks,
  Wand2,
  Trash2,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  Sparkles,
  X,
  RefreshCw,
  Calendar,
  Dna,
  Beaker,
  Layers,
  Check,
  Image as ImageIcon,
  Loader2,
  type LucideIcon,
} from 'lucide-react';

const PAGE_SIZE = 30;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const NON_NEG_INT_RE = /^\d+$/;
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})/;

const TYPE_ICONS: Record<string, LucideIcon> = {
  observation: Eye,
  measurement: FlaskConical,
  task: ListChecks,
  feeding: Leaf,
  harvest: Scissors,
  photo: Camera,
};

const TYPE_STYLES: Record<string, { text: string; pill: string; iconWrap: string }> = {
  observation: {
    text: 'text-sky-400',
    pill: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    iconWrap: 'bg-sky-500/15 border-sky-500/25',
  },
  measurement: {
    text: 'text-violet-400',
    pill: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
    iconWrap: 'bg-violet-500/15 border-violet-500/25',
  },
  task: {
    text: 'text-amber-400',
    pill: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    iconWrap: 'bg-amber-500/15 border-amber-500/25',
  },
  feeding: {
    text: 'text-emerald-400',
    pill: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    iconWrap: 'bg-emerald-500/15 border-emerald-500/25',
  },
  harvest: {
    text: 'text-orange-400',
    pill: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
    iconWrap: 'bg-orange-500/15 border-orange-500/25',
  },
  photo: {
    text: 'text-pink-400',
    pill: 'bg-pink-500/15 text-pink-300 border-pink-500/30',
    iconWrap: 'bg-pink-500/15 border-pink-500/25',
  },
};

const GROW_STATUS_STYLE: Record<
  string,
  { label: string; accent: string; badge: string; dot: string }
> = {
  active: {
    label: 'Active',
    accent: 'from-emerald-400 via-emerald-500 to-teal-400',
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    dot: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]',
  },
  planning: {
    label: 'Planning',
    accent: 'from-cyan-400 via-sky-500 to-blue-400',
    badge: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    dot: 'bg-cyan-400',
  },
  completed: {
    label: 'Completed',
    accent: 'from-violet-400 via-purple-500 to-indigo-400',
    badge: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
    dot: 'bg-violet-400',
  },
  archived: {
    label: 'Archived',
    accent: 'from-slate-500 to-slate-600',
    badge: 'bg-slate-500/15 text-slate-400 border-slate-500/25',
    dot: 'bg-slate-500',
  },
};

const STATUS_NODE: Record<string, string> = {
  pending: 'bg-[#0b121c] border border-white/15',
  completed: 'bg-emerald-500/20 border border-emerald-400/50 shadow-[0_0_12px_-2px_rgba(52,211,153,0.5)]',
  overdue: 'bg-red-500/20 border border-red-400/50 shadow-[0_0_12px_-2px_rgba(248,113,113,0.5)]',
  skipped: 'bg-slate-800/70 border border-white/10',
};

type TimelineFilter = 'all' | 'pending' | 'overdue' | 'completed' | 'skipped';

interface PhaseFormState {
  name: string;
  start_day: string;
  end_day: string;
  description: string;
  check_times: string;
}

interface TemplateFormState {
  title: string;
  type: Timepoint['type'];
  description: string;
  checks: CheckField[];
  camera_id: string;
  ai_config: AiReviewConfig;
}

const INITIAL_PHASE_FORM: PhaseFormState = {
  name: '',
  start_day: '0',
  end_day: '',
  description: '',
  check_times: '09:00',
};

const INITIAL_TPL_FORM: TemplateFormState = {
  title: '',
  type: 'measurement',
  description: '',
  checks: [],
  camera_id: '',
  ai_config: { enabled: false, prompt: '', temperature: 0.7, include_visual: true, notify: true },
};

function parseAiConfig(raw: string | null | undefined): AiReviewConfig | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as AiReviewConfig;
    }
  } catch {
    // Ignore malformed AI config JSON.
  }
  return null;
}

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function computeLocalGrowDay(startDate: string, endDate?: string | null): number | null {
  if (!startDate) return null;
  const match = YMD_RE.exec(startDate.trim());
  if (!match) return null;
  const startLocal = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(startLocal.getTime())) return null;

  let refLocal: Date;
  const endMatch = endDate ? YMD_RE.exec(endDate.trim()) : null;
  if (endMatch) {
    refLocal = new Date(Number(endMatch[1]), Number(endMatch[2]) - 1, Number(endMatch[3]));
  } else {
    const now = new Date();
    refLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  return Math.round((refLocal.getTime() - startLocal.getTime()) / 86_400_000);
}

function findActivePhaseId(
  phases: ProtocolPhase[],
  growDay: number | null,
  status: GrowDetailType['status'],
): string | null {
  if (phases.length === 0 || growDay === null || growDay < 0) return null;
  if (status === 'completed' || status === 'archived') return null;

  let activeId: string | null = null;
  for (const phase of phases) {
    const withinStart = growDay >= phase.start_day;
    const withinEnd = phase.end_day === null || growDay <= phase.end_day;
    if (withinStart && withinEnd) {
      activeId = phase.id;
    }
  }
  return activeId;
}

interface Props {
  growId: string;
  onBack: () => void;
}

export function GrowDetail({ growId, onBack }: Props) {
  const { confirm, dialog } = useConfirm();
  const [grow, setGrow] = useState<GrowDetailType | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const [activeTab, setActiveTab] = useState<'timeline' | 'protocol' | 'media'>('protocol');
  const [selectedTp, setSelectedTp] = useState<string | null>(null);
  const [expandedPhase, setExpandedPhase] = useState<string | null>(null);
  const [showPhaseForm, setShowPhaseForm] = useState(false);
  const [phaseError, setPhaseError] = useState<string | null>(null);
  const [showTplForm, setShowTplForm] = useState<string | null>(null);
  const [tplError, setTplError] = useState<string | null>(null);
  const [tlFilter, setTlFilter] = useState<TimelineFilter>('pending');
  const [tlVisible, setTlVisible] = useState(PAGE_SIZE);

  const [cameras, setCameras] = useState<CameraType[]>([]);
  const [phaseForm, setPhaseForm] = useState<PhaseFormState>(INITIAL_PHASE_FORM);
  const [tplForm, setTplForm] = useState<TemplateFormState>(INITIAL_TPL_FORM);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.grows.get(growId, signal);
      if (signal?.aborted || !mountedRef.current) return;
      setGrow(data);
    } catch (err) {
      if (signal?.aborted || !mountedRef.current) return;
      setLoadError(getErrorMessage(err, 'Failed to load grow details.'));
    } finally {
      if (!signal?.aborted && mountedRef.current) {
        setLoading(false);
      }
    }
  }, [growId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => {
      controller.abort();
    };
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    api.cameras
      .list(controller.signal)
      .then((list) => {
        if (!controller.signal.aborted && mountedRef.current) {
          setCameras(list.filter((c) => Boolean(c.enabled)));
        }
      })
      .catch(() => {});
    return () => {
      controller.abort();
    };
  }, []);

  const growDay = useMemo(() => {
    if (!grow) return null;
    return computeLocalGrowDay(
      grow.start_date,
      grow.status === 'completed' || grow.status === 'archived' ? grow.end_date : null,
    );
  }, [grow]);

  const sortedPhases = useMemo(() => {
    if (!grow) return [];
    return [...grow.phases].sort((a, b) => a.order_index - b.order_index || a.start_day - b.start_day);
  }, [grow]);

  const activePhaseId = useMemo(() => {
    if (!grow) return null;
    return findActivePhaseId(sortedPhases, growDay, grow.status);
  }, [grow, sortedPhases, growDay]);

  const activePhase = useMemo(
    () => (activePhaseId ? sortedPhases.find((p) => p.id === activePhaseId) ?? null : null),
    [sortedPhases, activePhaseId],
  );

  if (selectedTp) {
    return (
      <TimepointEntry
        timepointId={selectedTp}
        onBack={() => {
          setSelectedTp(null);
          void load();
        }}
      />
    );
  }

  if (loading && !grow) {
    return (
      <div className="space-y-6 pio-page-enter" aria-label="Loading grow details">
        <div className="pio-card overflow-hidden">
          <div className="h-1 w-full pio-shimmer" />
          <div className="p-6 space-y-5">
            <div className="flex items-center justify-between gap-3">
              <div className="h-8 w-24 rounded-xl pio-shimmer" />
              <div className="h-8 w-28 rounded-xl pio-shimmer" />
            </div>
            <div className="space-y-2">
              <div className="h-7 w-64 rounded-lg pio-shimmer" />
              <div className="flex gap-2">
                <div className="h-6 w-24 rounded-lg pio-shimmer" />
                <div className="h-6 w-28 rounded-lg pio-shimmer" />
                <div className="h-6 w-32 rounded-lg pio-shimmer" />
              </div>
            </div>
            <div className="pio-panel p-4 space-y-2">
              <div className="h-3.5 w-40 rounded pio-shimmer" />
              <div className="h-2 w-full rounded-full pio-shimmer" />
            </div>
          </div>
        </div>
        <div className="pio-card p-5 space-y-3">
          <div className="h-4 w-44 rounded pio-shimmer" />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="h-20 rounded-xl pio-shimmer" />
            <div className="h-20 rounded-xl pio-shimmer" />
            <div className="h-20 rounded-xl pio-shimmer" />
          </div>
        </div>
      </div>
    );
  }

  if (loadError && !grow) {
    return (
      <div className="space-y-6 pio-page-enter">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to grows"
            className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
          >
            <ArrowLeft size={14} aria-hidden="true" /> Grows
          </button>
          <h2 className="text-lg font-semibold text-slate-100">Grow Details</h2>
        </div>
        <div className="pio-card border-red-500/25 p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-red-500/15 border border-red-500/25 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6 text-red-400" aria-hidden="true" />
          </div>
          <p className="text-sm text-red-200 max-w-md mx-auto">{loadError}</p>
          <div className="flex items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={onBack}
              className="pio-btn-secondary px-4 py-2 rounded-xl text-sm font-medium"
            >
              Back to Grows
            </button>
            <button
              type="button"
              onClick={() => void load()}
              className="pio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm"
            >
              <RefreshCw size={14} aria-hidden="true" /> Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!grow) return null;

  const phaseTemplates = (phaseId: string) =>
    (grow.templates || []).filter((t) => t.phase_id === phaseId);

  const addPhase = async () => {
    if (saving) return;
    setPhaseError(null);
    setBanner(null);

    const trimmedName = phaseForm.name.trim();
    if (!trimmedName) {
      setPhaseError('Phase name is required.');
      return;
    }

    const startDayTrimmed = phaseForm.start_day.trim();
    if (!NON_NEG_INT_RE.test(startDayTrimmed)) {
      setPhaseError('Start day must be a non-negative whole number.');
      return;
    }
    const startDay = Number(startDayTrimmed);

    let endDay: number | null = null;
    const endDayTrimmed = phaseForm.end_day.trim();
    if (endDayTrimmed !== '') {
      if (!NON_NEG_INT_RE.test(endDayTrimmed)) {
        setPhaseError('End day must be a non-negative whole number.');
        return;
      }
      endDay = Number(endDayTrimmed);
      if (endDay < startDay) {
        setPhaseError('End day must be greater than or equal to start day.');
        return;
      }
    }

    const times = phaseForm.check_times
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    if (times.length === 0) {
      setPhaseError('Enter at least one check time in HH:MM format (e.g. 09:00).');
      return;
    }
    const invalidTime = times.find((t) => !HHMM_RE.test(t));
    if (invalidTime) {
      setPhaseError(`Invalid check time "${invalidTime}". Use 24-hour HH:MM format (00:00–23:59).`);
      return;
    }

    setSaving(true);
    try {
      await api.grows.addPhase(growId, {
        name: trimmedName,
        start_day: startDay,
        end_day: endDay,
        description: phaseForm.description.trim() || null,
        order_index: grow.phases.length,
        check_times: times,
        check_cadence_hours: 24 / times.length,
      });
      setShowPhaseForm(false);
      setPhaseForm(INITIAL_PHASE_FORM);
      setPhaseError(null);
      setBanner({ type: 'success', text: `Added phase "${trimmedName}".` });
      toast.success('Phase added', `"${trimmedName}" added to protocol.`);
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to add phase.');
      setPhaseError(msg);
      toast.error('Failed to add phase', msg);
    } finally {
      setSaving(false);
    }
  };

  const addTemplate = async (phaseId: string) => {
    if (saving) return;
    setTplError(null);
    setBanner(null);

    const trimmedTitle = tplForm.title.trim();
    if (!trimmedTitle) {
      setTplError('Template title is required.');
      return;
    }

    for (let i = 0; i < tplForm.checks.length; i += 1) {
      if (!tplForm.checks[i].field_name.trim()) {
        setTplError(`Required check #${i + 1} must have a non-empty field name.`);
        return;
      }
    }

    const cleanedChecks: CheckField[] = tplForm.checks.map((ck) => ({
      field_name: ck.field_name.trim(),
      field_type: ck.field_type,
      unit: ck.unit.trim(),
    }));

    setSaving(true);
    try {
      await api.grows.addTemplate(growId, phaseId, {
        title: trimmedTitle,
        type: tplForm.type,
        description: tplForm.description.trim() || undefined,
        required_checks: cleanedChecks,
        order_index: phaseTemplates(phaseId).length,
        camera_id: tplForm.type === 'photo' && tplForm.camera_id ? tplForm.camera_id : undefined,
        ai_config: tplForm.ai_config.enabled ? tplForm.ai_config : undefined,
      });
      setShowTplForm(null);
      setTplForm(INITIAL_TPL_FORM);
      setTplError(null);
      setBanner({ type: 'success', text: `Added template "${trimmedTitle}".` });
      toast.success('Template added', `"${trimmedTitle}" configured for phase.`);
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to add template.');
      setTplError(msg);
      toast.error('Failed to add template', msg);
    } finally {
      setSaving(false);
    }
  };

  const deleteTemplate = async (tplId: string, tplTitle: string) => {
    if (saving) return;
    const accepted = await confirm({
      title: `Delete template "${tplTitle}"?`,
      description: 'This removes the template from this protocol phase. Already generated timepoints will remain.',
      confirmLabel: 'Delete Template',
      variant: 'danger',
    });
    if (!accepted) return;

    setSaving(true);
    setBanner(null);
    try {
      await api.grows.deleteTemplate(growId, tplId);
      setBanner({ type: 'success', text: `Deleted template "${tplTitle}".` });
      toast.success('Template deleted', `Removed "${tplTitle}".`);
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to delete template.');
      setBanner({ type: 'error', text: msg });
      toast.error('Failed to delete template', msg);
    } finally {
      setSaving(false);
    }
  };

  const deletePhase = async (phaseId: string, phaseName: string, templateCount: number) => {
    if (saving) return;
    const accepted = await confirm({
      title: `Delete phase "${phaseName}"?`,
      description:
        templateCount > 0
          ? `This will permanently delete this phase and all ${templateCount} template${templateCount !== 1 ? 's' : ''} inside it.`
          : 'This will permanently delete this protocol phase.',
      confirmLabel: 'Delete Phase',
      variant: 'danger',
    });
    if (!accepted) return;

    setSaving(true);
    setBanner(null);
    try {
      await api.grows.deletePhase(growId, phaseId);
      if (expandedPhase === phaseId) setExpandedPhase(null);
      setBanner({ type: 'success', text: `Deleted phase "${phaseName}".` });
      toast.success('Phase deleted', `Removed "${phaseName}".`);
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to delete phase.');
      setBanner({ type: 'error', text: msg });
      toast.error('Failed to delete phase', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteGrow = async () => {
    if (saving) return;
    const accepted = await confirm({
      title: `Delete grow "${grow.name}"?`,
      description:
        'This will permanently delete this grow along with its protocol phases, templates, scheduled timepoints, and recorded entries. This cannot be undone.',
      confirmLabel: 'Delete Grow',
      variant: 'danger',
    });
    if (!accepted) return;

    setSaving(true);
    setBanner(null);
    try {
      await api.grows.delete(growId);
      toast.success('Grow deleted', `Removed "${grow.name}".`);
      onBack();
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to delete grow.');
      setBanner({ type: 'error', text: msg });
      toast.error('Failed to delete grow', msg);
      setSaving(false);
    }
  };

  const handleDefaultProtocol = async () => {
    if (saving) return;
    const hasExistingPhases = grow.phases.length > 0;
    if (hasExistingPhases) {
      const accepted = await confirm({
        title: 'Add default protocol phases?',
        description:
          'This will append the standard aeroponic phases and templates alongside your existing phases.',
        confirmLabel: 'Add Default Protocol',
        variant: 'primary',
      });
      if (!accepted) return;
    }

    setSaving(true);
    setBanner(null);
    try {
      await api.grows.defaultProtocol(growId, hasExistingPhases ? { force: true } : undefined);
      setBanner({ type: 'success', text: 'Default protocol phases added.' });
      toast.success('Default protocol applied', 'Standard aeroponic phases and templates added.');
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to apply default protocol.');
      setBanner({ type: 'error', text: msg });
      toast.error('Protocol error', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleGenerate = async () => {
    if (saving) return;
    const openCount = grow.timepoints.filter((t) => t.status === 'pending' || t.status === 'overdue').length;
    const accepted = await confirm({
      title: 'Generate timepoints from protocol?',
      description:
        openCount > 0
          ? `This will clear all ${openCount} existing pending and overdue timepoint${openCount !== 1 ? 's' : ''} and regenerate fresh schedules from your protocol templates. Completed and skipped timepoints will be kept.`
          : 'This will create scheduled timepoints for all phases and templates in this grow.',
      confirmLabel: 'Generate Timepoints',
      variant: openCount > 0 ? 'danger' : 'primary',
    });
    if (!accepted) return;

    setSaving(true);
    setBanner(null);
    try {
      const result = await api.grows.generateTimepoints(growId, { clear_pending: true });
      const msg = `Generated ${result.generated} timepoint${result.generated !== 1 ? 's' : ''} from protocol templates.`;
      setBanner({ type: 'success', text: msg });
      toast.success('Timepoints generated', msg);
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to generate timepoints.');
      setBanner({ type: 'error', text: msg });
      toast.error('Generation failed', msg);
    } finally {
      setSaving(false);
    }
  };

  const updateTpStatus = async (tp: Timepoint, status: Timepoint['status']) => {
    if (saving) return;
    setSaving(true);
    setBanner(null);
    try {
      await api.timepoints.update(tp.id, {
        scheduled_at: tp.scheduled_at,
        title: tp.title,
        description: tp.description,
        type: tp.type,
        status,
      });
      toast.success('Timepoint updated', `Marked "${tp.title}" as ${status}.`);
      await load();
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to update timepoint status.');
      setBanner({ type: 'error', text: msg });
      toast.error('Update failed', msg);
    } finally {
      setSaving(false);
    }
  };

  const addCheckField = () => {
    setTplForm((prev) => ({
      ...prev,
      checks: [...prev.checks, { field_name: '', field_type: 'number', unit: '' }],
    }));
  };

  const updateCheck = (idx: number, upd: Partial<CheckField>) => {
    setTplForm((prev) => {
      const checks = [...prev.checks];
      checks[idx] = { ...checks[idx], ...upd };
      return { ...prev, checks };
    });
  };

  const removeCheck = (idx: number) => {
    setTplForm((prev) => ({
      ...prev,
      checks: prev.checks.filter((_, i) => i !== idx),
    }));
  };

  const pendingOnlyCount = grow.timepoints.filter((t) => t.status === 'pending').length;
  const overdueCount = grow.timepoints.filter((t) => t.status === 'overdue').length;
  const completedCount = grow.timepoints.filter((t) => t.status === 'completed').length;
  const totalTimepoints = grow.timepoints.length;
  const completionPct =
    totalTimepoints > 0 ? Math.min(100, Math.round((completedCount / totalTimepoints) * 100)) : 0;

  const statusMeta = GROW_STATUS_STYLE[grow.status] ?? GROW_STATUS_STYLE.archived;
  const dayCounterLabel =
    growDay === null ? null : growDay < 0 ? `T-${Math.abs(growDay)}d` : `Day ${growDay}`;

  return (
    <div className="space-y-6 pio-page-enter">
      {dialog}

      {/* Elevated Grow Hero Banner */}
      <div className="pio-card relative overflow-hidden">
        <div
          aria-hidden="true"
          className={`h-1 w-full bg-gradient-to-r ${statusMeta.accent}`}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-24 w-72 h-72 rounded-full bg-emerald-500/[0.07] blur-3xl"
        />

        <div className="relative p-5 sm:p-6 space-y-5">
          {/* Top action row */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onBack}
                aria-label="Back to grows"
                className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
              >
                <ArrowLeft size={14} aria-hidden="true" />
                Grows
              </button>
              <span className={`pio-badge ${statusMeta.badge}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${statusMeta.dot}`} aria-hidden="true" />
                {statusMeta.label}
              </span>
              {dayCounterLabel && (
                <span className="pio-badge bg-emerald-500/15 border-emerald-500/35 text-emerald-200 font-mono font-semibold">
                  {dayCounterLabel}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleDeleteGrow()}
              disabled={saving}
              aria-label={`Delete grow ${grow.name}`}
              className="pio-btn-danger inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
            >
              <Trash2 size={13} aria-hidden="true" />
              <span className="hidden sm:inline">Delete Grow</span>
            </button>
          </div>

          {/* Grow identity & metadata */}
          <div className="space-y-2.5">
            <h2 className="text-xl sm:text-2xl font-semibold text-slate-50 tracking-tight break-words">
              {grow.name}
            </h2>
            {grow.description && (
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed max-w-3xl">
                {grow.description}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {grow.strain && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/[0.08] border border-emerald-500/20 text-xs text-emerald-200">
                  <Dna size={12} className="text-emerald-400" aria-hidden="true" />
                  {grow.strain}
                </span>
              )}
              {grow.grow_medium && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-cyan-500/[0.08] border border-cyan-500/20 text-xs text-cyan-200 capitalize">
                  <Beaker size={12} className="text-cyan-400" aria-hidden="true" />
                  {grow.grow_medium}
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-slate-300 font-mono">
                <Calendar size={12} className="text-slate-400" aria-hidden="true" />
                Started {formatLocalDateOnly(grow.start_date)}
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-slate-300 font-mono">
                <Layers size={12} className="text-slate-400" aria-hidden="true" />
                {grow.phases.length} {grow.phases.length === 1 ? 'phase' : 'phases'}
              </span>
            </div>
          </div>

          {/* Completion Progress Bar */}
          <div className="pio-panel p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <CheckCircle2 size={14} className="text-emerald-400 shrink-0" aria-hidden="true" />
                <span className="font-medium text-slate-200">Timepoint Completion</span>
                <span className="font-mono text-slate-400">
                  {completedCount} / {totalTimepoints}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {overdueCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('timeline');
                      setTlFilter('overdue');
                      setTlVisible(PAGE_SIZE);
                    }}
                    className="pio-badge bg-red-500/15 border-red-500/35 text-red-300 hover:bg-red-500/25 transition-colors font-mono"
                  >
                    <AlertTriangle size={11} aria-hidden="true" />
                    {overdueCount} overdue
                  </button>
                )}
                {pendingOnlyCount > 0 && (
                  <span className="pio-badge bg-white/[0.04] border-white/[0.09] text-slate-300 font-mono">
                    {pendingOnlyCount} pending
                  </span>
                )}
                <span className="font-mono text-xs font-semibold text-emerald-300">
                  {completionPct}%
                </span>
              </div>
            </div>
            <div
              role="progressbar"
              aria-valuenow={completionPct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Grow timepoint completion"
              className="h-2 w-full rounded-full bg-white/[0.06] overflow-hidden"
            >
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500 via-emerald-400 to-teal-300 shadow-[0_0_12px_rgba(16,185,129,0.55)] transition-all duration-500"
                style={{ width: `${completionPct}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Visual Horizontal Protocol Phase Stepper */}
      {sortedPhases.length > 0 && (
        <div className="pio-card p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FlaskConical size={15} className="text-emerald-400" aria-hidden="true" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Protocol Phase Progression
              </h3>
            </div>
            {activePhase ? (
              <span className="pio-badge bg-emerald-500/15 border-emerald-500/35 text-emerald-200 text-[11px]">
                <span className="relative flex h-2 w-2" aria-hidden="true">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 motion-reduce:hidden" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
                </span>
                Active: {activePhase.name}
              </span>
            ) : grow.status === 'completed' ? (
              <span className="pio-badge bg-violet-500/15 border-violet-500/30 text-violet-200 text-[11px]">
                All phases complete
              </span>
            ) : null}
          </div>

          <div className="overflow-x-auto scrollbar-thin pb-1">
            <ol className="flex items-stretch min-w-max gap-0">
              {sortedPhases.map((phase, idx) => {
                const isActive = phase.id === activePhaseId;
                const isPast =
                  grow.status === 'completed' ||
                  (!isActive && growDay !== null && phase.end_day !== null && growDay > phase.end_day);
                const tplCount = phaseTemplates(phase.id).length;

                return (
                  <li key={phase.id} className="flex items-center">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('protocol');
                        setExpandedPhase(phase.id);
                      }}
                      className={`group relative flex flex-col justify-between text-left px-4 py-3 rounded-xl border min-w-[168px] max-w-[220px] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                        isActive
                          ? 'bg-emerald-500/[0.12] border-emerald-400/50 shadow-[0_0_26px_-8px_rgba(16,185,129,0.55)]'
                          : isPast
                            ? 'bg-emerald-500/[0.04] border-emerald-500/20 hover:border-emerald-500/35'
                            : 'bg-white/[0.025] border-white/[0.07] hover:border-white/[0.16] hover:bg-white/[0.04]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 w-full mb-1.5">
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-mono font-semibold border ${
                              isActive
                                ? 'bg-emerald-500 text-slate-950 border-emerald-300 shadow-[0_0_10px_rgba(52,211,153,0.7)]'
                                : isPast
                                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                  : 'bg-white/[0.05] text-slate-400 border-white/[0.1]'
                            }`}
                          >
                            {isPast ? <Check size={11} aria-hidden="true" /> : idx + 1}
                          </span>
                          <span
                            className={`text-[10px] font-mono uppercase tracking-wider ${
                              isActive
                                ? 'text-emerald-300 font-semibold'
                                : isPast
                                  ? 'text-emerald-400/80'
                                  : 'text-slate-500'
                            }`}
                          >
                            {isActive ? 'Current' : isPast ? 'Done' : `Phase ${idx + 1}`}
                          </span>
                        </span>
                        <span className="font-mono text-[10px] text-slate-400">
                          {tplCount}t
                        </span>
                      </div>

                      <span
                        className={`text-sm font-semibold truncate w-full ${
                          isActive ? 'text-emerald-100' : 'text-slate-200 group-hover:text-white'
                        }`}
                      >
                        {phase.name}
                      </span>

                      <span
                        className={`text-[11px] font-mono mt-1 ${
                          isActive ? 'text-emerald-300/90' : 'text-slate-500'
                        }`}
                      >
                        Day {phase.start_day}
                        {phase.end_day != null ? `–${phase.end_day}` : '+'}
                      </span>
                    </button>

                    {idx < sortedPhases.length - 1 && (
                      <div
                        aria-hidden="true"
                        className={`w-6 sm:w-8 h-0.5 shrink-0 ${
                          isPast
                            ? 'bg-gradient-to-r from-emerald-500/70 to-emerald-400/40'
                            : isActive
                              ? 'bg-gradient-to-r from-emerald-400/60 to-white/10'
                              : 'bg-white/[0.08]'
                        }`}
                      />
                    )}
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      )}

      {/* Alerts / Banners */}
      {loadError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-950/40 px-4 py-3 text-sm text-red-200"
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="pio-btn-danger inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs"
          >
            <RefreshCw size={12} aria-hidden="true" /> Retry
          </button>
        </div>
      )}

      {banner && (
        <div
          role={banner.type === 'error' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm backdrop-blur-md ${
            banner.type === 'error'
              ? 'border-red-500/30 bg-red-950/40 text-red-200'
              : 'border-emerald-500/30 bg-emerald-950/35 text-emerald-200'
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            aria-label="Dismiss message"
            className="p-1 rounded-lg opacity-70 hover:opacity-100 hover:bg-white/[0.06] transition-colors"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Sleek Segmented Tab Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Grow sections"
          className="pio-panel p-1.5 inline-flex flex-wrap items-center gap-1 w-full sm:w-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'protocol'}
            onClick={() => setActiveTab('protocol')}
            className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
              activeTab === 'protocol'
                ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/35 shadow-[0_0_18px_-6px_rgba(16,185,129,0.5)]'
                : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04] border border-transparent'
            }`}
          >
            <FlaskConical size={14} aria-hidden="true" />
            <span>Protocol</span>
            <span className="font-mono text-[11px] px-1.5 py-0.5 rounded-full bg-white/[0.07] text-slate-300">
              {grow.phases.length}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'timeline'}
            onClick={() => setActiveTab('timeline')}
            className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
              activeTab === 'timeline'
                ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/35 shadow-[0_0_18px_-6px_rgba(16,185,129,0.5)]'
                : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04] border border-transparent'
            }`}
          >
            <Clock size={14} aria-hidden="true" />
            <span>Timeline</span>
            <span className="font-mono text-[11px] px-1.5 py-0.5 rounded-full bg-white/[0.07] text-slate-300">
              {pendingOnlyCount}
            </span>
            {overdueCount > 0 && (
              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-full bg-red-500/25 text-red-300 border border-red-500/35">
                {overdueCount} overdue
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'media'}
            onClick={() => setActiveTab('media')}
            className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
              activeTab === 'media'
                ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/35 shadow-[0_0_18px_-6px_rgba(16,185,129,0.5)]'
                : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04] border border-transparent'
            }`}
          >
            <ImageIcon size={14} aria-hidden="true" />
            <span>Media</span>
            {grow.media && grow.media.length > 0 && (
              <span className="font-mono text-[11px] px-1.5 py-0.5 rounded-full bg-white/[0.07] text-slate-300">
                {grow.media.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* ===== PROTOCOL TAB ===== */}
      {activeTab === 'protocol' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-400">
              Configure growth stages, daily observation schedules, and automated AI review templates.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleDefaultProtocol()}
                disabled={saving}
                className="pio-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium"
              >
                <Wand2 size={14} aria-hidden="true" /> Default Protocol
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowPhaseForm(true);
                  setPhaseError(null);
                }}
                disabled={saving}
                className="pio-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm"
              >
                <Plus size={14} aria-hidden="true" /> Add Phase
              </button>
              {grow.phases.length > 0 && (grow.templates || []).length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleGenerate()}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium bg-gradient-to-b from-cyan-500 to-sky-600 hover:from-cyan-400 hover:to-sky-500 text-white shadow-[0_1px_2px_rgba(0,0,0,0.4),0_0_20px_-6px_rgba(6,182,212,0.5),inset_0_1px_0_rgba(255,255,255,0.2)] transition-all disabled:opacity-50"
                >
                  <Sparkles size={14} aria-hidden="true" /> Generate Timepoints
                </button>
              )}
            </div>
          </div>

          {showPhaseForm && (
            <div className="pio-card p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-slate-100">New Protocol Phase</h4>
                <button
                  type="button"
                  onClick={() => {
                    setShowPhaseForm(false);
                    setPhaseError(null);
                  }}
                  aria-label="Close new phase form"
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-white/[0.06]"
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>
              {phaseError && (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200"
                >
                  <AlertTriangle size={14} className="shrink-0 text-red-400" aria-hidden="true" />
                  <span>{phaseError}</span>
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3.5">
                <label className="space-y-1.5">
                  <span className="text-xs font-medium text-slate-300">Phase Name</span>
                  <input
                    placeholder="e.g. Vegetative"
                    value={phaseForm.name}
                    onChange={(e) => setPhaseForm({ ...phaseForm, name: e.target.value })}
                    className="pio-input w-full px-3 py-2 text-sm"
                  />
                </label>
                <label className="space-y-1.5">
                  <span className="text-xs font-medium text-slate-300">Start Day</span>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    placeholder="0"
                    value={phaseForm.start_day}
                    onChange={(e) => setPhaseForm({ ...phaseForm, start_day: e.target.value })}
                    className="pio-input w-full px-3 py-2 text-sm font-mono"
                  />
                </label>
                <label className="space-y-1.5">
                  <span className="text-xs font-medium text-slate-300">End Day (optional)</span>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    placeholder="Ongoing"
                    value={phaseForm.end_day}
                    onChange={(e) => setPhaseForm({ ...phaseForm, end_day: e.target.value })}
                    className="pio-input w-full px-3 py-2 text-sm font-mono"
                  />
                </label>
                <label className="space-y-1.5">
                  <span className="text-xs font-medium text-slate-300">Check Times (HH:MM)</span>
                  <input
                    placeholder="09:00, 21:00"
                    value={phaseForm.check_times}
                    onChange={(e) => setPhaseForm({ ...phaseForm, check_times: e.target.value })}
                    className="pio-input w-full px-3 py-2 text-sm font-mono"
                  />
                </label>
              </div>
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-300">Description (optional)</span>
                <textarea
                  placeholder="Environmental targets, nutrient ratios, and inspection goals for this phase..."
                  value={phaseForm.description}
                  onChange={(e) => setPhaseForm({ ...phaseForm, description: e.target.value })}
                  className="pio-input w-full px-3 py-2 text-sm resize-none"
                  rows={2}
                />
              </label>
              <div className="flex gap-2.5 justify-end pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setShowPhaseForm(false);
                    setPhaseError(null);
                  }}
                  disabled={saving}
                  className="pio-btn-secondary px-3.5 py-1.5 rounded-xl text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void addPhase()}
                  disabled={saving || !phaseForm.name.trim()}
                  className="pio-btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-sm"
                >
                  {saving && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                  {saving ? 'Adding...' : 'Add Phase'}
                </button>
              </div>
            </div>
          )}

          {sortedPhases.length === 0 ? (
            <div className="pio-card text-center py-14 px-6">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mx-auto mb-3.5">
                <FlaskConical className="w-6 h-6 text-emerald-400/80" aria-hidden="true" />
              </div>
              <p className="text-sm font-medium text-slate-200">No protocol phases defined yet</p>
              <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">
                Use &ldquo;Default Protocol&rdquo; to scaffold a standard aeroponic schedule, or add custom phases tailored to this cultivar.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {sortedPhases.map((phase, i) => {
                const tpls = phaseTemplates(phase.id);
                const expanded = expandedPhase === phase.id;
                const isActive = phase.id === activePhaseId;
                const checkTimes = safeParseArray<string>(phase.check_times).filter(
                  (t): t is string => typeof t === 'string',
                );

                return (
                  <div
                    key={phase.id}
                    className={`pio-card overflow-hidden transition-colors ${
                      isActive ? 'border-emerald-500/40 shadow-[0_0_28px_-10px_rgba(16,185,129,0.3)]' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between hover:bg-white/[0.025] transition-colors">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => setExpandedPhase(expanded ? null : phase.id)}
                        className="flex-1 flex items-center justify-between px-5 py-4 text-left min-w-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-400/70"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`pio-badge font-mono text-[11px] ${
                                isActive
                                  ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/45'
                                  : 'bg-white/[0.05] text-emerald-400 border-white/[0.08]'
                              }`}
                            >
                              Phase {i + 1}
                            </span>
                            <span className="text-sm sm:text-base font-semibold text-slate-100 truncate">
                              {phase.name}
                            </span>
                            {isActive && (
                              <span className="pio-badge bg-emerald-500/15 border-emerald-400/40 text-emerald-300 text-[10px] uppercase tracking-wider">
                                Current Phase
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                            <span className="font-mono text-slate-300">
                              Day {phase.start_day}
                              {phase.end_day != null ? `–${phase.end_day}` : '+'}
                            </span>
                            <span className="text-slate-600">·</span>
                            <span className="font-mono">
                              {checkTimes.length}× daily
                              {checkTimes.length > 0 ? ` (${checkTimes.join(', ')})` : ''}
                            </span>
                            <span className="text-slate-600">·</span>
                            <span>
                              {tpls.length} template{tpls.length !== 1 ? 's' : ''}
                            </span>
                          </div>
                        </div>
                        <span className="ml-3 p-1 rounded-lg bg-white/[0.04] text-slate-400 shrink-0">
                          {expanded ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
                        </span>
                      </button>

                      {/* Sibling delete phase button (no nesting!) */}
                      <button
                        type="button"
                        onClick={() => void deletePhase(phase.id, phase.name, tpls.length)}
                        disabled={saving}
                        aria-label={`Delete phase ${phase.name}`}
                        title="Delete phase"
                        className="mr-4 p-2 rounded-xl text-slate-500 hover:text-red-400 hover:bg-red-500/10 transition-colors disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400/70"
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>

                    {expanded && (
                      <div className="px-5 pb-5 border-t border-white/[0.06] pt-4 space-y-4">
                        {phase.description && (
                          <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                            {phase.description}
                          </p>
                        )}

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                            Timepoint Templates
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setShowTplForm(phase.id);
                              setTplError(null);
                              setTplForm(INITIAL_TPL_FORM);
                            }}
                            disabled={saving}
                            className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-emerald-300 border-emerald-500/25 hover:border-emerald-500/45"
                          >
                            <Plus size={12} aria-hidden="true" /> Add Template
                          </button>
                        </div>

                        {showTplForm === phase.id && (
                          <div className="pio-panel p-4 space-y-3.5 border-white/[0.1]">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-semibold text-slate-200">New Timepoint Template</span>
                              <button
                                type="button"
                                onClick={() => {
                                  setShowTplForm(null);
                                  setTplError(null);
                                }}
                                aria-label="Close template form"
                                className="p-1 text-slate-400 hover:text-slate-200"
                              >
                                <X size={14} aria-hidden="true" />
                              </button>
                            </div>
                            {tplError && (
                              <div
                                role="alert"
                                className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-950/40 px-3 py-2 text-xs text-red-200"
                              >
                                <AlertTriangle size={13} className="shrink-0 text-red-400" aria-hidden="true" />
                                <span>{tplError}</span>
                              </div>
                            )}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <input
                                aria-label="Template title"
                                placeholder="Title (e.g. Daily Reservoir & Root Check)"
                                value={tplForm.title}
                                onChange={(e) => setTplForm({ ...tplForm, title: e.target.value })}
                                className="pio-input px-3 py-2 text-xs sm:text-sm"
                              />
                              <select
                                aria-label="Template type"
                                value={tplForm.type}
                                onChange={(e) => {
                                  const nextType = e.target.value as Timepoint['type'];
                                  setTplForm({
                                    ...tplForm,
                                    type: nextType,
                                    camera_id: nextType === 'photo' ? tplForm.camera_id : '',
                                  });
                                }}
                                className="pio-input px-3 py-2 text-xs sm:text-sm"
                              >
                                <option value="measurement">Measurement</option>
                                <option value="observation">Observation</option>
                                <option value="task">Task</option>
                                <option value="feeding">Feeding</option>
                                <option value="harvest">Harvest</option>
                                <option value="photo">Photo</option>
                              </select>
                            </div>
                            <input
                              aria-label="Template description"
                              placeholder="Description or sampling instructions"
                              value={tplForm.description}
                              onChange={(e) => setTplForm({ ...tplForm, description: e.target.value })}
                              className="pio-input w-full px-3 py-2 text-xs sm:text-sm"
                            />
                            {tplForm.type === 'photo' && cameras.length > 0 && (
                              <label className="block space-y-1">
                                <span className="text-[11px] font-medium text-slate-400 block">
                                  Auto-capture camera (optional)
                                </span>
                                <select
                                  value={tplForm.camera_id}
                                  onChange={(e) => setTplForm({ ...tplForm, camera_id: e.target.value })}
                                  className="pio-input w-full px-3 py-2 text-xs sm:text-sm"
                                >
                                  <option value="">None (manual photo)</option>
                                  {cameras.map((c) => (
                                    <option key={c.id} value={c.id}>
                                      {c.name}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}

                            {/* AI Review Configuration */}
                            <div className="rounded-xl border border-violet-500/25 bg-violet-500/[0.04] p-3.5 space-y-2.5">
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={tplForm.ai_config.enabled}
                                  onChange={(e) =>
                                    setTplForm({
                                      ...tplForm,
                                      ai_config: { ...tplForm.ai_config, enabled: e.target.checked },
                                    })
                                  }
                                  className="rounded bg-[#070c14] border-white/20 text-violet-500 focus:ring-violet-500/30"
                                />
                                <Sparkles size={13} className="text-violet-400" aria-hidden="true" />
                                <span className="text-xs font-medium text-slate-200">
                                  Enable AI review at this timepoint
                                </span>
                              </label>
                              {tplForm.ai_config.enabled && (
                                <div className="space-y-3 pt-1 pl-6">
                                  <label className="block space-y-1">
                                    <span className="text-[11px] text-slate-400 block">
                                      Instructions for the AI reviewer
                                    </span>
                                    <textarea
                                      value={tplForm.ai_config.prompt || ''}
                                      onChange={(e) =>
                                        setTplForm({
                                          ...tplForm,
                                          ai_config: { ...tplForm.ai_config, prompt: e.target.value },
                                        })
                                      }
                                      placeholder="e.g. Focus on root health and nutrient uptake indicators. Flag any pH drift."
                                      className="pio-input w-full px-3 py-2 text-xs resize-none"
                                      rows={2}
                                    />
                                  </label>
                                  <label className="block space-y-1">
                                    <span className="text-[11px] text-slate-400 block font-mono">
                                      Temperature: {(tplForm.ai_config.temperature ?? 0.7).toFixed(1)}
                                      <span className="text-slate-500 ml-1.5 font-sans">
                                        (
                                        {(tplForm.ai_config.temperature ?? 0.7) <= 0.3
                                          ? 'Precise'
                                          : (tplForm.ai_config.temperature ?? 0.7) >= 0.8
                                            ? 'Creative'
                                            : 'Balanced'}
                                        )
                                      </span>
                                    </span>
                                    <input
                                      type="range"
                                      min="0"
                                      max="1"
                                      step="0.1"
                                      value={tplForm.ai_config.temperature ?? 0.7}
                                      onChange={(e) =>
                                        setTplForm({
                                          ...tplForm,
                                          ai_config: {
                                            ...tplForm.ai_config,
                                            temperature: parseFloat(e.target.value),
                                          },
                                        })
                                      }
                                      className="w-full h-1.5 rounded-lg appearance-none bg-white/10 accent-violet-500"
                                    />
                                    <div className="flex justify-between text-[10px] text-slate-500">
                                      <span>Precise</span>
                                      <span>Creative</span>
                                    </div>
                                  </label>
                                  <label className="flex items-center gap-2 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={tplForm.ai_config.include_visual !== false}
                                      onChange={(e) =>
                                        setTplForm({
                                          ...tplForm,
                                          ai_config: { ...tplForm.ai_config, include_visual: e.target.checked },
                                        })
                                      }
                                      className="rounded bg-[#070c14] border-white/20 text-violet-500 focus:ring-violet-500/30"
                                    />
                                    <span className="text-xs text-slate-300">
                                      Analyze latest photo for plant health
                                    </span>
                                  </label>
                                  <label className="flex items-center gap-2 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={tplForm.ai_config.notify !== false}
                                      onChange={(e) =>
                                        setTplForm({
                                          ...tplForm,
                                          ai_config: { ...tplForm.ai_config, notify: e.target.checked },
                                        })
                                      }
                                      className="rounded bg-[#070c14] border-white/20 text-violet-500 focus:ring-violet-500/30"
                                    />
                                    <span className="text-xs text-slate-300">
                                      Notify me when review completes
                                    </span>
                                  </label>
                                </div>
                              )}
                            </div>

                            {/* Required Checks */}
                            <div className="space-y-2">
                              <div className="flex items-center justify-between">
                                <span className="text-[11px] font-medium text-slate-400 uppercase tracking-wider">
                                  Required Checks
                                </span>
                                <button
                                  type="button"
                                  onClick={addCheckField}
                                  className="text-xs font-medium text-emerald-400 hover:text-emerald-300 transition-colors"
                                >
                                  + Add check
                                </button>
                              </div>
                              {tplForm.checks.map((ck, ci) => (
                                <div key={ci} className="flex flex-wrap sm:flex-nowrap gap-2 items-center">
                                  <input
                                    aria-label={`Check ${ci + 1} field name`}
                                    placeholder="Field name (e.g. Reservoir pH)"
                                    value={ck.field_name}
                                    onChange={(e) => updateCheck(ci, { field_name: e.target.value })}
                                    className="pio-input flex-1 min-w-[140px] px-2.5 py-1.5 text-xs"
                                  />
                                  <select
                                    aria-label={`Check ${ci + 1} type`}
                                    value={ck.field_type}
                                    onChange={(e) =>
                                      updateCheck(ci, { field_type: e.target.value as CheckField['field_type'] })
                                    }
                                    className="pio-input px-2.5 py-1.5 text-xs w-28"
                                  >
                                    <option value="number">Number</option>
                                    <option value="text">Text</option>
                                    <option value="boolean">Yes/No</option>
                                    <option value="photo">Photo</option>
                                  </select>
                                  <input
                                    aria-label={`Check ${ci + 1} unit`}
                                    placeholder="Unit"
                                    value={ck.unit}
                                    onChange={(e) => updateCheck(ci, { unit: e.target.value })}
                                    className="pio-input w-20 px-2.5 py-1.5 text-xs font-mono"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => removeCheck(ci)}
                                    aria-label={`Remove check ${ci + 1}`}
                                    className="p-1.5 rounded-lg text-slate-500 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                                  >
                                    <Trash2 size={13} aria-hidden="true" />
                                  </button>
                                </div>
                              ))}
                            </div>

                            <div className="flex gap-2 justify-end pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setShowTplForm(null);
                                  setTplError(null);
                                }}
                                disabled={saving}
                                className="pio-btn-secondary px-3 py-1.5 rounded-xl text-xs font-medium"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => void addTemplate(phase.id)}
                                disabled={saving || !tplForm.title.trim()}
                                className="pio-btn-primary px-3.5 py-1.5 rounded-xl text-xs"
                              >
                                {saving ? 'Adding...' : 'Add Template'}
                              </button>
                            </div>
                          </div>
                        )}

                        {tpls.length === 0 ? (
                          <div className="pio-panel py-6 px-4 text-center">
                            <p className="text-xs text-slate-500">
                              No templates yet — add one to define what checks occur at each scheduled timepoint.
                            </p>
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                            {tpls.map((tpl) => {
                              const checks = safeParseArray<CheckField>(tpl.required_checks);
                              const Icon = TYPE_ICONS[tpl.type] || Circle;
                              const style = TYPE_STYLES[tpl.type] ?? {
                                text: 'text-slate-400',
                                pill: 'bg-white/[0.06] text-slate-300 border-white/10',
                                iconWrap: 'bg-white/[0.05] border-white/10',
                              };
                              const aiCfg = parseAiConfig(tpl.ai_config);

                              return (
                                <div
                                  key={tpl.id}
                                  className="pio-panel p-3.5 flex items-start gap-3 hover:border-white/[0.12] transition-colors"
                                >
                                  <div
                                    className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 mt-0.5 ${style.iconWrap}`}
                                  >
                                    <Icon size={14} className={style.text} aria-hidden="true" />
                                  </div>
                                  <div className="flex-1 min-w-0 space-y-1.5">
                                    <div className="flex items-start justify-between gap-2">
                                      <div className="min-w-0">
                                        <span className="text-sm font-medium text-slate-100 block truncate">
                                          {tpl.title}
                                        </span>
                                        <span className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] uppercase tracking-wider border ${style.pill}`}>
                                          {tpl.type}
                                        </span>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => void deleteTemplate(tpl.id, tpl.title)}
                                        disabled={saving}
                                        aria-label={`Delete template ${tpl.title}`}
                                        className="p-1.5 rounded-lg text-slate-500 hover:text-red-400 hover:bg-red-500/10 disabled:opacity-40 shrink-0 transition-colors"
                                      >
                                        <Trash2 size={13} aria-hidden="true" />
                                      </button>
                                    </div>
                                    {tpl.description && (
                                      <p className="text-xs text-slate-400 leading-relaxed">{tpl.description}</p>
                                    )}
                                    <div className="flex flex-wrap gap-1.5">
                                      {tpl.camera_id && (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-pink-500/10 border border-pink-500/25 text-[10px] text-pink-300">
                                          <Camera size={10} aria-hidden="true" />
                                          {cameras.find((c) => c.id === tpl.camera_id)?.name || tpl.camera_id}
                                        </span>
                                      )}
                                      {aiCfg?.enabled && (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-500/15 border border-violet-500/30 text-[10px] text-violet-300">
                                          <Sparkles size={10} aria-hidden="true" />
                                          AI review
                                          {aiCfg.include_visual !== false && ' · visual'}
                                          {aiCfg.temperature != null &&
                                            aiCfg.temperature !== 0.7 &&
                                            ` · temp ${aiCfg.temperature}`}
                                        </span>
                                      )}
                                    </div>
                                    {checks.length > 0 && (
                                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                                        {checks.map((ck, ci) => (
                                          <span
                                            key={ci}
                                            className="px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.07] text-[11px] text-slate-300 font-mono"
                                          >
                                            {ck.field_name}
                                            {ck.unit ? ` (${ck.unit})` : ''}
                                            <span className="text-slate-500 font-sans"> · {ck.field_type}</span>
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ===== TIMELINE TAB ===== */}
      {activeTab === 'timeline' && (
        <TimelineTab
          timepoints={grow.timepoints}
          filter={tlFilter}
          setFilter={(f) => {
            setTlFilter(f);
            setTlVisible(PAGE_SIZE);
          }}
          visible={tlVisible}
          showMore={() => setTlVisible((v) => v + PAGE_SIZE)}
          onSelect={setSelectedTp}
          onComplete={(tp) => void updateTpStatus(tp, 'completed')}
          saving={saving}
        />
      )}

      {activeTab === 'media' && <MediaGallery growId={growId} />}
    </div>
  );
}

/* ===== Extracted timeline as a separate component to avoid re-rendering the whole tree ===== */

interface TimelineTabProps {
  timepoints: Timepoint[];
  filter: TimelineFilter;
  setFilter: (f: TimelineFilter) => void;
  visible: number;
  showMore: () => void;
  onSelect: (id: string) => void;
  onComplete: (tp: Timepoint) => void;
  saving: boolean;
}

const FILTER_OPTS: { key: TimelineFilter; label: string }[] = [
  { key: 'pending', label: 'Pending' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'completed', label: 'Completed' },
  { key: 'skipped', label: 'Skipped' },
  { key: 'all', label: 'All' },
];

function TimelineTab({
  timepoints,
  filter,
  setFilter,
  visible,
  showMore,
  onSelect,
  onComplete,
  saving,
}: TimelineTabProps) {
  const counts = useMemo(
    () => ({
      all: timepoints.length,
      pending: timepoints.filter((t) => t.status === 'pending').length,
      overdue: timepoints.filter((t) => t.status === 'overdue').length,
      completed: timepoints.filter((t) => t.status === 'completed').length,
      skipped: timepoints.filter((t) => t.status === 'skipped').length,
    }),
    [timepoints],
  );

  const filtered = useMemo(() => {
    if (filter === 'all') return timepoints;
    return timepoints.filter((t) => t.status === filter);
  }, [timepoints, filter]);

  const page = useMemo(() => filtered.slice(0, visible), [filtered, visible]);
  const hasMore = filtered.length > visible;

  if (timepoints.length === 0) {
    return (
      <div className="pio-card text-center py-14 px-6">
        <div className="w-12 h-12 rounded-2xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mx-auto mb-3.5">
          <Clock className="w-6 h-6 text-slate-500" aria-hidden="true" />
        </div>
        <p className="text-sm font-medium text-slate-200">No timepoints scheduled yet</p>
        <p className="text-xs text-slate-400 mt-1">
          Define templates in the Protocol tab, then click &ldquo;Generate Timepoints&rdquo;.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="pio-panel p-1 inline-flex flex-wrap gap-1"
          role="group"
          aria-label="Filter timepoints"
        >
          {FILTER_OPTS.map((f) => {
            const active = filter === f.key;
            const isOverduePill = f.key === 'overdue' && counts.overdue > 0;
            return (
              <button
                key={f.key}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(f.key)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                  active
                    ? isOverduePill
                      ? 'bg-red-500/20 text-red-200 border border-red-500/35'
                      : 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/35'
                    : isOverduePill
                      ? 'text-red-300/80 hover:text-red-200 hover:bg-red-500/10 border border-transparent'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04] border border-transparent'
                }`}
              >
                <span>{f.label}</span>
                <span className="font-mono text-[11px] opacity-80">{counts[f.key]}</span>
              </button>
            );
          })}
        </div>

        {filtered.length > 0 && (
          <p className="text-xs font-mono text-slate-500">
            Showing {page.length} / {filtered.length}
          </p>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="pio-card py-12 text-center">
          <p className="text-sm text-slate-400">No {filter} timepoints</p>
        </div>
      ) : (
        <>
          <div className="relative">
            <div
              aria-hidden="true"
              className="absolute left-[22px] top-3 bottom-3 w-px bg-gradient-to-b from-emerald-500/40 via-white/[0.09] to-transparent"
            />
            <div className="space-y-3">
              {page.map((tp) => (
                <TimelineItem
                  key={tp.id}
                  tp={tp}
                  onSelect={onSelect}
                  onComplete={onComplete}
                  saving={saving}
                />
              ))}
            </div>
          </div>
          {hasMore && (
            <div className="text-center pt-2">
              <button
                type="button"
                onClick={showMore}
                className="pio-btn-secondary px-5 py-2 text-xs sm:text-sm font-medium rounded-xl"
              >
                Load more ({filtered.length - visible} remaining)
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function TimelineItem({
  tp,
  onSelect,
  onComplete,
  saving,
}: {
  tp: Timepoint;
  onSelect: (id: string) => void;
  onComplete: (tp: Timepoint) => void;
  saving: boolean;
}) {
  const Icon = TYPE_ICONS[tp.type] || Circle;
  const style = TYPE_STYLES[tp.type] ?? {
    text: 'text-slate-400',
    pill: 'bg-white/[0.06] text-slate-300 border-white/10',
    iconWrap: 'bg-white/[0.05] border-white/10',
  };
  const nodeClass = STATUS_NODE[tp.status] ?? STATUS_NODE.pending;
  const isOverdue = tp.status === 'overdue';
  const checks = safeParseArray<CheckField>(tp.required_checks);
  const aiCfg = parseAiConfig(tp.ai_config);

  return (
    <div className="relative flex items-start gap-3.5 pl-2">
      <div
        className={`relative z-10 flex items-center justify-center w-7 h-7 rounded-full mt-3.5 shrink-0 ${nodeClass}`}
      >
        {tp.status === 'completed' ? (
          <CheckCircle2 size={14} className="text-emerald-400" aria-hidden="true" />
        ) : isOverdue ? (
          <AlertTriangle size={13} className="text-red-400" aria-hidden="true" />
        ) : (
          <Icon size={13} className={style.text} aria-hidden="true" />
        )}
      </div>

      <div
        className={`flex-1 flex items-start gap-2 rounded-2xl border backdrop-blur-md transition-all ${
          isOverdue
            ? 'bg-red-950/25 border-red-500/30 hover:border-red-400/50 shadow-[0_8px_28px_rgba(0,0,0,0.3)]'
            : 'pio-card-interactive'
        }`}
      >
        <button
          type="button"
          onClick={() => onSelect(tp.id)}
          className="flex-1 p-4 text-left min-w-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 rounded-2xl"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <span className="text-sm font-semibold text-slate-100 truncate">{tp.title}</span>
            <div className="flex items-center gap-1.5 shrink-0">
              {aiCfg?.enabled && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-violet-500/15 border border-violet-500/30 text-violet-300">
                  <Sparkles size={9} aria-hidden="true" /> AI
                </span>
              )}
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] uppercase tracking-wider border ${style.pill}`}
              >
                {tp.type}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400 font-mono">
            <span className="inline-flex items-center gap-1.5">
              <Clock size={11} className={isOverdue ? 'text-red-400' : 'text-slate-500'} aria-hidden="true" />
              {formatLocalDateTime(tp.scheduled_at)}
            </span>
            {tp.completed_at && (
              <span className="text-emerald-400/90">
                Done {formatLocalDateTime(tp.completed_at)}
              </span>
            )}
          </div>

          {checks.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-2.5">
              {checks.map((ck, ci) => (
                <span
                  key={ci}
                  className="px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.07] text-[11px] text-slate-300 font-mono"
                >
                  {ck.field_name}
                  {ck.unit ? ` (${ck.unit})` : ''}
                </span>
              ))}
            </div>
          )}
        </button>

        {/* Sibling Quick Complete Button */}
        {tp.status !== 'completed' && (
          <button
            type="button"
            onClick={() => onComplete(tp)}
            disabled={saving}
            aria-label={`Mark ${tp.title} as completed`}
            className="mt-3.5 mr-3.5 pio-btn-secondary inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium text-emerald-300 border-emerald-500/25 hover:border-emerald-400/50 hover:bg-emerald-500/15 shrink-0"
          >
            <Check size={12} aria-hidden="true" />
            Complete
          </button>
        )}
      </div>
    </div>
  );
}
