import { useMemo, useState } from "react";
import { BadgeCheck, Brain, Pencil, Plus, Search, ShieldAlert, Trash2 } from "lucide-react";
import { supabase } from "../lib/supabase";
import { useAuth, useQuery } from "../lib/hooks";
import type { Memory } from "../lib/types";
import { looksSecret, timeAgo } from "../lib/util";
import { ConfirmDialog, EmptyState, ErrorState, Modal, PageHeader, Pill, SkeletonList, useToast } from "../components/ui";

const CATS: Record<string, string> = { preference: "User preferences", project: "Project context", previous_task: "Previous tasks", decision: "Important decisions", fact: "Useful facts", workflow_preference: "Workflow preferences" };

export default function MemoryPage() {
  const { session } = useAuth();
  const toast = useToast();
  const [cat, setCat] = useState("all");
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<Partial<Memory> | null>(null);
  const [del, setDel] = useState<Memory | null>(null);
  const list = useQuery<Memory[]>(async () => {
    const { data, error } = await supabase.from("memories").select("*").order("created_at", { ascending: false }).limit(500);
    if (error) throw new Error(error.message);
    return (data ?? []) as Memory[];
  }, []);
  const rows = useMemo(() => (list.data ?? []).filter((m) => (cat === "all" || m.category === cat) && (!q || m.content.toLowerCase().includes(q.toLowerCase()))), [list.data, cat, q]);

  async function save() {
    const e = edit!;
    const content = (e.content ?? "").trim();
    if (content.length < 5) return toast("error", "Write at least a short sentence.");
    if (looksSecret(content)) return toast("error", "That looks like a password or API key. Secrets are never stored in memory.");
    const row = { content: content.slice(0, 1000), category: e.category ?? "fact", verified: e.verified ?? true };
    const res = e.id ? await supabase.from("memories").update(row).eq("id", e.id)
      : await supabase.from("memories").insert({ ...row, user_id: session!.user.id, source: "manual" });
    if (res.error) return toast("error", res.error.message);
    toast("success", "Memory saved."); setEdit(null); list.reload();
  }
  async function toggle(m: Memory) { await supabase.from("memories").update({ verified: !m.verified }).eq("id", m.id); list.reload(); }
  async function remove(m: Memory) { const { error } = await supabase.from("memories").delete().eq("id", m.id); if (error) toast("error", error.message); else toast("success", "Memory deleted."); setDel(null); list.reload(); }

  return (
    <>
      <PageHeader title="Memory" subtitle="Long-term context the agent can use. You can inspect, edit and delete everything. Unverified items are treated as guesses, not facts."
        actions={<button className="btn btn-primary" onClick={() => setEdit({ category: "preference", verified: true, content: "" })}><Plus size={15} />Add memory</button>} />
      <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_220px]">
        <div className="relative"><Search size={15} className="faint absolute left-3 top-3" /><input className="input !pl-9" placeholder="Search memories" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search memories" /></div>
        <select className="select" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category"><option value="all">All categories</option>{Object.entries(CATS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      </div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading ? <SkeletonList /> : rows.length === 0 ? <div className="card"><EmptyState icon={<Brain size={22} />} title="No memories" text="Add preferences yourself, or let the agent suggest some after tasks (you can turn that off in Settings)." /></div> : (
        <div className="card-flat p-1">{rows.map((m) => (
          <div key={m.id} className="row-hover flex items-start gap-3 rounded-xl px-3 py-3">
            <div className="min-w-0 flex-1"><p className="text-sm">{m.content}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-2"><Pill>{CATS[m.category] ?? m.category}</Pill>
                {m.verified ? <Pill color="var(--ok)"><BadgeCheck size={12} />verified</Pill> : <Pill color="var(--warn)"><ShieldAlert size={12} />unverified</Pill>}
                <span className="faint text-xs">{m.source ?? "unknown source"} · {timeAgo(m.created_at)}</span></div></div>
            <button className="btn btn-sm" onClick={() => toggle(m)}>{m.verified ? "Unverify" : "Verify"}</button>
            <button className="btn btn-sm btn-icon" aria-label="Edit" onClick={() => setEdit(m)}><Pencil size={14} /></button>
            <button className="btn btn-sm btn-icon btn-danger" aria-label="Delete" onClick={() => setDel(m)}><Trash2 size={14} /></button></div>))}</div>)}

      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? "Edit memory" : "Add memory"}>
        <div className="space-y-4"><div><label className="lbl">Category</label><select className="select" value={edit?.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })}>{Object.entries(CATS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
          <div><label className="lbl">What should the agent remember?</label><textarea className="textarea" value={edit?.content ?? ""} onChange={(e) => setEdit({ ...edit, content: e.target.value })} maxLength={1000} placeholder="e.g. I prefer reports in PDF with a short executive summary." /></div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={edit?.verified ?? false} onChange={(e) => setEdit({ ...edit, verified: e.target.checked })} />I confirm this is accurate</label>
          <p className="faint text-xs">Never store passwords, API keys or card numbers here.</p>
          <div className="flex justify-end gap-2"><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn btn-primary" onClick={save}>Save</button></div></div>
      </Modal>
      <ConfirmDialog open={!!del} danger title="Delete this memory?" confirmLabel="Delete" message="The agent will no longer use it." onCancel={() => setDel(null)} onConfirm={() => remove(del!)} />
    </>
  );
}
