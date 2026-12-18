import { useState } from "react";
import { Pencil, Play, Plus, Trash2, Workflow as WorkflowIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { tasksApi } from "../lib/api";
import { useAuth, useQuery } from "../lib/hooks";
import type { Workflow } from "../lib/types";
import { ConfirmDialog, EmptyState, ErrorState, Modal, PageHeader, Pill, SkeletonList, useToast } from "../components/ui";
import { MODES } from "../components/tasks";

export default function Workflows() {
  const { session } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const [edit, setEdit] = useState<{ id?: string; name: string; description: string; instruction: string; mode: string } | null>(null);
  const [del, setDel] = useState<Workflow | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const list = useQuery<Workflow[]>(async () => {
    const { data, error } = await supabase.from("workflows").select("*").order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []) as Workflow[];
  }, []);

  async function save() {
    const e = edit!;
    if (e.name.trim().length < 2) return toast("error", "Give the workflow a name.");
    if (e.instruction.trim().length < 5) return toast("error", "Describe what the workflow should do.");
    const row = { name: e.name.trim().slice(0, 80), description: e.description.trim().slice(0, 300) || null, definition: { instruction: e.instruction.trim().slice(0, 8000), mode: e.mode } };
    const res = e.id ? await supabase.from("workflows").update(row).eq("id", e.id) : await supabase.from("workflows").insert({ ...row, user_id: session!.user.id });
    if (res.error) return toast("error", res.error.message);
    toast("success", "Workflow saved."); setEdit(null); list.reload();
  }
  async function run(w: Workflow) {
    setRunning(w.id);
    try { const r = await tasksApi("create", { workflowId: w.id, idempotencyKey: crypto.randomUUID() }); nav(`/tasks/${r.task.id}`); }
    catch (e) { toast("error", e instanceof Error ? e.message : "Could not run the workflow."); } finally { setRunning(null); }
  }
  async function toggle(w: Workflow) { await supabase.from("workflows").update({ enabled: !w.enabled }).eq("id", w.id); list.reload(); }

  return (
    <>
      <PageHeader title="Workflows" subtitle="Save instructions you repeat often. Running one creates a normal task you can follow, approve and cancel."
        actions={<button className="btn btn-primary" onClick={() => setEdit({ name: "", description: "", instruction: "", mode: "auto" })}><Plus size={15} />New workflow</button>} />
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading ? <SkeletonList /> : (list.data ?? []).length === 0 ? <div className="card"><EmptyState icon={<WorkflowIcon size={22} />} title="No workflows yet" text="Example: “Weekly AI news digest” in Research mode, producing a PDF." /></div> : (
        <div className="grid gap-4 md:grid-cols-2">{(list.data ?? []).map((w) => (
          <div key={w.id} className="card flex flex-col p-4" style={{ opacity: w.enabled ? 1 : 0.6 }}>
            <div className="flex items-start justify-between gap-2"><div><p className="font-semibold">{w.name}</p>{w.description && <p className="muted mt-0.5 text-sm">{w.description}</p>}</div><Pill>{w.definition.mode ?? "auto"}</Pill></div>
            <p className="muted mono mt-3 line-clamp-3 text-xs">{w.definition.instruction}</p>
            <div className="mt-4 flex items-center gap-2"><button className="btn btn-primary btn-sm" disabled={!w.enabled || running === w.id} onClick={() => run(w)}><Play size={13} />Run now</button>
              <button className="btn btn-sm" onClick={() => toggle(w)}>{w.enabled ? "Disable" : "Enable"}</button>
              <button className="btn btn-sm btn-icon ml-auto" aria-label="Edit" onClick={() => setEdit({ id: w.id, name: w.name, description: w.description ?? "", instruction: w.definition.instruction ?? "", mode: w.definition.mode ?? "auto" })}><Pencil size={14} /></button>
              <button className="btn btn-sm btn-icon btn-danger" aria-label="Delete" onClick={() => setDel(w)}><Trash2 size={14} /></button></div></div>))}</div>)}

      <Modal wide open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? "Edit workflow" : "New workflow"}>
        <div className="space-y-4"><div className="grid gap-4 sm:grid-cols-2"><div><label className="lbl">Name</label><input className="input" value={edit?.name ?? ""} onChange={(e) => setEdit({ ...edit!, name: e.target.value })} maxLength={80} /></div>
          <div><label className="lbl">Mode</label><select className="select" value={edit?.mode} onChange={(e) => setEdit({ ...edit!, mode: e.target.value })}>{MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select></div></div>
          <div><label className="lbl">Description (optional)</label><input className="input" value={edit?.description ?? ""} onChange={(e) => setEdit({ ...edit!, description: e.target.value })} maxLength={300} /></div>
          <div><label className="lbl">Instruction</label><textarea className="textarea" style={{ minHeight: 140 }} value={edit?.instruction ?? ""} onChange={(e) => setEdit({ ...edit!, instruction: e.target.value })} maxLength={8000} /></div>
          <div className="flex justify-end gap-2"><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn btn-primary" onClick={save}>Save workflow</button></div></div>
      </Modal>
      <ConfirmDialog open={!!del} danger title="Delete this workflow?" confirmLabel="Delete" message={<>“{del?.name}” will be removed. Tasks it already created are kept.</>} onCancel={() => setDel(null)}
        onConfirm={async () => { await supabase.from("workflows").delete().eq("id", del!.id); toast("success", "Workflow deleted."); setDel(null); list.reload(); }} />
    </>
  );
}
