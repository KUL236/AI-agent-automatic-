import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { Code2, FileText, Globe, HardDrive, Plug, Search, Sparkles, Table2 } from "lucide-react";
import { useState } from "react";
import { supabase } from "../lib/supabase";
import { useAuth, useQuery, useRealtime } from "../lib/hooks";
import type { FileRow, ProviderRow, Task, Usage } from "../lib/types";
import { ACTIVE, fmtBytes, providerName, timeAgo } from "../lib/util";
import { BarChart, EmptyState, ErrorState, Pill, Ring, Skeleton } from "../components/ui";
import { NewTaskForm, TaskRow } from "../components/tasks";
import { NeuralField } from "../components/Neural";
import type { TaskLog } from "../lib/types";

const QUICK = [
  { icon: Search, title: "Research a topic", text: "Multi-source research with citations", mode: "research", prompt: "Research the best AI tools for developers and create a detailed PDF report with sources." },
  { icon: FileText, title: "Summarize documents", text: "Read your uploaded files", mode: "documents", prompt: "Read my attached documents and write a clear summary with key points." },
  { icon: Table2, title: "Build a spreadsheet", text: "Compare items in Excel", mode: "auto", prompt: "Create an Excel spreadsheet comparing the top 5 project management tools by price and features." },
  { icon: Code2, title: "Write and test code", text: "Python script with tests", mode: "coding", prompt: "Create a Python script that renames files by date, test it, and explain how to run it." },
  { icon: Plug, title: "Check my accounts", text: "Gmail, YouTube, Instagram", mode: "accounts", prompt: "Check my unread Gmail from the last 3 days, summarize what needs a reply, and show my latest YouTube and Instagram numbers." },
  { icon: Globe, title: "Browse a website", text: "Open, read, screenshot", mode: "browser", prompt: "Open https://example.com, read the page and take a screenshot." },
];
const STORAGE_LIMIT = 1024 ** 3; // Supabase Free: 1 GB

export default function Dashboard() {
  const { profile, session } = useAuth();
  const [seed, setSeed] = useState<{ prompt: string; mode: string; n: number } | null>(null);
  const tasks = useQuery<Task[]>(async () => {
    const { data, error } = await supabase.from("tasks").select("*").order("created_at", { ascending: false }).limit(100);
    if (error) throw new Error(error.message);
    return (data ?? []) as Task[];
  }, [], 5000);
  useRealtime("tasks", undefined, () => tasks.reload());
  const lastLogs = useQuery<TaskLog[]>(async () => ((await supabase.from("task_logs").select("*").order("created_at", { ascending: false }).limit(40)).data ?? []) as TaskLog[], [], 20000);
  useRealtime("task_logs", undefined, () => lastLogs.reload());
  const providers = useQuery<ProviderRow[]>(async () => ((await supabase.from("model_providers").select("*").order("priority")).data ?? []) as ProviderRow[], []);
  const storage = useQuery<number>(async () => ((await supabase.from("files").select("size_bytes")).data ?? []).reduce((n, f) => n + (f.size_bytes ?? 0), 0), []);
  const usage = useQuery<Usage[]>(async () => {
    const since = new Date(Date.now() - 7 * 864e5).toISOString();
    return ((await supabase.from("usage_records").select("provider,model,tokens_in,tokens_out,latency_ms,success,created_at").gte("created_at", since).limit(2000)).data ?? []) as Usage[];
  }, []);

  const all = tasks.data ?? [];
  const active = all.filter((t) => ACTIVE.includes(t.status) || t.status === "waiting_for_approval");
  const done = all.filter((t) => t.status === "completed").length;
  const finished = all.filter((t) => ["completed", "failed", "cancelled"].includes(t.status)).length;
  const rate = finished ? Math.round((done / finished) * 100) : 0;
  const days = Array.from({ length: 7 }).map((_, i) => { const d = new Date(Date.now() - (6 - i) * 864e5); return { key: d.toDateString(), label: d.toLocaleDateString([], { weekday: "short" }).slice(0, 2), value: 0 }; });
  all.forEach((t) => { const d = days.find((x) => x.key === new Date(t.created_at).toDateString()); if (d) d.value++; });
  const tokens = (usage.data ?? []).reduce((n, u) => n + (u.tokens_in ?? 0) + (u.tokens_out ?? 0), 0);
  const calls = usage.data?.length ?? 0;
  const configured = (providers.data ?? []).filter((p) => p.key_hint);
  const name = profile?.display_name || session?.user.email?.split("@")[0] || "there";
  const hour = new Date().getHours();

  return (
    <div className="space-y-6">
      <div>
        <p className="muted text-sm">{hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"}, {name}</p>
        <h1 className="grad-text mt-1 text-3xl font-semibold tracking-tight">What should the agent work on?</h1>
      </div>

      <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="card glow-card relative overflow-hidden p-4">
        <NeuralField intensity={Math.min(1, active.length / 2)} opacity={0.55} />
        <div className="relative"><NewTaskForm key={seed?.n ?? 0} initial={seed?.prompt ?? ""} mode={seed?.mode ?? "auto"} onCreated={() => { tasks.reload(); }} /></div>
      </motion.div>
      {active.length > 0 && (
        <div className="card p-4"><p className="faint mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wider"><span className="dot pulse" style={{ color: "var(--accent)" }} />Happening now</p>
          {active.slice(0, 3).map((t) => { const l = (lastLogs.data ?? []).find((x) => x.task_id === t.id); return (
            <Link key={t.id} to={`/tasks/${t.id}`} className="row-hover flex items-center gap-3 rounded-lg px-2 py-1.5 text-sm"><span className="shrink-0 font-medium">{t.title.slice(0, 40)}</span><span className="mono muted min-w-0 flex-1 truncate text-xs">{l?.message ?? "starting…"}</span><span className="faint text-xs">{t.progress}%</span></Link>); })}</div>)}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {QUICK.map((q, i) => (
          <motion.button key={q.title} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.04 * i }}
            onClick={() => { setSeed({ prompt: q.prompt, mode: q.mode, n: Date.now() }); window.scrollTo({ top: 0, behavior: "smooth" }); }}
            className="card-flat row-hover p-4 text-left transition-colors">
            <q.icon size={18} style={{ color: "var(--accent)" }} /><p className="mt-3 text-sm font-medium">{q.title}</p><p className="muted mt-0.5 text-xs">{q.text}</p>
          </motion.button>))}
      </div>

      {tasks.error && <ErrorState message={tasks.error} onRetry={tasks.reload} />}

      <div className="grid gap-5 lg:grid-cols-3">
        <section className="card p-4 lg:col-span-2">
          <div className="mb-2 flex items-center justify-between px-2"><h2 className="font-semibold">Active tasks</h2><Link to="/tasks" className="muted text-sm hover:underline">View all</Link></div>
          {tasks.loading ? <div className="space-y-2 p-2"><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
            : active.length === 0 ? <EmptyState icon={<Sparkles size={20} />} title="Nothing running" text="Tasks you start will show up here with live progress." />
            : active.slice(0, 5).map((t) => <TaskRow key={t.id} t={t} />)}
        </section>
        <section className="card p-4">
          <h2 className="mb-4 font-semibold">Completion</h2>
          <div className="flex items-center gap-5"><Ring value={rate} label={`${rate}%`} />
            <div className="space-y-1 text-sm"><p><b>{done}</b> <span className="muted">completed</span></p><p><b>{all.filter((t) => t.status === "failed").length}</b> <span className="muted">failed</span></p><p><b>{active.length}</b> <span className="muted">active</span></p></div></div>
          <p className="muted mb-2 mt-5 text-xs">Tasks created, last 7 days</p><BarChart data={days} />
        </section>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <section className="card p-4 lg:col-span-1">
          <div className="mb-3 flex items-center justify-between"><h2 className="font-semibold">Providers</h2><Link to="/providers" className="muted text-sm hover:underline">Manage</Link></div>
          {configured.length === 0 ? <p className="muted text-sm">No providers yet. <Link className="underline" to="/providers" style={{ color: "var(--accent)" }}>Add your first API key</Link>.</p>
            : configured.map((p) => <div key={p.id} className="flex items-center justify-between py-1.5 text-sm"><span>{providerName(p.provider)}</span>
              <Pill color={p.status === "connected" ? "var(--ok)" : p.status === "untested" ? "var(--muted)" : "var(--err)"}>{p.status.replace("_", " ")}</Pill></div>)}
        </section>
        <section className="card p-4"><h2 className="mb-3 font-semibold">Usage · 7 days</h2>
          <p className="text-2xl font-semibold">{tokens.toLocaleString()}<span className="muted ml-1 text-sm font-normal">tokens</span></p>
          <p className="muted mt-1 text-sm">{calls} model calls. Token counts are reported by providers where available; streamed chat is estimated.</p></section>
        <section className="card p-4"><div className="mb-3 flex items-center gap-2"><HardDrive size={16} className="muted" /><h2 className="font-semibold">Storage</h2></div>
          <p className="text-2xl font-semibold">{fmtBytes(storage.data ?? 0)}<span className="muted ml-1 text-sm font-normal">of 1 GB</span></p>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full" style={{ background: "var(--raised)" }}><div className="h-full rounded-full" style={{ width: `${Math.min(100, ((storage.data ?? 0) / STORAGE_LIMIT) * 100)}%`, background: "var(--accent)" }} /></div>
          <p className="faint mt-2 text-xs">Your files only. Supabase Free also has a 500 MB database limit.</p></section>
      </div>

      <section className="card p-4">
        <h2 className="mb-2 px-2 font-semibold">Recent activity</h2>
        {all.slice(0, 6).map((t) => <div key={t.id} className="row-hover flex items-center justify-between rounded-lg px-2 py-2 text-sm">
          <Link to={`/tasks/${t.id}`} className="truncate">{t.title}</Link><span className="faint shrink-0 pl-3 text-xs">{t.status.replace(/_/g, " ")} · {timeAgo(t.updated_at)}</span></div>)}
        {!tasks.loading && all.length === 0 && <p className="muted p-2 text-sm">No activity yet.</p>}
      </section>
    </div>
  );
}
