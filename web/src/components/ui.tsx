import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, Info, Loader2, X, XCircle, Inbox } from "lucide-react";
import type { TaskStatus } from "../lib/types";

/* ---------------- toasts ---------------- */
interface Toast { id: number; kind: "success" | "error" | "info"; text: string }
const ToastCtx = createContext<(kind: Toast["kind"], text: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast["kind"], text: string) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x.slice(-3), { id, kind, text }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), kind === "error" ? 7000 : 4000);
  }, []);
  const icon = { success: <CheckCircle2 size={16} style={{ color: "var(--ok)" }} />, error: <XCircle size={16} style={{ color: "var(--err)" }} />, info: <Info size={16} style={{ color: "var(--info)" }} /> };
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="fixed bottom-4 right-4 z-[100] flex w-[calc(100%-2rem)] max-w-sm flex-col gap-2" role="status" aria-live="polite">
        <AnimatePresence>
          {items.map((t) => (
            <motion.div key={t.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 24 }} className="card flex items-start gap-3 p-3">
              <span className="mt-0.5">{icon[t.kind]}</span>
              <p className="flex-1 text-sm">{t.text}</p>
              <button className="faint" aria-label="Dismiss" onClick={() => setItems((x) => x.filter((i) => i.id !== t.id))}><X size={14} /></button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  );
}

/* ---------------- modal + confirm ---------------- */
export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-50 flex items-center justify-center p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
          <motion.div role="dialog" aria-modal="true" aria-label={title} initial={{ scale: 0.97, y: 8 }} animate={{ scale: 1, y: 0 }}
            className={`card relative max-h-[90vh] w-full overflow-auto p-5 ${wide ? "max-w-2xl" : "max-w-md"}`}>
            <div className="mb-4 flex items-center justify-between gap-4">
              <h2 className="text-base font-semibold">{title}</h2>
              <button className="btn btn-ghost btn-icon btn-sm" aria-label="Close" onClick={onClose}><X size={16} /></button>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function ConfirmDialog({ open, title, message, confirmLabel = "Confirm", danger, onConfirm, onCancel, requireText }: {
  open: boolean; title: string; message: ReactNode; confirmLabel?: string; danger?: boolean; requireText?: string;
  onConfirm: () => void | Promise<void>; onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");
  useEffect(() => { if (!open) setTyped(""); }, [open]);
  const ok = !requireText || typed === requireText;
  return (
    <Modal open={open} onClose={onCancel} title={title}>
      <div className="flex gap-3">
        {danger && <AlertTriangle size={20} style={{ color: "var(--warn)" }} className="mt-0.5 shrink-0" />}
        <div className="text-sm muted">{message}</div>
      </div>
      {requireText && (
        <div className="mt-4">
          <label className="lbl">Type <b className="mono">{requireText}</b> to confirm</label>
          <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
        </div>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <button className="btn" onClick={onCancel}>Cancel</button>
        <button className={`btn ${danger ? "btn-danger" : "btn-primary"}`} disabled={busy || !ok}
          onClick={async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); } }}>
          {busy && <Loader2 size={14} className="animate-spin" />}{confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

/* ---------------- small pieces ---------------- */
const STATUS: Record<TaskStatus, { label: string; color: string; live?: boolean }> = {
  queued: { label: "Queued", color: "var(--muted)", live: true },
  planning: { label: "Planning", color: "var(--info)", live: true },
  running: { label: "Running", color: "var(--accent)", live: true },
  waiting_for_approval: { label: "Needs approval", color: "var(--warn)" },
  completed: { label: "Completed", color: "var(--ok)" },
  failed: { label: "Failed", color: "var(--err)" },
  cancelled: { label: "Cancelled", color: "var(--faint)" },
};
export function StatusBadge({ status }: { status: TaskStatus }) {
  const s = STATUS[status];
  return (
    <span className="badge" style={{ color: s.color, background: `color-mix(in srgb, ${s.color} 13%, transparent)` }}>
      <span className={`dot ${s.live ? "pulse" : ""}`} />{s.label}
    </span>
  );
}
export function Pill({ children, color = "var(--muted)" }: { children: ReactNode; color?: string }) {
  return <span className="badge" style={{ color, background: `color-mix(in srgb, ${color} 13%, transparent)` }}>{children}</span>;
}
export function ProgressBar({ value, status }: { value: number; status?: TaskStatus }) {
  const color = status === "failed" ? "var(--err)" : status === "completed" ? "var(--ok)" : "var(--accent)";
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ background: "var(--raised)" }} role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
      <motion.div className="h-full rounded-full" style={{ background: color }} initial={false} animate={{ width: `${value}%` }} transition={{ duration: 0.5 }} />
    </div>
  );
}
export const Skeleton = ({ className = "h-4 w-full" }: { className?: string }) => <div className={`skeleton ${className}`} />;
export function SkeletonList({ rows = 4 }: { rows?: number }) {
  return <div className="space-y-3">{Array.from({ length: rows }).map((_, i) => <Skeleton key={i} className="h-14 w-full" />)}</div>;
}
export function EmptyState({ icon, title, text, action }: { icon?: ReactNode; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <div className="mb-3 rounded-2xl p-3" style={{ background: "var(--raised)", color: "var(--muted)" }}>{icon ?? <Inbox size={22} />}</div>
      <p className="font-medium">{title}</p>
      {text && <p className="muted mt-1 max-w-sm text-sm">{text}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex items-start gap-3 rounded-xl p-4" style={{ background: "color-mix(in srgb, var(--err) 10%, transparent)", border: "1px solid color-mix(in srgb, var(--err) 30%, transparent)" }}>
      <XCircle size={18} style={{ color: "var(--err)" }} className="mt-0.5 shrink-0" />
      <div className="flex-1"><p className="text-sm font-medium">Could not load this</p><p className="muted text-sm">{message}</p></div>
      {onRetry && <button className="btn btn-sm" onClick={onRetry}>Try again</button>}
    </div>
  );
}
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-2xl font-semibold tracking-tight">{title}</h1>{subtitle && <p className="muted mt-1 max-w-2xl">{subtitle}</p>}</div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}
export function Spinner() { return <Loader2 size={16} className="animate-spin" />; }

/* tiny SVG charts */
export function BarChart({ data, height = 84 }: { data: { label: string; value: number }[]; height?: number }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="flex items-end gap-2" style={{ height }} aria-label="Bar chart">
      {data.map((d) => (
        <div key={d.label} className="flex flex-1 flex-col items-center gap-1.5">
          <div className="flex w-full flex-1 items-end">
            <motion.div className="w-full rounded-md" style={{ background: d.value ? "var(--accent)" : "var(--raised)", opacity: d.value ? 0.9 : 1 }}
              initial={{ height: 0 }} animate={{ height: `${Math.max(d.value ? 8 : 4, (d.value / max) * 100)}%` }} title={`${d.label}: ${d.value}`} />
          </div>
          <span className="faint text-[11px]">{d.label}</span>
        </div>
      ))}
    </div>
  );
}
export function Ring({ value, label, size = 88 }: { value: number; label: string; size?: number }) {
  const r = size / 2 - 7, c = 2 * Math.PI * r;
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--raised)" strokeWidth={7} />
        <motion.circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--accent)" strokeWidth={7} strokeLinecap="round"
          strokeDasharray={c} initial={{ strokeDashoffset: c }} animate={{ strokeDashoffset: c * (1 - Math.min(1, value / 100)) }} transition={{ duration: 0.8 }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center"><span className="text-lg font-semibold">{label}</span></div>
    </div>
  );
}
