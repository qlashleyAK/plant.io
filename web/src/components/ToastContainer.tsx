import { createPortal } from 'react-dom';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { useToastStore, type ToastVariant } from '../stores/toastStore';

const VARIANT_STYLES: Record<
  ToastVariant,
  {
    accentBar: string;
    iconWrap: string;
    iconColor: string;
    Icon: typeof Info;
  }
> = {
  success: {
    accentBar: 'bg-emerald-400',
    iconWrap: 'bg-emerald-500/15 border-emerald-500/25',
    iconColor: 'text-emerald-400',
    Icon: CheckCircle2,
  },
  error: {
    accentBar: 'bg-red-400',
    iconWrap: 'bg-red-500/15 border-red-500/25',
    iconColor: 'text-red-400',
    Icon: AlertCircle,
  },
  warning: {
    accentBar: 'bg-amber-400',
    iconWrap: 'bg-amber-500/15 border-amber-500/25',
    iconColor: 'text-amber-400',
    Icon: AlertTriangle,
  },
  info: {
    accentBar: 'bg-cyan-400',
    iconWrap: 'bg-cyan-500/15 border-cyan-500/25',
    iconColor: 'text-cyan-400',
    Icon: Info,
  },
};

export function ToastContainer() {
  const toasts = useToastStore((s) => s.toasts);
  const removeToast = useToastStore((s) => s.removeToast);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="region"
      aria-label="Toast notifications"
      aria-live="polite"
      aria-relevant="additions text"
      className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2.5 w-[calc(100vw-2rem)] sm:w-96 max-w-sm pointer-events-none pb-safe pr-safe"
    >
      {toasts.map((item) => {
        const style = VARIANT_STYLES[item.variant];
        const Icon = style.Icon;
        return (
          <div
            key={item.id}
            role={item.variant === 'error' ? 'alert' : 'status'}
            className="pointer-events-auto relative overflow-hidden rounded-xl bg-[#0c1420]/95 backdrop-blur-xl border border-white/[0.1] shadow-[0_14px_40px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.06)] pio-toast-enter"
          >
            <div
              aria-hidden="true"
              className={`absolute inset-y-0 left-0 w-1 ${style.accentBar}`}
            />
            <div className="flex items-start gap-3 pl-4 pr-3 py-3">
              <div
                className={`mt-0.5 flex items-center justify-center w-7 h-7 rounded-lg border shrink-0 ${style.iconWrap}`}
              >
                <Icon size={15} className={style.iconColor} aria-hidden="true" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold text-slate-100 leading-snug break-words">
                  {item.title}
                </p>
                {item.message && (
                  <p className="text-xs text-slate-400 mt-0.5 leading-relaxed break-words">
                    {item.message}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => removeToast(item.id)}
                aria-label="Dismiss notification"
                className="p-1 -mr-0.5 -mt-0.5 rounded-lg text-slate-500 hover:text-slate-200 hover:bg-white/[0.06] transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
