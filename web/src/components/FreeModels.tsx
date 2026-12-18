import { useMemo, useState } from "react";
import { ExternalLink, Gift, ShieldAlert, ShieldCheck, Wrench } from "lucide-react";
import { freeModelsApi, providersApi } from "../lib/api";
import { useQuery } from "../lib/hooks";
import type { FreeModel, ProviderRow } from "../lib/types";
import { ErrorState, Pill, SkeletonList, Spinner, useToast } from "./ui";

const TASKS = [["general", "General"], ["planning", "Planning"], ["coding", "Coding"], ["research", "Research"], ["summarization", "Summaries"]] as const;
const fmtCtx = (n: number | null) => (n ? (n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}K`) : "?");

/** Free LLM list from github.com/ClawLabsAI/free-ai-models (updated daily). "Use" sets that model on your OpenRouter provider for a task type. */
export default function FreeModels({ openrouter, onChange }: { openrouter?: ProviderRow; onChange: () => void }) {
  const toast = useToast();
  const [privateOnly, setPrivateOnly] = useState(true);
  const [all, setAll] = useState(false);
  const [task, setTask] = useState<string>("general");
  const [busy, setBusy] = useState<string | null>(null);
  const q = useQuery(() => freeModelsApi(), []);
  const hasKey = !!openrouter?.key_hint;
  const shown = useMemo(() => {
    const m = (q.data?.models ?? []).filter((x) => !privateOnly || x.dataUse !== "may-train");
    return all ? m : m.slice(0, 6);
  }, [q.data, privateOnly, all]);
  const current = openrouter?.settings?.models ?? {};

  async function use(m: FreeModel) {
    if (!hasKey) return toast("error", "Pehle OpenRouter ka (free) API key neeche save karo, phir model chuno.");
    if (m.dataUse === "may-train" && !window.confirm(`${m.name} ke host aapke prompts par train kar sakte hain. Mail ya private baatein isse mat bhejna. Phir bhi use karein?`)) return;
    setBusy(m.id);
    try {
      await providersApi("update", "openrouter", { settings: { models: { [task]: m.id } } });
      toast("success", `${m.name} ab OpenRouter par "${task}" kaam ke liye set hai. Test Connection chala lo.`); onChange();
    } catch (e) { toast("error", e instanceof Error ? e.message : "Could not save."); } finally { setBusy(null); }
  }

  return (
    <div className="card mb-6 p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}><Gift size={18} /></div>
        <div className="min-w-0 flex-1"><h2 className="text-base font-semibold">Free models (roz update hoti list)</h2>
          <p className="muted text-sm">Quality se ranked, aur ye bhi ki host aapke prompts par train karta hai ya nahi. Source: <a className="underline" href="https://github.com/ClawLabsAI/free-ai-models" target="_blank" rel="noopener noreferrer">ClawLabsAI/free-ai-models</a>{q.data?.updatedAt ? ` · ${new Date(q.data.updatedAt).toLocaleDateString()}` : ""}{q.data?.stale ? " · purani copy" : ""}.</p></div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked={privateOnly} onChange={(e) => setPrivateOnly(e.target.checked)} />Wo models chhupao jo prompts par train kar sakte hain</label>
        <label className="ml-auto flex items-center gap-2"><span className="muted">Kaam:</span>
          <select className="select !h-9 !w-auto text-xs" value={task} onChange={(e) => setTask(e.target.value)} aria-label="Task type">{TASKS.map(([id, l]) => <option key={id} value={id}>{l}</option>)}</select></label>
      </div>
      {!hasKey && <p className="mt-3 rounded-xl p-3 text-sm" style={{ background: "var(--raised)", color: "var(--warn)" }}>Ye models OpenRouter se chalte hain. Neeche OpenRouter card mein apna free key daalo, phir yahan "Use" kaam karega.</p>}
      {q.error && <div className="mt-3"><ErrorState message={q.error} onRetry={q.reload} /></div>}
      {q.loading ? <div className="mt-3"><SkeletonList rows={3} /></div> : (
        <ul className="mt-3 divide-y" style={{ borderColor: "var(--line-soft)" }}>
          {shown.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
              <span className="faint w-6 text-center text-xs">#{m.rank}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{m.name}</p>
                <p className="faint flex flex-wrap items-center gap-x-2 text-xs"><span>Score {Math.round(m.score)}</span><span>· {fmtCtx(m.context)} context</span>{m.rateLimit && <span>· {m.rateLimit}</span>}{m.tools && <span className="inline-flex items-center gap-1">· <Wrench size={11} />tools</span>}</p>
              </div>
              {m.dataUse === "no-training" ? <Pill color="var(--ok)"><ShieldCheck size={12} /> train nahi karta</Pill> : m.dataUse === "may-train" ? <Pill color="var(--err)"><ShieldAlert size={12} /> train kar sakta hai</Pill> : <Pill>policy pata nahi</Pill>}
              {m.source && <a className="btn btn-ghost btn-icon btn-sm" href={m.source} target="_blank" rel="noopener noreferrer" aria-label={`${m.name} page`}><ExternalLink size={14} /></a>}
              <button className="btn btn-sm" disabled={busy !== null} onClick={() => void use(m)}>{busy === m.id ? <Spinner /> : null}{current[task] === m.id ? "✓ Set" : "Use"}</button>
            </li>))}
          {!q.loading && shown.length === 0 && !q.error && <li className="faint py-3 text-sm">Is filter mein koi model nahi mila.</li>}
        </ul>)}
      {(q.data?.models.length ?? 0) > 6 && <button className="muted mt-2 text-xs underline" onClick={() => setAll((v) => !v)}>{all ? "Kam dikhao" : "Sab dikhao"}</button>}
    </div>
  );
}
