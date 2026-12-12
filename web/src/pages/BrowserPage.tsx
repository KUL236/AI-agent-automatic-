import { useState } from "react";
import { Globe, ShieldCheck } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { tasksApi } from "../lib/api";
import { useQuery } from "../lib/hooks";
import type { Task } from "../lib/types";
import { EmptyState, PageHeader, SkeletonList, useToast } from "../components/ui";
import { TaskRow } from "../components/tasks";

export default function BrowserPage() {
  const toast = useToast();
  const nav = useNavigate();
  const [url, setUrl] = useState("https://");
  const [goal, setGoal] = useState("");
  const [shot, setShot] = useState(true);
  const [forms, setForms] = useState(false);
  const [busy, setBusy] = useState(false);
  const list = useQuery<Task[]>(async () => ((await supabase.from("tasks").select("*").eq("mode", "browser").order("created_at", { ascending: false }).limit(20)).data ?? []) as Task[], [], 5000);

  async function go() {
    if (!/^https?:\/\/[^\s/]+\.[^\s]+/.test(url.trim())) return toast("error", "Enter a full website address starting with http:// or https://");
    if (goal.trim().length < 5) return toast("error", "Tell the agent what to do on the page.");
    const instruction = `Open ${url.trim()} in the browser and do this: ${goal.trim()}\n${shot ? "Take a screenshot.\n" : ""}${forms ? "You may fill form fields, but every fill or submit must wait for my approval." : "Do NOT fill or submit any forms."}\nDo not attempt to bypass logins, CAPTCHAs or security checks.`;
    setBusy(true);
    try { const r = await tasksApi("create", { instruction, title: `Browse: ${url.trim().slice(0, 70)}`, mode: "browser", idempotencyKey: crypto.randomUUID() }); nav(`/tasks/${r.task.id}`); }
    catch (e) { toast("error", e instanceof Error ? e.message : "Could not start the browser task."); } finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader title="Browser Automation" subtitle="The agent drives a real Chromium browser on GitHub Actions. Form filling and submitting always pause for your approval." />
      <div className="card mb-6 space-y-4 p-5">
        <div><label className="lbl" htmlFor="u">Website</label><input id="u" className="input" value={url} onChange={(e) => setUrl(e.target.value)} /></div>
        <div><label className="lbl" htmlFor="g">What should the agent do?</label><textarea id="g" className="textarea" value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="e.g. Read the pricing page and extract the plan names and prices." /></div>
        <div className="flex flex-wrap gap-5 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={shot} onChange={(e) => setShot(e.target.checked)} />Capture screenshot</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={forms} onChange={(e) => setForms(e.target.checked)} />Allow form filling (needs approval)</label>
        </div>
        <div className="flex items-center justify-between gap-3"><p className="muted flex items-center gap-2 text-xs"><ShieldCheck size={14} />Private/local addresses are blocked. CAPTCHAs are never bypassed.</p>
          <button className="btn btn-primary" disabled={busy} onClick={go}><Globe size={15} />Start browsing</button></div>
      </div>
      <h2 className="muted mb-2 text-xs font-medium uppercase tracking-wider">Browser tasks</h2>
      {list.loading ? <SkeletonList rows={3} /> : (list.data ?? []).length === 0
        ? <div className="card"><EmptyState icon={<Globe size={22} />} title="No browser tasks yet" text="Screenshots and downloads are saved to File Manager." /></div>
        : <div className="card-flat p-1">{(list.data ?? []).map((t) => <TaskRow key={t.id} t={t} />)}</div>}
    </>
  );
}
