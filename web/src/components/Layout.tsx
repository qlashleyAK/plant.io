import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  Activity,
  Box,
  CalendarClock,
  Camera,
  ChevronRight,
  Database,
  ExternalLink,
  History,
  Leaf,
  LogOut,
  Menu,
  Power,
  Search,
  Settings,
  Sparkles,
  Sprout,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { NotificationBell } from './NotificationBell';
import { CommandPalette } from './CommandPalette';
import { ToastContainer } from './ToastContainer';
import { useNotificationStore } from '../stores/notificationStore';
import { useSensorStore } from '../stores/sensorStore';
import { useNow } from '../hooks/useNow';

interface Props {
  children: ReactNode;
}

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Monitor',
    items: [
      { to: '/', label: 'Dashboard', icon: Activity, end: true },
      { to: '/digital-twin', label: 'Digital Twin', icon: Box },
      { to: '/history', label: 'History', icon: History },
      { to: '/cameras', label: 'Cameras', icon: Camera },
    ],
  },
  {
    label: 'Control',
    items: [
      { to: '/controls', label: 'Controls', icon: Power },
      { to: '/schedules', label: 'Schedules', icon: CalendarClock },
      { to: '/automations', label: 'Automations', icon: Zap },
    ],
  },
  {
    label: 'Research',
    items: [
      { to: '/grows', label: 'Lab Notebook', icon: Sprout },
      { to: '/assistant', label: 'AI Assistant', icon: Sparkles },
      { to: '/exports', label: 'Data Export', icon: Database },
    ],
  },
  {
    label: 'System',
    items: [{ to: '/settings', label: 'Settings', icon: Settings }],
  },
];

function LiveClock() {
  const now = useNow(1_000);
  const formatted = new Date(now).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  return (
    <time
      dateTime={new Date(now).toISOString()}
      className="hidden md:inline-block font-mono text-xs text-slate-400 tracking-tight select-none"
    >
      {formatted}
    </time>
  );
}

function SidebarMqttStatus() {
  const connected = useSensorStore((s) => s.connected);
  const deviceCount = useSensorStore((s) => s.sensors.size);

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex items-center gap-2.5 px-3 py-2 rounded-xl border text-xs font-mono transition-colors ${
        connected
          ? 'bg-emerald-500/[0.08] border-emerald-500/20 text-emerald-300'
          : 'bg-red-500/[0.08] border-red-500/20 text-red-300'
      }`}
    >
      {connected ? (
        <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-70 motion-reduce:hidden" />
          <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
        </span>
      ) : (
        <span className="inline-flex rounded-full h-2 w-2 bg-red-500 shrink-0" aria-hidden="true" />
      )}
      <span className="truncate font-medium tracking-tight">
        {connected
          ? `LIVE · ${deviceCount} ${deviceCount === 1 ? 'device' : 'devices'}`
          : 'OFFLINE'}
      </span>
    </div>
  );
}

function HeaderMqttChip() {
  const connected = useSensorStore((s) => s.connected);

  return (
    <div
      className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-mono font-medium transition-colors ${
        connected
          ? 'bg-emerald-500/[0.08] border-emerald-500/25 text-emerald-300'
          : 'bg-red-500/[0.08] border-red-500/25 text-red-300'
      }`}
      title={connected ? 'MQTT telemetry stream connected' : 'MQTT telemetry stream offline'}
    >
      {connected ? (
        <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 motion-reduce:hidden" />
          <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-400" />
        </span>
      ) : (
        <span className="inline-flex rounded-full h-1.5 w-1.5 bg-red-500" aria-hidden="true" />
      )}
      <span>{connected ? 'LIVE' : 'OFFLINE'}</span>
    </div>
  );
}

export function Layout({ children }: Props) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true,
  );
  const location = useLocation();

  const currentRoute = useMemo(() => {
    for (const group of NAV_GROUPS) {
      for (const item of group.items) {
        if (item.end) {
          if (location.pathname === item.to) {
            return { section: group.label, title: item.label };
          }
        } else if (
          location.pathname === item.to ||
          location.pathname.startsWith(`${item.to}/`)
        ) {
          return { section: group.label, title: item.label };
        }
      }
    }
    return { section: 'Monitor', title: 'Dashboard' };
  }, [location.pathname]);

  // Track lg breakpoint so aria-hidden only applies to the off-canvas mobile sidebar.
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Close mobile sidebar on route transitions.
  useEffect(() => {
    setSidebarOpen(false);
  }, [location.pathname]);

  // Close mobile sidebar on Escape.
  useEffect(() => {
    if (!sidebarOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSidebarOpen(false);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [sidebarOpen]);

  // Single shared visibility-aware notification count poll for all NotificationBell mounts.
  useEffect(() => {
    let controller: AbortController | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;

    const poll = () => {
      controller?.abort();
      controller = new AbortController();
      void useNotificationStore.getState().fetchCount(controller.signal);
    };

    const start = () => {
      if (timer !== null) return;
      timer = setInterval(poll, 15_000);
    };

    const stop = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        poll();
        start();
      }
    };

    if (!document.hidden) {
      poll();
      start();
    }

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      stop();
      controller?.abort();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  const handleSignOut = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // Proceed to clear caches and navigate even if network call fails.
    }
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((key) => caches.delete(key)));
      }
    } catch {
      // Ignore cache API errors.
    }
    window.location.assign('/login.html');
  };

  return (
    <div className="min-h-screen pio-app-bg text-slate-100 flex">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-3 focus:py-2 focus:rounded-xl focus:bg-emerald-600 focus:text-white focus:text-sm focus:font-medium focus:shadow-lg"
      >
        Skip to main content
      </a>

      {sidebarOpen && (
        <div
          aria-hidden="true"
          className="fixed inset-0 bg-black/70 backdrop-blur-sm z-30 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      <aside
        id="app-sidebar"
        aria-label="Primary navigation"
        aria-hidden={!isDesktop && !sidebarOpen}
        className={`
          fixed lg:sticky top-0 left-0 z-40 h-screen w-64 shrink-0
          bg-[#070b12]/90 backdrop-blur-xl border-r border-white/[0.07]
          shadow-[4px_0_32px_rgba(0,0,0,0.4)]
          flex flex-col transition-transform duration-200
          ${sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
        `}
      >
        {/* Brand Header */}
        <div className="flex items-center justify-between px-4 h-16 border-b border-white/[0.06] shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex items-center justify-center w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-500/25 via-emerald-500/15 to-cyan-500/15 border border-emerald-400/25 shadow-[0_0_20px_-4px_rgba(16,185,129,0.5)] shrink-0">
              <Leaf size={18} className="text-emerald-300" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="text-[15px] font-semibold text-slate-50 tracking-tight leading-none">
                plant.io
              </div>
              <div className="text-[10px] font-mono tracking-[0.18em] text-emerald-400/80 uppercase mt-1 leading-none">
                AEROPONIC OS
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation menu"
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-100 hover:bg-white/[0.07] lg:hidden transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {/* Quick Search Trigger */}
        <div className="px-3 pt-3 pb-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              setSidebarOpen(false);
              setPaletteOpen(true);
            }}
            className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#0b121c]/80 hover:bg-white/[0.06] border border-white/[0.08] hover:border-emerald-500/30 text-xs text-slate-400 hover:text-slate-200 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
          >
            <span className="inline-flex items-center gap-2 truncate">
              <Search size={13} className="text-slate-500 shrink-0" aria-hidden="true" />
              <span className="truncate">Search / Jump...</span>
            </span>
            <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded-md bg-white/[0.06] border border-white/[0.08] text-slate-400 shrink-0">
              ⌘K
            </kbd>
          </button>
        </div>

        {/* Grouped Navigation */}
        <nav className="flex-1 px-3 py-3 space-y-5 overflow-y-auto scrollbar-thin">
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              <div className="px-3 mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                {group.label}
              </div>
              <div className="space-y-0.5">
                {group.items.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    onClick={() => setSidebarOpen(false)}
                    className={({ isActive }) =>
                      `group relative w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-[13px] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                        isActive
                          ? 'bg-gradient-to-r from-emerald-500/[0.16] via-emerald-500/[0.08] to-transparent border border-emerald-500/20 text-emerald-300 font-medium shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]'
                          : 'border border-transparent text-slate-400 hover:text-slate-100 hover:bg-white/[0.04]'
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {isActive && (
                          <span
                            aria-hidden="true"
                            className="absolute left-0 top-1/2 -translate-y-1/2 h-5 w-[3px] rounded-r-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.85)]"
                          />
                        )}
                        <item.icon
                          size={16}
                          aria-hidden="true"
                          className={
                            isActive
                              ? 'text-emerald-400 drop-shadow-[0_0_6px_rgba(52,211,153,0.55)] shrink-0'
                              : 'text-slate-500 group-hover:text-slate-300 transition-colors shrink-0'
                          }
                        />
                        <span className="truncate">{item.label}</span>
                      </>
                    )}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>

        {/* Footer Telemetry & Session Actions */}
        <div className="px-3 py-3 border-t border-white/[0.06] space-y-2.5 shrink-0 pb-safe bg-black/20">
          <SidebarMqttStatus />

          <div className="flex items-center justify-between gap-2 px-1 pt-0.5">
            <a
              href="/nodered/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 rounded-md px-1.5 py-1 hover:bg-white/[0.04]"
            >
              <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" aria-hidden="true" />
              <span>Node-RED</span>
              <ExternalLink size={11} className="text-slate-500" aria-hidden="true" />
            </a>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-red-300 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 rounded-md px-1.5 py-1 hover:bg-red-500/[0.08]"
            >
              <LogOut size={12} aria-hidden="true" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-h-screen min-w-0">
        {/* Sticky Top Bar (Desktop + Mobile) */}
        <header className="sticky top-0 z-20 flex items-center justify-between gap-3 h-14 px-4 lg:px-8 bg-[#050910]/75 backdrop-blur-xl border-b border-white/[0.06] pt-safe">
          {/* Left: Mobile menu + brand OR Desktop breadcrumb */}
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={sidebarOpen}
              aria-controls="app-sidebar"
              className="p-1.5 -ml-1.5 rounded-xl text-slate-400 hover:text-slate-100 hover:bg-white/[0.07] transition-colors lg:hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
            >
              <Menu size={20} aria-hidden="true" />
            </button>

            <div className="flex items-center gap-2 lg:hidden min-w-0">
              <div className="flex items-center justify-center w-6 h-6 rounded-lg bg-emerald-500/20 border border-emerald-400/25 shrink-0">
                <Leaf size={13} className="text-emerald-300" aria-hidden="true" />
              </div>
              <span className="text-sm font-semibold text-slate-100 tracking-tight">plant.io</span>
              <span className="hidden sm:inline text-slate-600" aria-hidden="true">
                /
              </span>
              <span className="hidden sm:inline text-xs font-medium text-slate-400 truncate">
                {currentRoute.title}
              </span>
            </div>

            <div className="hidden lg:flex items-center gap-2 min-w-0">
              <span className="text-[11px] font-mono uppercase tracking-[0.14em] text-slate-500">
                {currentRoute.section}
              </span>
              <ChevronRight size={13} className="text-slate-600 shrink-0" aria-hidden="true" />
              <span className="text-sm font-semibold text-slate-100 tracking-tight truncate">
                {currentRoute.title}
              </span>
            </div>
          </div>

          {/* Right: Live Clock, MQTT Chip, Cmd+K Button, Notifications */}
          <div className="flex items-center gap-2.5 shrink-0">
            <LiveClock />
            <HeaderMqttChip />

            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open command palette"
              className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] hover:border-emerald-500/30 text-xs text-slate-400 hover:text-slate-200 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
            >
              <Search size={13} aria-hidden="true" />
              <span className="hidden md:inline">Command</span>
              <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.08] text-slate-300 leading-none">
                ⌘K
              </kbd>
            </button>

            <NotificationBell align="right" />
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 px-4 lg:px-8 py-6 max-w-7xl w-full mx-auto focus:outline-none"
        >
          <div key={location.pathname} className="pio-page-enter">
            {children}
          </div>
        </main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <ToastContainer />
    </div>
  );
}
