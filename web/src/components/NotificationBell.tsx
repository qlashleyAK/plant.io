import { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useNotificationStore } from '../stores/notificationStore';
import { usePush } from '../hooks/usePush';
import { useNow } from '../hooks/useNow';
import { formatRelativeTime } from '../utils/time';
import {
  Bell,
  BellRing,
  X,
  Check,
  CheckCheck,
  AlertTriangle,
  Info,
  AlertCircle,
  Clock,
} from 'lucide-react';

interface Props {
  align?: 'left' | 'right';
}

interface PanelPosition {
  top: number;
  left: number;
  width: number;
}

const VIEWPORT_MARGIN = 8;
const PREFERRED_WIDTH = 384;

export function NotificationBell({ align = 'right' }: Props) {
  const unreadCount = useNotificationStore((s) => s.unreadCount);
  const notifications = useNotificationStore((s) => s.notifications);
  const loading = useNotificationStore((s) => s.loading);
  const error = useNotificationStore((s) => s.error);
  const fetchNotifications = useNotificationStore((s) => s.fetchNotifications);
  const markRead = useNotificationStore((s) => s.markRead);
  const markAllRead = useNotificationStore((s) => s.markAllRead);
  const dismiss = useNotificationStore((s) => s.dismiss);
  const dismissAll = useNotificationStore((s) => s.dismissAll);
  const clearError = useNotificationStore((s) => s.clearError);

  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<PanelPosition | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const push = usePush();
  const now = useNow(30_000);

  const computePosition = useCallback(() => {
    const btn = buttonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const width = Math.min(PREFERRED_WIDTH, Math.max(260, vw - VIEWPORT_MARGIN * 2));

    let left = align === 'left' ? rect.left : rect.right - width;
    left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - width - VIEWPORT_MARGIN));

    const top = Math.min(rect.bottom + 8, window.innerHeight - 120);
    setPosition({ top, left, width });
  }, [align]);

  useEffect(() => {
    if (!open) return;
    computePosition();
    const controller = new AbortController();
    void fetchNotifications(controller.signal);

    const handleResizeOrScroll = () => computePosition();
    window.addEventListener('resize', handleResizeOrScroll);
    window.addEventListener('scroll', handleResizeOrScroll, true);

    return () => {
      controller.abort();
      window.removeEventListener('resize', handleResizeOrScroll);
      window.removeEventListener('scroll', handleResizeOrScroll, true);
    };
  }, [open, computePosition, fetchNotifications]);

  useEffect(() => {
    if (!open) return;

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        panelRef.current &&
        !panelRef.current.contains(target) &&
        buttonRef.current &&
        !buttonRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const severityIcon = (sev: string) => {
    switch (sev) {
      case 'critical':
        return <AlertCircle size={13} className="text-red-400" aria-hidden="true" />;
      case 'warning':
        return <AlertTriangle size={13} className="text-yellow-400" aria-hidden="true" />;
      default:
        return <Info size={13} className="text-blue-400" aria-hidden="true" />;
    }
  };

  const typeIcon = (type: string) => {
    if (type === 'timepoint') {
      return <Clock size={13} className="text-purple-400" aria-hidden="true" />;
    }
    return null;
  };

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={
          unreadCount > 0 ? `Notifications (${unreadCount} unread)` : 'Notifications'
        }
        aria-expanded={open}
        aria-haspopup="dialog"
        className="relative p-2 rounded-xl text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] border border-transparent hover:border-white/[0.09] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
      >
        <Bell size={17} aria-hidden="true" />
        {unreadCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-gradient-to-b from-red-500 to-rose-600 text-white font-mono text-[10px] font-bold shadow-[0_0_12px_rgba(239,68,68,0.55)]">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open &&
        position &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Notifications"
            style={{
              position: 'fixed',
              top: `${position.top}px`,
              left: `${position.left}px`,
              width: `${position.width}px`,
            }}
            className="rounded-2xl bg-[#0c1420]/95 backdrop-blur-xl border border-white/[0.1] shadow-[0_24px_72px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.06)] z-50 overflow-hidden pio-modal-enter"
          >
            <div className="flex items-center justify-between px-4 py-3.5 border-b border-white/[0.07]">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-slate-100">Notifications</span>
                {unreadCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                    {unreadCount} new
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                {notifications.some((n) => !n.read) && (
                  <button
                    type="button"
                    onClick={() => void markAllRead()}
                    className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 rounded px-1"
                  >
                    <CheckCheck size={12} aria-hidden="true" />
                    Read all
                  </button>
                )}
                {notifications.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void dismissAll()}
                    className="text-xs text-slate-400 hover:text-slate-200 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 rounded px-1"
                  >
                    Clear all
                  </button>
                )}
              </div>
            </div>

            {push.supported && (
              <div className="px-4 py-2.5 border-b border-white/[0.06] bg-white/[0.02] space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <BellRing
                      size={12}
                      aria-hidden="true"
                      className={push.subscribed ? 'text-emerald-400' : 'text-slate-400'}
                    />
                    <span className="text-xs text-slate-300 truncate">Push to this device</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void (push.subscribed ? push.unsubscribe() : push.subscribe())}
                    disabled={push.loading || (!push.subscribed && push.permission === 'denied')}
                    className={`text-xs px-2.5 py-0.5 rounded-lg border font-medium transition-all disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 ${
                      push.subscribed
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300 hover:bg-red-500/15 hover:border-red-500/30 hover:text-red-300'
                        : 'bg-white/[0.06] border-white/[0.1] text-slate-200 hover:bg-emerald-500/15 hover:border-emerald-500/30 hover:text-emerald-300'
                    }`}
                  >
                    {push.loading ? '...' : push.subscribed ? 'On' : 'Off'}
                  </button>
                </div>
                {push.permission === 'denied' && !push.subscribed && (
                  <p className="text-[11px] text-amber-400">
                    Notifications are blocked in browser site settings.
                  </p>
                )}
                {push.error && (
                  <p role="alert" className="text-[11px] text-red-400">
                    {push.error}
                  </p>
                )}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 px-4 py-2 bg-red-500/10 border-b border-red-500/25 text-xs text-red-300"
              >
                <span className="truncate">{error}</span>
                <button
                  type="button"
                  onClick={clearError}
                  aria-label="Dismiss error"
                  className="text-red-300 hover:text-red-100 shrink-0"
                >
                  <X size={12} />
                </button>
              </div>
            )}

            <div className="max-h-96 overflow-y-auto scrollbar-thin">
              {loading && notifications.length === 0 ? (
                <div className="flex items-center justify-center py-8" role="status">
                  <div className="w-5 h-5 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
                </div>
              ) : notifications.length === 0 ? (
                <div className="px-4 py-10 text-center text-sm text-slate-500">
                  No notifications
                </div>
              ) : (
                notifications.map((n) => (
                  <div
                    key={n.id}
                    className={`flex gap-3 px-4 py-3 border-b border-white/[0.05] last:border-b-0 hover:bg-white/[0.03] transition-colors ${
                      !n.read ? 'bg-emerald-500/[0.04]' : ''
                    }`}
                  >
                    <div className="mt-0.5 flex-shrink-0">
                      {typeIcon(n.type) || severityIcon(n.severity)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <span
                          className={`text-xs font-medium ${
                            !n.read ? 'text-slate-100' : 'text-slate-400'
                          }`}
                        >
                          {n.title}
                        </span>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          {!n.read && (
                            <button
                              type="button"
                              onClick={() => void markRead(n.id)}
                              aria-label="Mark notification as read"
                              title="Mark as read"
                              className="p-1 rounded-lg text-slate-400 hover:text-emerald-400 hover:bg-white/[0.06] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
                            >
                              <Check size={12} />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void dismiss(n.id)}
                            aria-label="Dismiss notification"
                            title="Dismiss"
                            className="p-1 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-white/[0.06] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
                          >
                            <X size={12} />
                          </button>
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed break-words">
                        {n.message}
                      </p>
                      <div className="flex items-center gap-2 mt-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded-full text-[9px] uppercase font-mono font-medium border ${
                            n.severity === 'critical'
                              ? 'bg-red-500/15 text-red-300 border-red-500/30'
                              : n.severity === 'warning'
                                ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                : 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
                          }`}
                        >
                          {n.severity}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500">
                          {formatRelativeTime(n.created_at, now)}
                        </span>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
