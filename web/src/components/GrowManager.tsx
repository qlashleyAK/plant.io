import { useState, useEffect, useCallback, useId, useMemo, useRef } from 'react';
import { api } from '../hooks/useApi';
import type { Grow } from '../types';
import { GrowDetail as GrowDetailView } from './GrowDetail';
import { Modal } from './Modal';
import { useConfirm } from './ConfirmDialog';
import { toast } from '../stores/toastStore';
import { formatLocalDateOnly, todayLocalYmd } from '../utils/time';
import {
  Plus,
  Sprout,
  Calendar,
  ChevronRight,
  Trash2,
  Pencil,
  Check,
  X,
  RefreshCw,
  AlertTriangle,
  Layers,
  Beaker,
  Dna,
  CheckCircle2,
  Loader2,
} from 'lucide-react';

type StatusFilter = 'all' | 'active' | 'planning' | 'completed' | 'archived';

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})/;

const MEDIUM_PRESETS = ['aeroponic', 'hydroponic', 'coco', 'soil'] as const;

interface StatusMeta {
  label: string;
  accentBar: string;
  badgeClass: string;
  dotClass: string;
  dayClass: string;
}

const STATUS_META: Record<Grow['status'], StatusMeta> = {
  active: {
    label: 'Active',
    accentBar: 'from-emerald-400 via-emerald-500 to-teal-400',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    dotClass: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]',
    dayClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  planning: {
    label: 'Planning',
    accentBar: 'from-cyan-400 via-sky-500 to-blue-400',
    badgeClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    dotClass: 'bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.75)]',
    dayClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  },
  completed: {
    label: 'Completed',
    accentBar: 'from-violet-400 via-purple-500 to-indigo-400',
    badgeClass: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
    dotClass: 'bg-violet-400',
    dayClass: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
  },
  archived: {
    label: 'Archived',
    accentBar: 'from-slate-500 via-slate-600 to-slate-500',
    badgeClass: 'bg-slate-500/15 text-slate-400 border-slate-500/25',
    dotClass: 'bg-slate-500',
    dayClass: 'bg-white/[0.05] text-slate-400 border-white/[0.1]',
  },
};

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

function formatDayPill(grow: Grow): string | null {
  const days = computeLocalGrowDay(
    grow.start_date,
    grow.status === 'completed' || grow.status === 'archived' ? grow.end_date : null,
  );
  if (days === null) return null;
  if (days < 0) return `T-${Math.abs(days)}d`;
  return `Day ${days}`;
}

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

interface NewGrowForm {
  name: string;
  strain: string;
  grow_medium: string;
  status: 'active' | 'planning';
  description: string;
  start_date: string;
}

function createInitialForm(): NewGrowForm {
  return {
    name: '',
    strain: '',
    grow_medium: 'aeroponic',
    status: 'active',
    description: '',
    start_date: todayLocalYmd(),
  };
}

export function GrowManager() {
  const { confirm, dialog } = useConfirm();
  const formId = useId();
  const [grows, setGrows] = useState<Grow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<NewGrowForm>(createInitialForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadGrows = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.grows.list(signal);
      if (signal?.aborted || !mountedRef.current) return;
      setGrows(list);
    } catch (err) {
      if (signal?.aborted || !mountedRef.current) return;
      setError(getErrorMessage(err, 'Failed to load grows.'));
    } finally {
      if (!signal?.aborted && mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadGrows(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadGrows]);

  const counts = useMemo(() => {
    const summary = { all: grows.length, active: 0, planning: 0, completed: 0, archived: 0 };
    for (const g of grows) {
      if (g.status in summary) {
        summary[g.status] += 1;
      }
    }
    return summary;
  }, [grows]);

  const filteredGrows = useMemo(() => {
    if (statusFilter === 'all') return grows;
    return grows.filter((g) => g.status === statusFilter);
  }, [grows, statusFilter]);

  const filterPills = useMemo(() => {
    const base: { key: StatusFilter; label: string; count: number }[] = [
      { key: 'all', label: 'All', count: counts.all },
      { key: 'active', label: 'Active', count: counts.active },
      { key: 'planning', label: 'Planning', count: counts.planning },
      { key: 'completed', label: 'Completed', count: counts.completed },
    ];
    if (counts.archived > 0) {
      base.push({ key: 'archived', label: 'Archived', count: counts.archived });
    }
    return base;
  }, [counts]);

  const handleCreate = async () => {
    if (saving) return;
    setFormError(null);
    setError(null);

    const trimmedName = form.name.trim();
    const trimmedDate = form.start_date.trim();
    if (!trimmedName) {
      setFormError('Grow name is required.');
      return;
    }
    if (!trimmedDate) {
      setFormError('Start date is required.');
      return;
    }

    setSaving(true);
    try {
      await api.grows.create({
        name: trimmedName,
        strain: form.strain.trim() || null,
        grow_medium: form.grow_medium.trim() || 'aeroponic',
        description: form.description.trim() || null,
        start_date: trimmedDate,
        status: form.status,
      });
      setShowForm(false);
      setForm(createInitialForm());
      setFormError(null);
      toast.success('Grow created', `"${trimmedName}" added to your lab notebook.`);
      await loadGrows();
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to create grow.');
      setFormError(msg);
      toast.error('Failed to create grow', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (grow: Grow) => {
    if (saving) return;
    const accepted = await confirm({
      title: `Delete "${grow.name}"?`,
      description:
        'This will permanently delete this grow and all of its protocol phases, timepoints, and logged entries. This cannot be undone.',
      confirmLabel: 'Delete Grow',
      variant: 'danger',
    });
    if (!accepted) return;

    setSaving(true);
    setError(null);
    try {
      await api.grows.delete(grow.id);
      if (editingId === grow.id) setEditingId(null);
      toast.success('Grow deleted', `Removed "${grow.name}".`);
      await loadGrows();
    } catch (err) {
      const msg = getErrorMessage(err, `Failed to delete "${grow.name}".`);
      setError(msg);
      toast.error('Delete failed', msg);
    } finally {
      setSaving(false);
    }
  };

  const startRename = (grow: Grow) => {
    setError(null);
    setEditingId(grow.id);
    setEditName(grow.name);
  };

  const confirmRename = async (grow: Grow) => {
    if (saving) return;
    const trimmed = editName.trim();
    if (!trimmed) {
      const msg = 'Grow name cannot be empty.';
      setError(msg);
      toast.error('Invalid grow name', msg);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await api.grows.update(grow.id, {
        name: trimmed,
        description: grow.description,
        strain: grow.strain,
        grow_medium: grow.grow_medium,
        start_date: grow.start_date,
        end_date: grow.end_date,
        status: grow.status,
      });
      setEditingId(null);
      toast.success('Grow renamed', `Updated grow name to "${trimmed}".`);
      await loadGrows();
    } catch (err) {
      const msg = getErrorMessage(err, `Failed to rename "${grow.name}".`);
      setError(msg);
      toast.error('Rename failed', msg);
    } finally {
      setSaving(false);
    }
  };

  const cancelRename = () => {
    setEditingId(null);
    setEditName('');
  };

  if (selectedId) {
    return (
      <GrowDetailView
        growId={selectedId}
        onBack={() => {
          setSelectedId(null);
          void loadGrows();
        }}
      />
    );
  }

  return (
    <div className="space-y-6 pio-page-enter">
      {dialog}

      {/* Botanical Lab Portfolio Header */}
      <div className="pio-card p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0 shadow-[0_0_24px_-6px_rgba(16,185,129,0.45)]">
              <Sprout className="w-5 h-5 text-emerald-400" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Lab Notebook</h2>
                <span className="pio-badge bg-white/[0.04] border-white/[0.09] text-slate-300 font-mono">
                  {counts.all} {counts.all === 1 ? 'grow' : 'grows'}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
                Track active cultivars, protocol phases, scheduled observations, and AI lab reviews.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="hidden sm:flex items-center gap-2">
              <span className="pio-badge bg-emerald-500/10 border-emerald-500/25 text-emerald-300 font-mono">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                {counts.active} Active
              </span>
              <span className="pio-badge bg-cyan-500/10 border-cyan-500/25 text-cyan-300 font-mono">
                {counts.planning} Planning
              </span>
              <span className="pio-badge bg-violet-500/10 border-violet-500/25 text-violet-300 font-mono">
                {counts.completed} Completed
              </span>
            </div>

            <button
              type="button"
              onClick={() => {
                setShowForm(true);
                setFormError(null);
              }}
              disabled={saving}
              className="pio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm shrink-0"
            >
              <Plus size={15} aria-hidden="true" /> New Grow
            </button>
          </div>
        </div>

        {/* Filter pills */}
        <div className="mt-5 pt-4 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-3">
          <div
            role="group"
            aria-label="Filter grows by status"
            className="pio-panel p-1 inline-flex flex-wrap items-center gap-1"
          >
            {filterPills.map((pill) => {
              const active = statusFilter === pill.key;
              return (
                <button
                  key={pill.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(pill.key)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                    active
                      ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/35 shadow-[0_0_16px_-6px_rgba(16,185,129,0.5)]'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04] border border-transparent'
                  }`}
                >
                  <span>{pill.label}</span>
                  <span
                    className={`font-mono text-[11px] px-1.5 py-0.5 rounded-full ${
                      active ? 'bg-emerald-500/25 text-emerald-200' : 'bg-white/[0.05] text-slate-500'
                    }`}
                  >
                    {pill.count}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => void loadGrows()}
            disabled={loading}
            className="pio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {/* Inline error banner */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-950/40 backdrop-blur-md px-4 py-3 text-sm text-red-200"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle size={16} className="shrink-0 text-red-400" aria-hidden="true" />
            <span className="break-words">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadGrows()}
            className="pio-btn-danger inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs shrink-0"
          >
            <RefreshCw size={12} aria-hidden="true" /> Retry
          </button>
        </div>
      )}

      {/* Create Grow Modal */}
      <Modal
        open={showForm}
        title="Start a New Grow"
        description="Initialize a research grow record with cultivar details, medium, and start date."
        onClose={() => {
          if (saving) return;
          setShowForm(false);
          setFormError(null);
        }}
        maxWidthClass="max-w-xl"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreate();
          }}
          className="space-y-4"
        >
          {formError && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200"
            >
              <AlertTriangle size={14} className="shrink-0 text-red-400" aria-hidden="true" />
              <span>{formError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor={`${formId}-name`} className="block text-xs font-medium text-slate-300">
                Grow Name <span className="text-emerald-400">*</span>
              </label>
              <input
                id={`${formId}-name`}
                autoFocus
                placeholder="e.g. Spring Genovese Basil Run #4"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="pio-input w-full px-3.5 py-2.5 text-sm"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`${formId}-strain`} className="block text-xs font-medium text-slate-300">
                Strain / Cultivar
              </label>
              <input
                id={`${formId}-strain`}
                placeholder="Optional variety"
                value={form.strain}
                onChange={(e) => setForm({ ...form, strain: e.target.value })}
                className="pio-input w-full px-3.5 py-2.5 text-sm"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`${formId}-start`} className="block text-xs font-medium text-slate-300">
                Start Date <span className="text-emerald-400">*</span>
              </label>
              <input
                id={`${formId}-start`}
                type="date"
                value={form.start_date}
                onChange={(e) => setForm({ ...form, start_date: e.target.value })}
                className="pio-input w-full px-3.5 py-2.5 text-sm font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`${formId}-medium`} className="block text-xs font-medium text-slate-300">
                Grow Medium
              </label>
              <input
                id={`${formId}-medium`}
                placeholder="aeroponic"
                value={form.grow_medium}
                onChange={(e) => setForm({ ...form, grow_medium: e.target.value })}
                className="pio-input w-full px-3.5 py-2.5 text-sm"
              />
              <div className="flex flex-wrap gap-1 pt-0.5">
                {MEDIUM_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setForm({ ...form, grow_medium: preset })}
                    className={`px-2 py-0.5 rounded-md text-[11px] capitalize border transition-colors ${
                      form.grow_medium.toLowerCase() === preset
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                        : 'bg-white/[0.04] text-slate-400 border-white/[0.08] hover:text-slate-200'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`${formId}-status`} className="block text-xs font-medium text-slate-300">
                Initial Status
              </label>
              <select
                id={`${formId}-status`}
                value={form.status}
                onChange={(e) =>
                  setForm({ ...form, status: e.target.value as 'active' | 'planning' })
                }
                className="pio-input w-full px-3.5 py-2.5 text-sm"
              >
                <option value="active">Active (In Progress)</option>
                <option value="planning">Planning (Upcoming)</option>
              </select>
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor={`${formId}-desc`} className="block text-xs font-medium text-slate-300">
                Hypothesis / Notes
              </label>
              <textarea
                id={`${formId}-desc`}
                placeholder="Experimental parameters, nutrient baseline, target lighting..."
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                className="pio-input w-full px-3.5 py-2.5 text-sm resize-none"
                rows={3}
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/[0.06]">
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setFormError(null);
              }}
              disabled={saving}
              className="pio-btn-secondary px-4 py-2 rounded-xl text-sm font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !form.name.trim() || !form.start_date.trim()}
              className="pio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm"
            >
              {saving && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
              {saving ? 'Creating...' : 'Create Grow'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Main Content: Skeleton / Empty / Portfolio Grid */}
      {loading && grows.length === 0 ? (
        <div
          aria-label="Loading grows"
          className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"
        >
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="pio-card overflow-hidden">
              <div className="h-1 w-full pio-shimmer" />
              <div className="p-5 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-2 flex-1">
                    <div className="h-5 w-3/4 rounded-lg pio-shimmer" />
                    <div className="h-3.5 w-1/2 rounded-md pio-shimmer" />
                  </div>
                  <div className="h-6 w-16 rounded-full pio-shimmer shrink-0" />
                </div>
                <div className="flex gap-2">
                  <div className="h-6 w-20 rounded-lg pio-shimmer" />
                  <div className="h-6 w-24 rounded-lg pio-shimmer" />
                </div>
                <div className="pio-panel p-3 space-y-2">
                  <div className="flex justify-between">
                    <div className="h-3 w-20 rounded pio-shimmer" />
                    <div className="h-3 w-16 rounded pio-shimmer" />
                  </div>
                  <div className="h-1.5 w-full rounded-full pio-shimmer" />
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : grows.length === 0 ? (
        <div className="pio-card py-16 px-6 flex flex-col items-center justify-center text-center">
          <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mb-4">
            <Sprout className="w-7 h-7 text-emerald-400/80" aria-hidden="true" />
          </div>
          <h3 className="text-base font-semibold text-slate-200">No grows recorded yet</h3>
          <p className="text-sm text-slate-400 mt-1 max-w-md">
            Start your first botanical cohort to configure growth phases, automated checks, and vision reviews.
          </p>
          <button
            type="button"
            onClick={() => {
              setShowForm(true);
              setFormError(null);
            }}
            className="pio-btn-primary mt-5 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm"
          >
            <Plus size={15} aria-hidden="true" /> Create First Grow
          </button>
        </div>
      ) : filteredGrows.length === 0 ? (
        <div className="pio-card py-14 px-6 flex flex-col items-center justify-center text-center">
          <Sprout className="w-10 h-10 text-slate-600 mb-3" aria-hidden="true" />
          <p className="text-sm font-medium text-slate-300">
            No {statusFilter} grows found
          </p>
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className="pio-btn-secondary mt-3 px-3.5 py-1.5 rounded-xl text-xs font-medium"
          >
            Show all {counts.all} grows
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredGrows.map((grow) => {
            const isEditing = editingId === grow.id;
            const meta = STATUS_META[grow.status] ?? STATUS_META.archived;
            const dayPill = formatDayPill(grow);
            const totalTp = grow.timepoint_count ?? 0;
            const doneTp = grow.completed_timepoints ?? 0;
            const pct = totalTp > 0 ? Math.min(100, Math.round((doneTp / totalTp) * 100)) : 0;

            return (
              <div
                key={grow.id}
                className="pio-card-interactive relative overflow-hidden flex flex-col group"
              >
                {/* Status Top Accent Bar */}
                <div
                  aria-hidden="true"
                  className={`h-1 w-full bg-gradient-to-r ${meta.accentBar}`}
                />

                <div className="p-5 flex-1 flex flex-col">
                  {isEditing ? (
                    <div className="space-y-3 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] uppercase tracking-wider font-medium text-emerald-400">
                          Rename Grow
                        </span>
                        <span className={`pio-badge ${meta.badgeClass}`}>{meta.label}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          autoFocus
                          aria-label={`New name for ${grow.name}`}
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void confirmRename(grow);
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              cancelRename();
                            }
                          }}
                          disabled={saving}
                          className="pio-input flex-1 min-w-0 px-3 py-1.5 text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => void confirmRename(grow)}
                          disabled={saving || !editName.trim()}
                          aria-label="Save grow name"
                          className="p-2 rounded-xl bg-emerald-500/20 border border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/30 disabled:opacity-40 transition-colors"
                        >
                          <Check size={14} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={cancelRename}
                          disabled={saving}
                          aria-label="Cancel rename"
                          className="p-2 rounded-xl bg-white/[0.05] border border-white/[0.09] text-slate-400 hover:text-slate-200 transition-colors"
                        >
                          <X size={14} aria-hidden="true" />
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        {grow.strain && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/[0.04] border border-white/[0.07]">
                            <Dna size={11} className="text-emerald-400/80" aria-hidden="true" />
                            {grow.strain}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-500">
                          <Calendar size={11} aria-hidden="true" />
                          {formatLocalDateOnly(grow.start_date)}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setSelectedId(grow.id)}
                      className="flex-1 flex flex-col text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 rounded-xl"
                    >
                      {/* Title + Status & Day N pills */}
                      <div className="flex items-start justify-between gap-3 w-full">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 mb-1.5">
                            <span className={`pio-badge text-[11px] ${meta.badgeClass}`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} aria-hidden="true" />
                              {meta.label}
                            </span>
                            {dayPill && (
                              <span
                                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-mono font-semibold border ${meta.dayClass}`}
                              >
                                {dayPill}
                              </span>
                            )}
                          </div>
                          <h3 className="text-base font-semibold text-slate-100 group-hover:text-emerald-200 transition-colors truncate">
                            {grow.name}
                          </h3>
                        </div>
                        <ChevronRight
                          size={18}
                          aria-hidden="true"
                          className="text-slate-600 group-hover:text-emerald-400 group-hover:translate-x-0.5 transition-all shrink-0 mt-1"
                        />
                      </div>

                      {grow.description && (
                        <p className="text-xs text-slate-400 line-clamp-2 mt-2 leading-relaxed">
                          {grow.description}
                        </p>
                      )}

                      {/* Metadata chips */}
                      <div className="flex flex-wrap items-center gap-1.5 mt-3.5">
                        {grow.strain && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/[0.08] border border-emerald-500/20 text-[11px] text-emerald-200/90 max-w-full truncate">
                            <Dna size={11} className="text-emerald-400 shrink-0" aria-hidden="true" />
                            <span className="truncate">{grow.strain}</span>
                          </span>
                        )}
                        {grow.grow_medium && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-cyan-500/[0.08] border border-cyan-500/20 text-[11px] text-cyan-200/90 capitalize">
                            <Beaker size={11} className="text-cyan-400 shrink-0" aria-hidden="true" />
                            {grow.grow_medium}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/[0.04] border border-white/[0.07] text-[11px] text-slate-400 font-mono">
                          <Calendar size={11} className="text-slate-500 shrink-0" aria-hidden="true" />
                          {formatLocalDateOnly(grow.start_date)}
                        </span>
                      </div>

                      {/* Progress & Phase summary panel */}
                      <div className="pio-panel mt-4 p-3 w-full space-y-2">
                        <div className="flex items-center justify-between text-[11px] text-slate-400">
                          <span className="inline-flex items-center gap-1.5">
                            <Layers size={12} className="text-slate-500" aria-hidden="true" />
                            <span className="font-mono text-slate-300">{grow.phase_count ?? 0}</span>{' '}
                            {(grow.phase_count ?? 0) === 1 ? 'phase' : 'phases'}
                          </span>
                          <span className="inline-flex items-center gap-1 font-mono">
                            <CheckCircle2
                              size={12}
                              className={totalTp > 0 && doneTp === totalTp ? 'text-emerald-400' : 'text-slate-500'}
                              aria-hidden="true"
                            />
                            <span className="text-slate-200">{doneTp}</span>
                            <span className="text-slate-500">/ {totalTp} checks</span>
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-white/[0.06] overflow-hidden">
                          <div
                            className={`h-full rounded-full bg-gradient-to-r ${meta.accentBar} transition-all duration-300`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    </button>
                  )}

                  {/* Sibling Card Footer Actions (no nested buttons!) */}
                  <div className="mt-3.5 pt-3 border-t border-white/[0.06] flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500 font-mono">
                      {totalTp > 0 ? `${pct}% complete` : 'Protocol ready'}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => startRename(grow)}
                        disabled={saving}
                        aria-label={`Rename ${grow.name}`}
                        title="Rename grow"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.07] transition-colors disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
                      >
                        <Pencil size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(grow)}
                        disabled={saving}
                        aria-label={`Delete ${grow.name}`}
                        title="Delete grow"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400/70"
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
