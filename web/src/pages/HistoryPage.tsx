import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { History, Search } from "lucide-react";
import { supabase } from "../lib/supabase";
import { useQuery } from "../lib/hooks";
import type { Task } from "../lib/types";
import { duration, fmtDate, providerName } from "../lib/util";
import { EmptyState, ErrorState, PageHeader, SkeletonList, StatusBadge } from "../components/ui";

export default function HistoryPage() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [mode, setMode] = useState("all");
  const list = useQuery<Task[]>(async () => {
    const { data, error } = await supabase.from("tasks").select("*").order("created_at", { ascending: false }).limit(500);
    if (error) throw new Error(error.message);
    return (data ?? []) as Task[];
  }, []);
  const rows = useMemo(() => (list.data ?? []).filter((t) =>
    (status === "all" || t.status === status) && (mode === "all" || t.mode === mode) &&
    (!q.trim() || `${t.title} ${t.instruction} ${t.result ?? ""}`.toLowerCase().includes(q.toLowerCase()))), [list.data, q, status, mode]);

  return (
    <>
      <PageHeader title="Task History" subtitle="Search everything the agent has done for you." />
      <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_180px_160px]">
        <div className="relative"><Search size={15} className="faint absolute left-3 top-3" /><input className="input !pl-9" placeholder="Search titles, instructions and results" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search tasks" /></div>
        <select className="select" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="all">All statuses</option>{["queued", "planning", "running", "waiting_for_approval", "completed", "failed", "cancelled"].map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}</select>
        <select className="select" value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Mode"><option value="all">All modes</option>{["auto", "research", "coding", "browser", "documents"].map((s) => <option key={s}>{s}</option>)}</select>
      </div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading ? <SkeletonList /> : rows.length === 0 ? <div className="card"><EmptyState icon={<History size={22} />} title={(list.data ?? []).length ? "No matches" : "No history yet"} text={(list.data ?? []).length ? "Try a different search or filter." : "Completed tasks will be listed here."} /></div> : (
        <div className="card overflow-x-auto"><table className="w-full min-w-[640px] text-sm"><thead><tr className="muted text-left text-xs uppercase tracking-wider"><th className="p-3">Task</th><th className="p-3">Status</th><th className="p-3">Provider</th><th className="p-3">Duration</th><th className="p-3">Created</th></tr></thead>
          <tbody>{rows.map((t) => <tr key={t.id} className="row-hover" style={{ borderTop: "1px solid var(--line-soft)" }}>
            <td className="max-w-[320px] p-3"><Link to={`/tasks/${t.id}`} className="block truncate font-medium hover:underline">{t.title}</Link><span className="faint text-xs">{t.mode}</span></td>
            <td className="p-3"><StatusBadge status={t.status} /></td><td className="muted p-3">{t.provider ? providerName(t.provider) : "—"}</td>
            <td className="muted p-3">{duration(t.started_at, t.completed_at)}</td><td className="muted p-3">{fmtDate(t.created_at)}</td></tr>)}</tbody></table></div>)}
      <p className="faint mt-3 text-xs">{rows.length} of {(list.data ?? []).length} tasks</p>
    </>
  );
}
