import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Ban, CheckCircle2, Download, FileText, MessageCircle, RotateCcw, ShieldAlert, Trash2, XCircle } from "lucide-react";
import { supabase } from "../lib/supabase";
import { tasksApi } from "../lib/api";
import { useQuery, useRealtime } from "../lib/hooks";
import type { AccountAction, FileRow, Task, TaskLog, TaskStep } from "../lib/types";
import { ACTIVE, duration, fmtBytes, fmtDate, providerName } from "../lib/util";
import { ConfirmDialog, EmptyState, ErrorState, Pill, ProgressBar, Skeleton, StatusBadge, useToast } from "../components/ui";
import { CopyButton, Markdown } from "../components/Markdown";
import { NeuralMap } from "../components/Neural";
import { LiveOps } from "../components/LiveOps";
import { neuralState } from "../lib/ops";

const isVid = (n: string) => /\.(mp4|webm|mov)$/i.test(n);
const isAud = (n: string) => /\.(mp3|m4a|wav|ogg)$/i.test(n);
const isImg = (n: string) => /\.(png|jpe?g|webp|gif)$/i.test(n);

/** Inline player/preview for generated video, audio and images (signed URL, loaded on demand). */
function MediaPreview({ f }: { f: FileRow }) {
  const [url, setUrl] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    supabase.storage.from("user-files").createSignedUrl(f.storage_path, 3600).then(({ data }) => { if (live) setUrl(data?.signedUrl ?? null); });
    return () => { live = false; };
  }, [open, f.storage_path]);
  if (!(isVid(f.name) || isAud(f.name) || isImg(f.name))) return null;
  if (!open) return <button className="btn btn-sm mt-1" onClick={() => setOpen(true)}>▶ Preview</button>;
  if (!url) return <p className="faint mt-1 text-xs">Loading…</p>;
  if (isVid(f.name)) return <video className="mt-2 max-h-[60vh] w-full rounded-lg bg-black" src={url} controls playsInline preload="metadata" />;
  if (isAud(f.name)) return <audio className="mt-2 w-full" src={url} controls preload="metadata" />;
  return <img className="mt-2 max-h-[60vh] rounded-lg" src={url} alt={f.name} />;
}

export function downloadFile(f: FileRow) {
  return supabase.storage.from("user-files").createSignedUrl(f.storage_path, 60, { download: f.name }).then(({ data, error }) => {
    if (error || !data) throw new Error("Could not create a download link.");
    window.open(data.signedUrl, "_blank", "noopener");
  });
}

export default function TaskDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const [tab, setTab] = useState<"steps" | "logs">("steps");
  const [confirm, setConfirm] = useState<"cancel" | "delete" | "replay" | null>(null);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(false);

  const task = useQuery<Task | null>(async () => {
    const { data, error } = await supabase.from("tasks").select("*").eq("id", id!).maybeSingle();
    if (error) throw new Error(error.message);
    return data as Task | null;
  }, [id], live ? 30000 : 3000);
  const t = task.data;
  const liveTask = !!t && (ACTIVE.includes(t.status) || t.status === "waiting_for_approval");
  const steps = useQuery<TaskStep[]>(async () => (await supabase.from("task_steps").select("*").eq("task_id", id!).order("position")).data as TaskStep[] ?? [], [id], liveTask ? (live ? 30000 : 3000) : 0);
  const logs = useQuery<TaskLog[]>(async () => ((await supabase.from("task_logs").select("*").eq("task_id", id!).order("created_at", { ascending: false }).limit(200)).data as TaskLog[] ?? []).reverse(), [id], liveTask ? (live ? 30000 : 3000) : 0);
  const files = useQuery<FileRow[]>(async () => (await supabase.from("files").select("*").eq("task_id", id!).order("created_at")).data as FileRow[] ?? [], [id], liveTask ? (live ? 30000 : 5000) : 0);
  const actions = useQuery<AccountAction[]>(async () => (await supabase.from("account_actions").select("*").eq("task_id", id!).order("created_at")).data as AccountAction[] ?? [], [id], liveTask ? (live ? 30000 : 5000) : 0);
  useRealtime("tasks", `id=eq.${id}`, () => task.reload(), setLive);
  useRealtime("task_steps", `task_id=eq.${id}`, () => steps.reload());
  useRealtime("task_logs", `task_id=eq.${id}`, () => logs.reload());
  useRealtime("files", `task_id=eq.${id}`, () => files.reload());
  useRealtime("account_actions", `task_id=eq.${id}`, () => actions.reload());

  async function act(action: string, extra: Record<string, unknown> = {}, ok = "Done.") {
    setBusy(true);
    try { await tasksApi(action, { taskId: id, ...extra }); toast("success", ok); task.reload(); logs.reload(); }
    catch (e) { toast("error", e instanceof Error ? e.message : "Action failed."); }
    finally { setBusy(false); }
  }

  const isLive = liveTask;
  if (task.loading) return <div className="space-y-4"><Skeleton className="h-8 w-72" /><Skeleton className="h-40 w-full" /></div>;
  if (task.error) return <ErrorState message={task.error} onRetry={task.reload} />;
  if (!t) return <EmptyState title="Task not found" action={<Link className="btn" to="/tasks">Back to tasks</Link>} />;

  const stalled = t.status === "running" && Date.now() - new Date(t.updated_at).getTime() > 8 * 60_000;
  const pending = t.checkpoint?.pending_approval;

  return (
    <div>
      <Link to="/tasks" className="muted mb-4 inline-flex items-center gap-1 text-sm hover:underline"><ArrowLeft size={14} />All tasks</Link>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0"><h1 className="text-xl font-semibold tracking-tight">{t.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2"><StatusBadge status={t.status} />{t.auto_retries > 0 && <Pill color="var(--warn)">Auto-retried {t.auto_retries}×</Pill>}{isLive && <Pill color={live ? "var(--ok)" : "var(--faint)"}><span className={`dot ${live ? "pulse" : ""}`} />{live ? "Live" : "Refreshing"}</Pill>}<Pill>{t.mode}</Pill>
            <Pill>{t.provider ? `${providerName(t.provider)}${t.model ? ` · ${t.model}` : ""}` : "Auto provider"}</Pill>
            <span className="faint text-xs">Started {fmtDate(t.started_at)} · {t.completed_at ? `finished ${fmtDate(t.completed_at)} · ` : ""}{duration(t.started_at, t.completed_at)}</span></div></div>
        <div className="flex gap-2">
          <Link className="btn" to={`/chat?task=${t.id}`}><MessageCircle size={15} />Chat about this task</Link>
          {(["failed", "cancelled"].includes(t.status) || stalled) && <button className="btn" disabled={busy} onClick={() => (t.checkpoint?.inflight_write ? setConfirm("replay") : act("retry", {}, "Resuming from the last checkpoint."))}><RotateCcw size={15} />{stalled ? "Resume (stalled)" : "Resume"}</button>}
          {liveTask && <button className="btn btn-danger" disabled={busy} onClick={() => setConfirm("cancel")}><Ban size={15} />Cancel</button>}
          {!liveTask && <button className="btn btn-danger btn-icon" aria-label="Delete task" onClick={() => setConfirm("delete")}><Trash2 size={15} /></button>}
        </div>
      </div>

      {t.status === "waiting_for_approval" && (
        <div className="card mb-5 p-4" style={{ borderColor: "var(--warn)" }}>
          <div className="flex items-start gap-3"><ShieldAlert style={{ color: "var(--warn)" }} className="mt-0.5 shrink-0" />
            <div className="flex-1"><p className="font-medium">The agent needs your approval</p>
              <p className="muted mt-1 text-sm">{pending?.summary ?? "A sensitive action is waiting."}</p>
              {pending?.payload && (
                <div className="mt-3 space-y-2 rounded-xl p-3" style={{ background: "var(--bg)", border: "1px solid var(--line)" }}>
                  <p className="faint text-xs">Exactly what will happen on {pending.payload.service}. Nothing else will be sent.</p>
                  {Object.entries(pending.payload.preview).map(([k, v]) => <div key={k}><p className="faint text-xs">{k}</p><p className="whitespace-pre-wrap break-words text-sm">{String(v)}</p></div>)}
                </div>)}
              <p className="faint mt-1 text-xs">Approving restarts the worker from the saved checkpoint.</p>
              <div className="mt-3 flex gap-2">
                <button className="btn btn-primary" disabled={busy} onClick={() => act("approve", { decision: "approve", payloadHash: pending?.hash }, "Approved. Resuming…")}><CheckCircle2 size={15} />Approve</button>
                <button className="btn btn-danger" disabled={busy} onClick={() => act("approve", { decision: "reject" }, "Rejected. The step will be skipped.")}><XCircle size={15} />Reject</button></div></div></div>
        </div>)}

      <div className="card glow-card mb-5 p-4 md:p-5">
        <div className="mb-3 flex items-center justify-between"><h2 className="font-semibold">Live neural map</h2><span className="faint text-xs">lit = in use now · green = done</span></div>
        <NeuralMap state={neuralState(t, steps.data ?? [])} running={liveTask} providerLabel={t.provider ? providerName(t.provider) : undefined} />
        <div className="mt-4"><LiveOps task={t} steps={steps.data ?? []} logs={logs.data ?? []} actions={actions.data ?? []} fileCount={(files.data ?? []).length} /></div>
      </div>

      <div className="card mb-5 p-4">
        <div className="mb-2 flex items-center justify-between text-sm"><span className="muted">Progress</span><span className="font-medium">{t.progress}%</span></div>
        <ProgressBar value={t.progress} status={t.status} />
        <p className="muted mt-4 whitespace-pre-wrap text-sm"><span className="faint">Instruction: </span>{t.instruction}</p>
        {stalled && <p className="mt-3 text-sm" style={{ color: "var(--warn)" }}>No update for over 8 minutes. The job may have been interrupted. Press Resume to continue from the checkpoint.</p>}
      </div>

      {t.error && <div className="mb-5"><ErrorState message={t.error} /></div>}

      <div className="grid gap-5 lg:grid-cols-5">
        <div className="space-y-5 lg:col-span-3">
          {t.result && (
            <section className="card p-5"><div className="mb-3 flex items-center justify-between"><h2 className="font-semibold">Final result</h2><CopyButton text={t.result} /></div><Markdown>{t.result}</Markdown></section>
          )}
          {t.evaluation && (
            <section className="card p-5"><h2 className="mb-3 font-semibold">Self-evaluation</h2>
              <div className="flex flex-wrap gap-2">{t.evaluation.score != null && <Pill color="var(--accent)">Score {t.evaluation.score}/10</Pill>}
                <Pill color={t.evaluation.completed ? "var(--ok)" : "var(--warn)"}>{t.evaluation.completed ? "Completed as asked" : "Needs attention"}</Pill></div>
              <ul className="muted mt-3 list-disc space-y-1 pl-5 text-sm">{(t.evaluation.checks ?? []).map((c, i) => <li key={i}>{c}</li>)}{(t.evaluation.issues ?? []).map((c, i) => <li key={`i${i}`} style={{ color: "var(--warn)" }}>{c}</li>)}</ul>
              <p className="faint mt-3 text-xs">Improvement ideas appear in Settings → Self-improvement. Nothing is applied without your approval.</p></section>)}
        </div>
        <div className="space-y-5 lg:col-span-2">
          {(actions.data ?? []).length > 0 && (
            <section className="card p-5"><h2 className="mb-3 font-semibold">Account activity</h2>
              <div className="space-y-2">{(actions.data ?? []).map((a) => (
                <div key={a.id} className="flex items-start gap-2 text-sm"><span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: a.status === "ok" ? "var(--ok)" : a.status === "rejected" ? "var(--warn)" : "var(--err)" }} />
                  <div className="min-w-0"><p className="break-words">{a.summary ?? a.action}</p><p className="faint text-xs">{a.service} · {a.is_write ? "write" : "read"} · {a.status} · {new Date(a.created_at).toLocaleTimeString()}</p></div></div>))}</div></section>)}
          <section className="card p-5"><h2 className="mb-3 font-semibold">Generated files</h2>
            {(files.data ?? []).length === 0 ? <p className="muted text-sm">No files yet.</p> : (files.data ?? []).map((f) => (
              <div key={f.id} className="flex items-start gap-3 py-1.5"><FileText size={16} className="muted shrink-0" /><div className="min-w-0 flex-1"><p className="truncate text-sm">{f.name}</p><p className="faint text-xs">{fmtBytes(f.size_bytes)}</p><MediaPreview f={f} /></div>
                <button className="btn btn-sm" aria-label="Download" onClick={() => downloadFile(f).catch((e) => toast("error", e.message))}><Download size={14} /></button></div>))}</section>
          <section className="card p-2">
            <div className="flex gap-1 p-1">{(["steps", "logs"] as const).map((x) => <button key={x} className={`btn btn-sm ${tab === x ? "" : "btn-ghost"}`} onClick={() => setTab(x)}>{x === "steps" ? `Steps (${steps.data?.length ?? 0})` : "Logs"}</button>)}</div>
            <div className="max-h-[420px] overflow-auto p-3">
              {tab === "steps" ? ((steps.data ?? []).length === 0 ? <p className="muted text-sm">The plan will appear here.</p> : (steps.data ?? []).map((s) => (
                <div key={s.id} className="flex items-start gap-3 py-2"><span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: s.status === "completed" ? "var(--ok)" : s.status === "failed" ? "var(--err)" : s.status === "running" ? "var(--accent)" : s.status === "skipped" ? "var(--warn)" : "var(--faint)" }} />
                  <div className="min-w-0"><p className="text-sm">{s.position}. {s.title}</p><p className="faint text-xs">{s.tool} · {s.status}{s.output && (s.output as any).provider ? ` · ${providerName((s.output as any).provider)}` : ""}</p></div></div>)))
                : <div className="mono space-y-1 text-xs">{(logs.data ?? []).map((l) => <p key={l.id} style={{ color: l.level === "error" ? "var(--err)" : l.level === "warn" ? "var(--warn)" : "var(--muted)" }}><span className="faint">{new Date(l.created_at).toLocaleTimeString()}</span> {l.message}</p>)}</div>}
            </div></section>
        </div>
      </div>

      <ConfirmDialog open={confirm === "replay"} danger title="Run the interrupted step again?" confirmLabel="Run it again"
        message="The job stopped while it was sending, posting or uploading, so that action may already have happened. Check your Gmail, YouTube or Instagram first. If it did not go through, confirm to run it again." onCancel={() => setConfirm(null)}
        onConfirm={async () => { await act("retry", { acknowledge: true }, "Resuming."); setConfirm(null); }} />
      <ConfirmDialog open={confirm === "cancel"} title="Cancel this task?" danger confirmLabel="Cancel task" message="The worker stops before its next step. Work already saved is kept." onCancel={() => setConfirm(null)}
        onConfirm={async () => { await act("cancel", {}, "Cancellation requested."); setConfirm(null); }} />
      <ConfirmDialog open={confirm === "delete"} title="Delete this task?" danger confirmLabel="Delete" message="The task, its steps and logs will be removed. Generated files are deleted too." onCancel={() => setConfirm(null)}
        onConfirm={async () => { await tasksApi("delete", { taskId: id, deleteFiles: true }); toast("success", "Task deleted."); nav("/tasks"); }} />
    </div>
  );
}
