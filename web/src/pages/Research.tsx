import { useState } from "react";
import { Link } from "react-router-dom";
import { Search } from "lucide-react";
import { supabase } from "../lib/supabase";
import { tasksApi } from "../lib/api";
import { useQuery } from "../lib/hooks";
import type { Task } from "../lib/types";
import { EmptyState, PageHeader, SkeletonList, useToast } from "../components/ui";
import { TaskRow } from "../components/tasks";
import { useNavigate } from "react-router-dom";

export default function Research() {
  const toast = useToast();
  const nav = useNavigate();
  const [topic, setTopic] = useState("");
  const [depth, setDepth] = useState("standard");
  const [format, setFormat] = useState("pdf");
  const [busy, setBusy] = useState(false);
  const list = useQuery<Task[]>(async () => ((await supabase.from("tasks").select("*").eq("mode", "research").order("created_at", { ascending: false }).limit(20)).data ?? []) as Task[], [], 5000);

  async function go() {
    if (topic.trim().length < 5) return toast("error", "Enter a research topic or question.");
    const pages = { quick: 3, standard: 5, deep: 6 }[depth];
    const queries = { quick: "1 search query", standard: "2 or 3 different search queries", deep: "3 different search queries" }[depth];
    const instruction = `Research: ${topic.trim()}\n\nUse ${queries} and read up to ${pages} reliable pages. Compare sources, note disagreements, cite every factual claim as [n], and finish with a ${format.toUpperCase()} report titled for this topic.`;
    setBusy(true);
    try { const r = await tasksApi("create", { instruction, title: `Research: ${topic.trim().slice(0, 70)}`, mode: "research", idempotencyKey: crypto.randomUUID() }); nav(`/tasks/${r.task.id}`); }
    catch (e) { toast("error", e instanceof Error ? e.message : "Could not start research."); } finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader title="Research" subtitle="Multi-source web research with source tracking and a cited report. Website text is treated as untrusted data." />
      <div className="card mb-6 space-y-4 p-5">
        <div><label className="lbl" htmlFor="topic">Topic or question</label><textarea id="topic" className="textarea" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. What are the best open-source vector databases in 2026?" maxLength={1500} /></div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div><label className="lbl">Depth</label><select className="select" value={depth} onChange={(e) => setDepth(e.target.value)}><option value="quick">Quick (about 3 pages)</option><option value="standard">Standard (about 5 pages)</option><option value="deep">Deep (about 6 pages, more searches)</option></select></div>
          <div><label className="lbl">Report format</label><select className="select" value={format} onChange={(e) => setFormat(e.target.value)}><option value="pdf">PDF</option><option value="docx">Word (DOCX)</option><option value="md">Markdown</option></select></div>
          <div className="flex items-end"><button className="btn btn-primary w-full" disabled={busy} onClick={go}><Search size={15} />Start research</button></div>
        </div>
        <p className="faint text-xs">Search uses Tavily or Brave if you add their key to GitHub Secrets (see README); otherwise a best-effort fallback that may be blocked.</p>
      </div>
      <h2 className="muted mb-2 text-xs font-medium uppercase tracking-wider">Research tasks</h2>
      {list.loading ? <SkeletonList rows={3} /> : (list.data ?? []).length === 0
        ? <div className="card"><EmptyState icon={<Search size={22} />} title="No research yet" text="Your reports will be listed here and in File Manager." /></div>
        : <div className="card-flat p-1">{(list.data ?? []).map((t) => <TaskRow key={t.id} t={t} />)}</div>}
      <p className="faint mt-4 text-xs">Looking for a generic task? <Link className="underline" to="/tasks">Agent Tasks</Link></p>
    </>
  );
}
