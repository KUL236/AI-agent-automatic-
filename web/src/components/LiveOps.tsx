import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, Cog, Info, Plug } from "lucide-react";
import type { AccountAction, Task, TaskLog, TaskStep } from "../lib/types";
import { buildEvents, nowDoing, type OpEvent } from "../lib/ops";
import { duration } from "../lib/util";

const ICON = { log: Info, step: Cog, account: Plug } as const;
const COLOR = { info: "var(--muted)", ok: "var(--ok)", warn: "var(--warn)", error: "var(--err)" } as const;

/** "Right now" banner + a live stream of every operation as it happens. */
export function LiveOps({ task, steps, logs, actions, fileCount }: { task: Task; steps: TaskStep[]; logs: TaskLog[]; actions: AccountAction[]; fileCount: number }) {
  const live = ["queued", "planning", "running"].includes(task.status);
  const events = buildEvents(steps, logs, actions).slice(-60);
  const box = useRef<HTMLDivElement>(null);
  const [, tick] = useState(0);
  useEffect(() => { if (!live) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [live]);
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight, behavior: "smooth" }); }, [events.length]);

  const done = steps.filter((s) => s.status === "completed").length;
  const doing = nowDoing(task, steps);
  const accent = task.status === "failed" ? "var(--err)" : task.status === "completed" ? "var(--ok)" : task.status === "waiting_for_approval" ? "var(--warn)" : "var(--accent)";

  return (
    <div>
      <div className="flex flex-wrap items-center gap-4 rounded-xl p-4" style={{ background: `color-mix(in srgb, ${accent} 9%, var(--bg))`, border: `1px solid color-mix(in srgb, ${accent} 35%, var(--line))` }}>
        <span className={`dot ${live ? "pulse" : ""}`} style={{ color: accent, width: 10, height: 10 }} />
        <div className="min-w-0 flex-1"><p className="faint text-[11px] font-medium uppercase tracking-wider">Right now</p>
          <p className="truncate text-base font-medium">{doing}{live && <span className="caret" />}</p></div>
        <div className="flex gap-5 text-center text-xs">
          <div><p className="text-base font-semibold">{done}/{steps.length || "–"}</p><p className="faint">steps</p></div>
          <div><p className="text-base font-semibold">{actions.length}</p><p className="faint">account ops</p></div>
          <div><p className="text-base font-semibold">{fileCount}</p><p className="faint">files</p></div>
          <div><p className="text-base font-semibold">{duration(task.started_at, task.completed_at)}</p><p className="faint">elapsed</p></div>
        </div>
      </div>

      <div ref={box} className="mono mt-4 max-h-72 space-y-1 overflow-auto rounded-xl p-3 text-xs" style={{ background: "var(--bg)", border: "1px solid var(--line)" }} aria-live="polite">
        {events.length === 0 && <p className="faint">Waiting for the first operation…</p>}
        <AnimatePresence initial={false}>
          {events.map((e: OpEvent) => {
            const I = e.level === "error" ? AlertTriangle : e.level === "ok" ? CheckCircle2 : ICON[e.kind];
            return (
              <motion.div key={e.key} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.25 }} className="flex items-start gap-2">
                <span className="faint shrink-0">{new Date(e.at).toLocaleTimeString([], { hour12: false })}</span>
                <I size={13} className="mt-0.5 shrink-0" style={{ color: COLOR[e.level] }} />
                <span className="break-words" style={{ color: e.level === "info" ? "var(--text)" : COLOR[e.level] }}>{e.text}</span>
              </motion.div>);
          })}
        </AnimatePresence>
      </div>
    </div>
  );
}
