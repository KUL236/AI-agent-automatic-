import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, Lock, Mail, PlugZap, Unplug, Youtube, Instagram } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { api } from "../lib/api";
import { useQuery, useRealtime } from "../lib/hooks";
import type { AccountAction, ConnectedAccount } from "../lib/types";
import { timeAgo } from "../lib/util";
import { ConfirmDialog, EmptyState, ErrorState, PageHeader, Pill, SkeletonList, useToast } from "../components/ui";

type Svc = ConnectedAccount["service"];
const SERVICES: { id: Svc; name: string; icon: typeof Mail; can: string[]; approval: string[]; never: string; note?: string }[] = [
  { id: "gmail", name: "Gmail", icon: Mail,
    can: ["Search and read your email", "Save drafts"], approval: ["Send an email or reply (you see the exact text first)"], never: "Cannot delete mail, change filters or forward automatically.",
    note: "Google apps in Testing mode lose access every 7 days. Publish the app (In production) so the login lasts; see README." },
  { id: "youtube", name: "YouTube", icon: Youtube,
    can: ["Read channel stats, videos and comments"], approval: ["Reply to a comment", "Upload a video"], never: "Cannot delete videos or change channel settings.",
    note: "Uploads from a new API project are forced to private by YouTube until the project passes an API audit." },
  { id: "instagram", name: "Instagram", icon: Instagram,
    can: ["Read your profile, posts and comments"], approval: ["Publish a photo or reel", "Reply to a comment"], never: "Cannot read or send direct messages, or delete posts.",
    note: "Needs a Business or Creator account and a Meta developer app. Login lasts 60 days and renews automatically each week." },
];

export default function Connections() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Svc | null>(null);
  const list = useQuery<ConnectedAccount[]>(async () => {
    const { data, error } = await supabase.from("connected_accounts").select("*");
    if (error) throw new Error(error.message);
    return (data ?? []) as ConnectedAccount[];
  }, []);
  const feed = useQuery<AccountAction[]>(async () => ((await supabase.from("account_actions").select("*").order("created_at", { ascending: false }).limit(25)).data ?? []) as AccountAction[], [], 20000);
  useRealtime("account_actions", undefined, () => feed.reload());
  useRealtime("connected_accounts", undefined, () => list.reload());

  useEffect(() => {
    const ok = params.get("connected"), err = params.get("error");
    if (ok) toast("success", `${ok[0].toUpperCase()}${ok.slice(1)} connected. Write actions are OFF until you switch them on.`);
    if (err) toast("error", err);
    if (ok || err) { setParams({}, { replace: true }); list.reload(); }
    // eslint-disable-next-line
  }, []);

  const by = new Map((list.data ?? []).map((c) => [c.service, c]));

  async function connect(s: Svc) {
    setBusy(s);
    try { const r = await api<{ url: string }>("connections", { action: "start", service: s }); window.location.href = r.url; }
    catch (e) { toast("error", e instanceof Error ? e.message : "Could not start the connection."); setBusy(null); }
  }
  async function setWrite(s: Svc, allow: boolean) {
    try { await api("connections", { action: "update", service: s, allowWrite: allow }); toast("success", allow ? "The agent may now propose sends, posts and replies. You still approve each one." : "Write actions are off."); list.reload(); }
    catch (e) { toast("error", e instanceof Error ? e.message : "Could not update."); }
  }
  async function disconnect(s: Svc) {
    try { await api("connections", { action: "disconnect", service: s }); toast("success", "Disconnected. Saved tokens were deleted."); list.reload(); feed.reload(); }
    catch (e) { toast("error", e instanceof Error ? e.message : "Could not disconnect."); }
    setConfirm(null);
  }

  return (
    <>
      <PageHeader title="Connected Accounts" subtitle="Let the agent work inside your Gmail, YouTube and Instagram. You sign in on the provider's own page, so the agent never sees your passwords." />
      <div className="card mb-6 flex gap-3 p-4"><Lock size={18} style={{ color: "var(--accent)" }} className="mt-0.5 shrink-0" />
        <p className="muted text-sm">Reading is automatic. <b>Anything that sends, posts, uploads or replies is only proposed</b>: you see the exact content on the task page and press Approve. Logins are encrypted on the server, every action is logged below, and you can disconnect at any time.</p></div>

      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading ? <SkeletonList rows={3} /> : (
        <div className="grid gap-5 lg:grid-cols-3">
          {SERVICES.map((s) => { const c = by.get(s.id); const Icon = s.icon; return (
            <div key={s.id} className="card flex flex-col p-5">
              <div className="flex items-start justify-between gap-3"><div className="flex items-center gap-3"><div className="flex h-10 w-10 items-center justify-center rounded-xl" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}><Icon size={18} /></div>
                <div><h3 className="font-semibold">{s.name}</h3><p className="muted max-w-[180px] truncate text-xs">{c ? c.account_label : "Not connected"}</p></div></div>
                {c ? <Pill color={c.status === "active" ? "var(--ok)" : "var(--warn)"}>{c.status === "active" ? "Connected" : "Reconnect"}</Pill> : <Pill>Off</Pill>}</div>

              <div className="mt-4 space-y-3 text-sm">
                <div><p className="faint mb-1 text-xs font-medium uppercase tracking-wider">Agent can</p>{s.can.map((x) => <p key={x} className="flex gap-2"><CheckCircle2 size={14} className="mt-1 shrink-0" style={{ color: "var(--ok)" }} />{x}</p>)}</div>
                <div><p className="faint mb-1 text-xs font-medium uppercase tracking-wider">Only after you approve</p>{s.approval.map((x) => <p key={x} className="flex gap-2"><Lock size={14} className="mt-1 shrink-0" style={{ color: "var(--warn)" }} />{x}</p>)}</div>
                <p className="muted text-xs">{s.never}</p>
              </div>

              {c && (
                <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-xl p-3 text-sm" style={{ background: "var(--raised)" }}>
                  <input type="checkbox" className="mt-1" checked={c.allow_write} onChange={(e) => setWrite(s.id, e.target.checked)} />
                  <span>Allow the agent to propose writes<br /><span className="muted text-xs">Off = read-only. Each write still needs your approval.</span></span></label>)}
              {c?.status === "needs_reauth" && <p className="mt-3 flex gap-2 text-xs" style={{ color: "var(--warn)" }}><AlertTriangle size={14} className="shrink-0" />{c.last_error || "Access expired."} Press Reconnect.</p>}
              {c?.token_expires_at && <p className="faint mt-3 text-xs">Login valid until {new Date(c.token_expires_at).toLocaleDateString()} (renewed automatically).</p>}

              <div className="mt-auto flex gap-2 pt-5">
                <button className={`btn ${c?.status === "active" ? "" : "btn-primary"} flex-1`} disabled={busy === s.id} onClick={() => connect(s.id)}>
                  {busy === s.id ? <Loader2 size={15} className="animate-spin" /> : <PlugZap size={15} />}{c ? (c.status === "active" ? "Reconnect" : "Reconnect now") : "Connect"}</button>
                {c && <button className="btn btn-danger btn-icon" aria-label={`Disconnect ${s.name}`} onClick={() => setConfirm(s.id)}><Unplug size={15} /></button>}
              </div>
              {s.note && <p className="faint mt-3 text-xs">{s.note}</p>}
            </div>); })}
        </div>)}

      <h2 className="muted mb-2 mt-10 text-xs font-medium uppercase tracking-wider">Account activity log</h2>
      {(feed.data ?? []).length === 0 ? <div className="card"><EmptyState title="Nothing yet" text="Every read and write the agent does in your accounts is listed here, live." /></div> : (
        <div className="card-flat p-1">{(feed.data ?? []).map((a) => (
          <div key={a.id} className="row-hover flex items-start gap-3 rounded-xl px-3 py-2.5 text-sm">
            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: a.status === "ok" ? "var(--ok)" : a.status === "rejected" ? "var(--warn)" : "var(--err)" }} />
            <div className="min-w-0 flex-1"><p className="break-words">{a.summary ?? a.action}</p><p className="faint text-xs">{a.service} · {a.is_write ? "write" : "read"} · {a.status} · {timeAgo(a.created_at)}</p></div>
            {a.task_id && <a className="muted inline-flex items-center gap-1 text-xs hover:underline" href={`/tasks/${a.task_id}`}>task <ExternalLink size={11} /></a>}</div>))}</div>)}

      <ConfirmDialog open={!!confirm} danger title="Disconnect this account?" confirmLabel="Disconnect" message="Saved tokens are deleted and, for Google, access is revoked. Running tasks that need it will fail." onCancel={() => setConfirm(null)} onConfirm={() => disconnect(confirm!)} />
    </>
  );
}
