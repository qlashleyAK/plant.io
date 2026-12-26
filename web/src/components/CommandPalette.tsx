import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  Box,
  CalendarClock,
  Camera,
  CornerDownLeft,
  Database,
  Gauge,
  History,
  Loader2,
  Power,
  Search,
  Settings,
  Sparkles,
  Sprout,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { api } from '../hooks/useApi';
import { useSensorStore } from '../stores/sensorStore';
import { toast } from '../stores/toastStore';
import { parseBinaryState } from '../utils/format';
import type { Sensor } from '../types';

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type PaletteGroup = 'Pages' | 'Sensors' | 'Actuators';

interface PageEntry {
  id: string;
  to: string;
  label: string;
  section: string;
  subtitle: string;
  keywords: string[];
  icon: LucideIcon;
}

interface PaletteItem {
  id: string;
  group: PaletteGroup;
  label: string;
  subtitle: string;
  keywords: string;
  icon: LucideIcon;
  badgeText?: string;
  badgeTone?: 'emerald' | 'slate' | 'amber' | 'cyan';
  actionHint?: string;
  kind: 'page' | 'sensor' | 'actuator';
  to?: string;
  sensor?: Sensor;
  isOn?: boolean;
}

const PAGES: PageEntry[] = [
  {
    id: 'page-dashboard',
    to: '/',
    label: 'Dashboard',
    section: 'Monitor',
    subtitle: 'Live gauges, telemetry & chamber overview',
    keywords: ['home', 'overview', 'live', 'gauges', 'telemetry', 'monitor'],
    icon: Activity,
  },
  {
    id: 'page-digital-twin',
    to: '/digital-twin',
    label: 'Digital Twin',
    section: 'Monitor',
    subtitle: 'Interactive 3D aeroponic chamber twin',
    keywords: ['3d', 'model', 'chamber', 'twin', 'spatial', 'monitor'],
    icon: Box,
  },
  {
    id: 'page-history',
    to: '/history',
    label: 'History',
    section: 'Monitor',
    subtitle: 'Historical telemetry charts & trend analysis',
    keywords: ['charts', 'graphs', 'trends', 'analytics', 'past', 'data'],
    icon: History,
  },
  {
    id: 'page-cameras',
    to: '/cameras',
    label: 'Cameras',
    section: 'Monitor',
    subtitle: 'Camera feeds & automated capture schedules',
    keywords: ['video', 'photo', 'timelapse', 'vision', 'snapshots'],
    icon: Camera,
  },
  {
    id: 'page-controls',
    to: '/controls',
    label: 'Controls',
    section: 'Control',
    subtitle: 'Manual actuator ON/OFF overrides',
    keywords: ['actuators', 'relays', 'pumps', 'lights', 'fans', 'switch', 'override'],
    icon: Power,
  },
  {
    id: 'page-schedules',
    to: '/schedules',
    label: 'Schedules',
    section: 'Control',
    subtitle: 'Duty-cycle & timed actuator schedules',
    keywords: ['timer', 'duty', 'cycle', 'misting', 'interval', 'cron'],
    icon: CalendarClock,
  },
  {
    id: 'page-automations',
    to: '/automations',
    label: 'Automations',
    section: 'Control',
    subtitle: 'Threshold rules, alerts & triggers',
    keywords: ['rules', 'triggers', 'alerts', 'threshold', 'ifttt', 'logic'],
    icon: Zap,
  },
  {
    id: 'page-grows',
    to: '/grows',
    label: 'Lab Notebook',
    section: 'Research',
    subtitle: 'Grow cycles, protocols & timepoint logs',
    keywords: ['grows', 'notebook', 'protocols', 'timepoints', 'journal', 'cultivars'],
    icon: Sprout,
  },
  {
    id: 'page-assistant',
    to: '/assistant',
    label: 'AI Assistant',
    section: 'Research',
    subtitle: 'Vision & telemetry AI grow advisor',
    keywords: ['ai', 'llm', 'chat', 'advisor', 'ollama', 'analysis'],
    icon: Sparkles,
  },
  {
    id: 'page-exports',
    to: '/exports',
    label: 'Data Export',
    section: 'Research',
    subtitle: 'CSV telemetry & full dataset export jobs',
    keywords: ['csv', 'download', 'dataset', 'backup', 'manifest'],
    icon: Database,
  },
  {
    id: 'page-settings',
    to: '/settings',
    label: 'Settings',
    section: 'System',
    subtitle: 'System configuration & preferences',
    keywords: ['config', 'preferences', 'system', 'mqtt', 'push'],
    icon: Settings,
  },
];

function fuzzyScore(query: string, label: string, subtitle: string, keywords: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;

  const l = label.toLowerCase();
  const s = subtitle.toLowerCase();
  const k = keywords.toLowerCase();

  if (l === q) return 1200;
  if (l.startsWith(q)) return 1000 - l.length;

  const words = l.split(/[\s\-_/]+/);
  if (words.some((w) => w.startsWith(q))) return 800 - l.length;

  const labelIdx = l.indexOf(q);
  if (labelIdx !== -1) return 650 - labelIdx * 4;

  if (s.includes(q) || k.includes(q)) return 450;

  // Multi-token AND match across combined fields
  const combined = `${l} ${s} ${k}`;
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens.every((t) => combined.includes(t))) {
    return 400;
  }

  // Ordered subsequence fuzzy match
  let qi = 0;
  let consecutive = 0;
  let maxConsecutive = 0;
  for (let i = 0; i < combined.length && qi < q.length; i += 1) {
    if (combined[i] === q[qi]) {
      qi += 1;
      consecutive += 1;
      if (consecutive > maxConsecutive) maxConsecutive = consecutive;
    } else {
      consecutive = 0;
    }
  }
  if (qi === q.length) {
    return 150 + maxConsecutive * 20;
  }

  return -1;
}

function formatNumericReading(value: number, unit: string): string {
  const formatted = Number.isInteger(value)
    ? String(value)
    : value.toFixed(Math.abs(value) < 10 ? 2 : 1);
  return unit ? `${formatted} ${unit}` : formatted;
}

const BADGE_CLASSES: Record<NonNullable<PaletteItem['badgeTone']>, string> = {
  emerald: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  cyan: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  amber: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  slate: 'bg-white/[0.06] text-slate-300 border-white/[0.1]',
};

const GROUP_ORDER: PaletteGroup[] = ['Pages', 'Sensors', 'Actuators'];

export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const navigate = useNavigate();
  const sensors = useSensorStore((s) => s.sensors);
  const liveValues = useSensorStore((s) => s.liveValues);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Global Cmd+K / Ctrl+K shortcut
  useEffect(() => {
    const handleGlobalKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', handleGlobalKey);
    return () => window.removeEventListener('keydown', handleGlobalKey);
  }, [open, onOpenChange]);

  // Focus management, scroll lock, and lazy sensor hydration when opened
  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(0);
      return;
    }

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });

    const controller = new AbortController();
    if (useSensorStore.getState().sensors.size === 0) {
      void api.sensors
        .list(controller.signal)
        .then((list) => {
          if (!controller.signal.aborted) {
            useSensorStore.getState().setSensors(list);
          }
        })
        .catch(() => {
          // Non-fatal: palette still shows navigation pages.
        });
    }

    return () => {
      controller.abort();
      document.body.style.overflow = prevOverflow;
      previouslyFocused?.focus();
    };
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const pageItems: PaletteItem[] = PAGES.map((p) => ({
      id: p.id,
      group: 'Pages',
      label: p.label,
      subtitle: `${p.section} · ${p.subtitle}`,
      keywords: `${p.section} ${p.keywords.join(' ')}`,
      icon: p.icon,
      kind: 'page',
      to: p.to,
      actionHint: 'Jump',
    }));

    const sensorItems: PaletteItem[] = [];
    const actuatorItems: PaletteItem[] = [];

    const sortedDevices = Array.from(sensors.values()).sort((a, b) =>
      a.name.localeCompare(b.name),
    );

    for (const device of sortedDevices) {
      const live = liveValues.get(device.id);
      if (device.type === 'sensor') {
        const raw = live?.value ?? device.last_value ?? device.last_value_text;
        let badgeText = 'No reading';
        let badgeTone: PaletteItem['badgeTone'] = 'slate';
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          badgeText = formatNumericReading(raw, device.unit);
          badgeTone = 'cyan';
        } else if (typeof raw === 'string' && raw.trim()) {
          badgeText = device.unit ? `${raw.trim()} ${device.unit}` : raw.trim();
          badgeTone = 'cyan';
        }

        sensorItems.push({
          id: `sensor-${device.id}`,
          group: 'Sensors',
          label: device.name,
          subtitle: `${device.id} · ${device.topic}`,
          keywords: `sensor telemetry history ${device.id} ${device.topic} ${device.unit}`,
          icon: Gauge,
          badgeText,
          badgeTone,
          actionHint: 'History',
          kind: 'sensor',
          sensor: device,
        });
      } else {
        const raw = live !== undefined ? live.value : device.last_value_text || device.last_value;
        const binState = parseBinaryState(raw);
        const isOn = binState === 'ON';
        const controllable = Boolean(device.command_topic);

        actuatorItems.push({
          id: `actuator-${device.id}`,
          group: 'Actuators',
          label: device.name,
          subtitle: controllable ? `Toggle via ${device.command_topic}` : `${device.id} · Read-only`,
          keywords: `actuator control toggle switch relay ${device.id} ${device.topic} ${binState ?? ''}`,
          icon: Power,
          badgeText: binState === 'ON' ? 'ON' : binState === 'OFF' ? 'OFF' : 'UNKNOWN',
          badgeTone: binState === 'ON' ? 'emerald' : binState === 'OFF' ? 'slate' : 'amber',
          actionHint: controllable ? (isOn ? 'Turn OFF' : 'Turn ON') : 'Controls',
          kind: 'actuator',
          sensor: device,
          isOn,
        });
      }
    }

    return [...pageItems, ...sensorItems, ...actuatorItems];
  }, [sensors, liveValues]);

  const filteredItems = useMemo<PaletteItem[]>(() => {
    const trimmed = query.trim();
    if (!trimmed) return allItems;

    const scored: { item: PaletteItem; score: number }[] = [];
    for (const item of allItems) {
      const score = fuzzyScore(trimmed, item.label, item.subtitle, item.keywords);
      if (score >= 0) {
        scored.push({ item, score });
      }
    }

    scored.sort((a, b) => {
      if (a.item.group !== b.item.group) {
        return GROUP_ORDER.indexOf(a.item.group) - GROUP_ORDER.indexOf(b.item.group);
      }
      return b.score - a.score;
    });

    return scored.map((entry) => entry.item);
  }, [allItems, query]);

  const groupedSections = useMemo(() => {
    const map = new Map<PaletteGroup, { item: PaletteItem; flatIndex: number }[]>();
    filteredItems.forEach((item, flatIndex) => {
      const bucket = map.get(item.group) ?? [];
      bucket.push({ item, flatIndex });
      map.set(item.group, bucket);
    });
    return GROUP_ORDER.filter((group) => map.has(group)).map((group) => ({
      group,
      entries: map.get(group) ?? [],
    }));
  }, [filteredItems]);

  // Clamp activeIndex when filtered list shrinks
  useEffect(() => {
    setActiveIndex((prev) => {
      if (filteredItems.length === 0) return 0;
      return prev >= filteredItems.length ? 0 : prev;
    });
  }, [filteredItems.length]);

  // Keep active row scrolled into view
  useEffect(() => {
    if (!open || filteredItems.length === 0) return;
    const container = listRef.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(`[data-palette-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open, filteredItems.length]);

  const executeItem = useCallback(
    async (item: PaletteItem) => {
      if (busyId) return;

      if (item.kind === 'page' && item.to) {
        onOpenChange(false);
        navigate(item.to);
        return;
      }

      if (item.kind === 'sensor' && item.sensor) {
        onOpenChange(false);
        navigate(`/history?sensor=${encodeURIComponent(item.sensor.id)}`);
        return;
      }

      if (item.kind === 'actuator' && item.sensor) {
        const actuator = item.sensor;
        if (!actuator.command_topic) {
          onOpenChange(false);
          navigate('/controls');
          return;
        }

        const nextState = !item.isOn;
        setBusyId(item.id);
        try {
          await api.sensors.command(actuator.id, nextState);
          toast.success(
            `${actuator.name} turned ${nextState ? 'ON' : 'OFF'}`,
            `Command sent to ${actuator.command_topic}`,
          );
          onOpenChange(false);
        } catch (err) {
          toast.error(
            `Failed to toggle ${actuator.name}`,
            err instanceof Error ? err.message : 'Command could not be delivered.',
          );
        } finally {
          setBusyId(null);
        }
      }
    },
    [busyId, navigate, onOpenChange],
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      return;
    }

    if (filteredItems.length === 0) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % filteredItems.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + filteredItems.length) % filteredItems.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = filteredItems[activeIndex];
      if (target) {
        void executeItem(target);
      }
    }
  };

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] sm:pt-[14vh] px-4 bg-black/70 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onOpenChange(false);
        }
      }}
      onKeyDown={handleKeyDown}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-full max-w-xl rounded-2xl bg-[#0c1420]/95 backdrop-blur-xl border border-white/[0.1] shadow-[0_24px_80px_rgba(0,0,0,0.68),inset_0_1px_0_rgba(255,255,255,0.07)] overflow-hidden pio-modal-enter"
      >
        {/* Search Input Header */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-white/[0.08]">
          <Search size={17} className="text-emerald-400 shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Jump to page, inspect sensor, or toggle actuator..."
            aria-label="Search pages, sensors, and actuators"
            aria-autocomplete="list"
            aria-controls="command-palette-list"
            className="flex-1 bg-transparent text-sm text-slate-100 placeholder-slate-500 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setActiveIndex(0);
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
              className="p-1 rounded-lg text-slate-500 hover:text-slate-200 hover:bg-white/[0.06] transition-colors"
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
          <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-md bg-white/[0.06] border border-white/[0.09] font-mono text-[10px] text-slate-400">
            ESC
          </kbd>
        </div>

        {/* Results List */}
        <div
          id="command-palette-list"
          ref={listRef}
          role="listbox"
          className="max-h-[56vh] overflow-y-auto scrollbar-thin py-2"
        >
          {groupedSections.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm text-slate-300 font-medium">No matching commands</p>
              <p className="text-xs text-slate-500 mt-1">
                Try searching for a page name, sensor ID, or actuator.
              </p>
            </div>
          ) : (
            groupedSections.map((section) => (
              <div key={section.group} className="mb-2 last:mb-0">
                <div className="px-4 py-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                  {section.group}
                </div>
                <div className="px-2 space-y-0.5">
                  {section.entries.map(({ item, flatIndex }) => {
                    const isActive = flatIndex === activeIndex;
                    const isBusy = busyId === item.id;
                    const Icon = item.icon;

                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        data-palette-index={flatIndex}
                        disabled={busyId !== null}
                        onMouseEnter={() => setActiveIndex(flatIndex)}
                        onClick={() => void executeItem(item)}
                        className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-colors focus:outline-none ${
                          isActive
                            ? 'bg-emerald-500/[0.14] border border-emerald-500/25 text-slate-100'
                            : 'border border-transparent text-slate-300 hover:bg-white/[0.04]'
                        }`}
                      >
                        <div
                          className={`flex items-center justify-center w-8 h-8 rounded-lg border shrink-0 transition-colors ${
                            isActive
                              ? 'bg-emerald-500/20 border-emerald-400/30 text-emerald-300'
                              : 'bg-white/[0.04] border-white/[0.07] text-slate-400'
                          }`}
                        >
                          {isBusy ? (
                            <Loader2 size={15} className="animate-spin text-emerald-400" aria-hidden="true" />
                          ) : (
                            <Icon size={15} aria-hidden="true" />
                          )}
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium text-slate-100 truncate">
                            {item.label}
                          </div>
                          <div className="text-xs text-slate-500 truncate">{item.subtitle}</div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {item.badgeText && item.badgeTone && (
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-medium border ${BADGE_CLASSES[item.badgeTone]}`}
                            >
                              {item.badgeText}
                            </span>
                          )}
                          {isActive && (
                            <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-emerald-300 font-medium">
                              {item.actionHint}
                              <ArrowRight size={12} aria-hidden="true" />
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer Keyboard Hints */}
        <div className="flex items-center justify-between px-4 py-2.5 border-t border-white/[0.07] bg-black/25 text-[11px] text-slate-500">
          <div className="flex items-center gap-3.5">
            <span className="inline-flex items-center gap-1.5">
              <kbd className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.09] font-mono text-[10px] text-slate-300">
                ↑↓
              </kbd>
              Navigate
            </span>
            <span className="inline-flex items-center gap-1.5">
              <kbd className="inline-flex items-center px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.09] font-mono text-[10px] text-slate-300">
                <CornerDownLeft size={10} aria-hidden="true" />
              </kbd>
              Select
            </span>
            <span className="inline-flex items-center gap-1.5">
              <kbd className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.09] font-mono text-[10px] text-slate-300">
                esc
              </kbd>
              Close
            </span>
          </div>
          <span className="font-mono text-[10px] text-slate-500">
            {filteredItems.length} {filteredItems.length === 1 ? 'result' : 'results'}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
