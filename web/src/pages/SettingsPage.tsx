import { useState } from "react";
import { Check, History, KeyRound, Moon, Palette, ShieldAlert, SlidersHorizontal, Sparkles, Sun, X } from "lucide-react";
import { supabase } from "../lib/supabase";
import { tasksApi } from "../lib/api";
import { useAuth, useQuery } from "../lib/hooks";
import type { Proposal, PromptVersion } from "../lib/types";
import { timeAgo } from "../lib/util";
import { ConfirmDialog, EmptyState, PageHeader, Pill, useToast } from "../components/ui";

const TABS = [
  { id: "profile", label: "Profile", icon: Palette }, { id: "limits", label: "Agent limits", icon: SlidersHorizontal },
  { id: "improve", label: "Self-improvement", icon: Sparkles }, { id: "security", label: "Security", icon: KeyRound },
] as const;

export default function SettingsPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("profile");
  return (
    <>
      <PageHeader title="Settings" />
      <div className="mb-6 flex flex-wrap gap-1">{TABS.map((t) => <button key={t.id} className={`btn ${tab === t.id ? "" : "btn-ghost"}`} onClick={() => setTab(t.id)}><t.icon size={15} />{t.label}</button>)}</div>
      {tab === "profile" && <Profile />}{tab === "limits" && <Limits />}{tab === "improve" && <Improve />}{tab === "security" && <Security />}
    </>
  );
}

function Profile() {
  const { profile, setTheme, refreshProfile, session } = useAuth();
  const toast = useToast();
  const [name, setName] = useState(profile?.display_name ?? "");
  return (
    <div className="card max-w-xl space-y-5 p-5">
      <div><label className="lbl">Email</label><input className="input" value={session?.user.email ?? ""} disabled /></div>
      <div><label className="lbl" htmlFor="dn">Display name</label><div className="flex gap-2"><input id="dn" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
        <button className="btn btn-primary" onClick={async () => { const { error } = await supabase.from("profiles").update({ display_name: name.trim() || null }).eq("id", session!.user.id); error ? toast("error", error.message) : (toast("success", "Saved."), refreshProfile()); }}>Save</button></div></div>
      <div><label className="lbl">Theme</label><div className="flex gap-2">
        {(["dark", "light"] as const).map((t) => <button key={t} className={`btn ${profile?.theme === t ? "btn-primary" : ""}`} onClick={() => setTheme(t)}>{t === "dark" ? <Moon size={14} /> : <Sun size={14} />}{t === "dark" ? "Dark" : "Light"}</button>)}</div></div>
    </div>
  );
}

function Limits() {
  const { profile, refreshProfile, session } = useAuth();
  const toast = useToast();
  const s = profile?.settings ?? {};
  const [steps, setSteps] = useState<number>(s.limits?.max_steps ?? 10);
  const [mins, setMins] = useState<number>(s.limits?.max_minutes ?? 22);
  const [calls, setCalls] = useState<number>(s.limits?.max_llm_calls ?? 40);
  const [mem, setMem] = useState<boolean>(s.auto_memory ?? true);
  const [retry, setRetry] = useState<boolean>(s.auto_retry ?? true);
  async function save() {
    const settings = { ...s, auto_memory: mem, auto_retry: retry, limits: { max_steps: steps, max_minutes: mins, max_llm_calls: calls } };
    const { error } = await supabase.from("profiles").update({ settings }).eq("id", session!.user.id);
    error ? toast("error", error.message) : (toast("success", "Limits saved. They apply to new tasks."), refreshProfile());
  }
  const num = (v: number, set: (n: number) => void, min: number, max: number, label: string, help: string) => (
    <div><label className="lbl">{label}</label><input className="input" type="number" min={min} max={max} value={v} onChange={(e) => set(Math.max(min, Math.min(max, Number(e.target.value) || min)))} /><p className="faint mt-1 text-xs">{help}</p></div>);
  return (
    <div className="card max-w-xl space-y-5 p-5">
      {num(steps, setSteps, 3, 15, "Maximum steps per task", "3 to 15. Prevents endless plans.")}
      {num(mins, setMins, 3, 28, "Time limit per run (minutes)", "GitHub jobs stop at 30 minutes. Progress is checkpointed, so you can Resume.")}
      {num(calls, setCalls, 5, 80, "Maximum model calls per task", "Protects your free provider quotas.")}
      <label className="flex items-start gap-3 text-sm"><input className="mt-1" type="checkbox" checked={mem} onChange={(e) => setMem(e.target.checked)} /><span>Let the agent suggest memories after tasks<br /><span className="muted text-xs">They are saved as unverified and never include secrets. You can review them in Memory.</span></span></label>
      <label className="flex items-start gap-3 text-sm"><input className="mt-1" type="checkbox" checked={retry} onChange={(e) => setRetry(e.target.checked)} /><span>Restart failed or interrupted tasks automatically<br /><span className="muted text-xs">Up to 3 times (about 3, 6 and 12 minutes later), continuing from the last saved step. Only for temporary problems such as provider outages or timeouts. Problems that need you (a disconnected account, an uncertain send/upload) are never retried automatically.</span></span></label>
      <button className="btn btn-primary" onClick={save}>Save limits</button>
    </div>
  );
}

function Improve() {
  const toast = useToast();
  const { session } = useAuth();
  const props = useQuery<Proposal[]>(async () => ((await supabase.from("proposals").select("*").order("created_at", { ascending: false }).limit(50)).data ?? []) as Proposal[], []);
  const vers = useQuery<PromptVersion[]>(async () => ((await supabase.from("prompt_versions").select("*").order("name").order("version", { ascending: false })).data ?? []) as PromptVersion[], []);
  const [rollback, setRollback] = useState<string | null>(null);

  async function decide(p: Proposal, status: "approved" | "rejected") {
    await supabase.from("proposals").update({ status, decided_at: new Date().toISOString() }).eq("id", p.id);
    if (status === "approved" && p.kind === "prompt" && p.target && p.suggested_text) {
      const max = Math.max(0, ...(vers.data ?? []).filter((v) => v.name === p.target).map((v) => v.version));
      await supabase.from("prompt_versions").insert({ user_id: session!.user.id, name: p.target, version: max + 1, content: p.suggested_text, active: false, note: p.title });
      toast("success", "Approved. A new inactive prompt version was created. Activate it below when you are ready.");
    } else toast("success", status === "approved" ? "Approved. Apply it yourself, then mark it applied." : "Rejected.");
    props.reload(); vers.reload();
  }
  async function activate(v: PromptVersion | null, name: string) {
    await supabase.from("prompt_versions").update({ active: false }).eq("name", name);
    if (v) await supabase.from("prompt_versions").update({ active: true }).eq("id", v.id);
    toast("success", v ? `Version ${v.version} of the ${name} prompt is active.` : `Back to the built-in ${name} prompt.`); vers.reload(); setRollback(null);
  }

  return (
    <div className="space-y-8">
      <p className="muted max-w-2xl text-sm">After each task the agent may suggest improvements. <b>Nothing is applied automatically.</b> Prompt suggestions become versioned, optional guidance added on top of the built-in prompt, and you can roll back at any time. Code and workflow ideas are text only: you decide whether to apply them in your repository.</p>
      <section><h2 className="mb-3 font-semibold">Proposals</h2>
        {(props.data ?? []).length === 0 ? <div className="card"><EmptyState icon={<Sparkles size={22} />} title="No proposals yet" text="They appear after tasks are evaluated." /></div> :
          <div className="space-y-3">{(props.data ?? []).map((p) => (
            <div key={p.id} className="card p-4"><div className="flex flex-wrap items-center gap-2"><p className="font-medium">{p.title}</p><Pill>{p.kind}</Pill><Pill color={p.status === "pending" ? "var(--warn)" : p.status === "rejected" ? "var(--faint)" : "var(--ok)"}>{p.status}</Pill><span className="faint ml-auto text-xs">{timeAgo(p.created_at)}</span></div>
              <p className="muted mt-2 text-sm">{p.description}</p>
              {p.suggested_text && <pre className="mono mt-3 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg p-3 text-xs" style={{ background: "var(--bg)", border: "1px solid var(--line)" }}>{p.suggested_text}</pre>}
              <div className="mt-3 flex gap-2">{p.status === "pending" && <><button className="btn btn-sm btn-primary" onClick={() => decide(p, "approved")}><Check size={13} />Approve</button><button className="btn btn-sm" onClick={() => decide(p, "rejected")}><X size={13} />Reject</button></>}
                {p.status === "approved" && p.kind !== "prompt" && <button className="btn btn-sm" onClick={async () => { await supabase.from("proposals").update({ status: "applied" }).eq("id", p.id); props.reload(); }}>Mark as applied</button>}</div></div>))}</div>}
      </section>
      <section><h2 className="mb-3 flex items-center gap-2 font-semibold"><History size={16} />Prompt versions</h2>
        {(vers.data ?? []).length === 0 ? <p className="muted text-sm">No custom versions. The built-in prompts are in use.</p> : (
          <div className="card-flat divide-y" style={{ borderColor: "var(--line)" }}>{(vers.data ?? []).map((v) => (
            <div key={v.id} className="flex flex-wrap items-center gap-3 p-3 text-sm" style={{ borderTop: "1px solid var(--line-soft)" }}><Pill>{v.name} v{v.version}</Pill><span className="muted min-w-0 flex-1 truncate">{v.note ?? v.content.slice(0, 80)}</span>
              {v.active ? <><Pill color="var(--ok)">active</Pill><button className="btn btn-sm" onClick={() => setRollback(v.name)}>Roll back to built-in</button></> : <button className="btn btn-sm" onClick={() => activate(v, v.name)}>Activate</button>}</div>))}</div>)}
      </section>
      <ConfirmDialog open={!!rollback} title="Return to the built-in prompt?" message="The custom guidance stops being used. You can re-activate any version later." confirmLabel="Roll back" onCancel={() => setRollback(null)} onConfirm={() => activate(null, rollback!)} />
    </div>
  );
}

function Security() {
  const { signOut } = useAuth();
  const toast = useToast();
  const [pw, setPw] = useState("");
  const [wipe, setWipe] = useState(false);
  return (
    <div className="max-w-xl space-y-6">
      <div className="card space-y-3 p-5"><h2 className="font-semibold">Change password</h2><input className="input" type="password" autoComplete="new-password" placeholder="New password (8+ characters)" value={pw} onChange={(e) => setPw(e.target.value)} />
        <button className="btn btn-primary" disabled={pw.length < 8} onClick={async () => { const { error } = await supabase.auth.updateUser({ password: pw }); error ? toast("error", error.message) : (toast("success", "Password updated."), setPw("")); }}>Update password</button></div>
      <div className="card space-y-3 p-5"><h2 className="font-semibold">Sessions</h2><p className="muted text-sm">Sign out on all devices.</p><button className="btn" onClick={async () => { await supabase.auth.signOut({ scope: "global" }); await signOut(); }}>Sign out everywhere</button></div>
      <div className="card space-y-3 p-5" style={{ borderColor: "color-mix(in srgb, var(--err) 40%, var(--line))" }}><h2 className="flex items-center gap-2 font-semibold" style={{ color: "var(--err)" }}><ShieldAlert size={16} />Danger zone</h2>
        <p className="muted text-sm">Delete all tasks, files, conversations, memories, workflows and usage history. Provider keys and your account are kept.</p><button className="btn btn-danger" onClick={() => setWipe(true)}>Delete my data…</button></div>
      <ConfirmDialog open={wipe} danger requireText="DELETE MY DATA" title="Delete all your data?" confirmLabel="Delete everything" message="This cannot be undone." onCancel={() => setWipe(false)}
        onConfirm={async () => { try { await tasksApi("wipe", { confirm: "DELETE MY DATA" }); toast("success", "Your data was deleted."); } catch (e) { toast("error", e instanceof Error ? e.message : "Failed."); } setWipe(false); }} />
    </div>
  );
}
