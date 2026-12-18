import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle, CalendarClock, Clapperboard, Pause, Pencil, Play, Plus, Rocket, ShieldCheck, Trash2 } from "lucide-react";
import { supabase } from "../lib/supabase";
import { api } from "../lib/api";
import { useAuth, useQuery, useRealtime } from "../lib/hooks";
import type { ConnectedAccount, ProviderRow, Schedule, ScheduleRun } from "../lib/types";
import { PROVIDER_DEFS, providerName, rememberProviders, timeAgo } from "../lib/util";
import { ConfirmDialog, EmptyState, ErrorState, Modal, PageHeader, Pill, SkeletonList, useToast } from "../components/ui";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };
const zones = () => { try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone"); } catch { return ["UTC", "Asia/Kolkata"]; } };
const when = (iso: string | null, tz: string) => (iso ? new Intl.DateTimeFormat([], { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(new Date(iso)) : "—");

interface Form { id?: string; name: string; prompt: string; language: string; seconds: number; time: string; timezone: string; days: number[]; youtube: boolean; youtubePrivacy: string; instagram: boolean; authorize: boolean; provider: string }
const blank = (): Form => ({ name: "", prompt: "", language: "en", seconds: 45, time: "18:00", timezone: localTz(), days: [0, 1, 2, 3, 4, 5, 6], youtube: false, youtubePrivacy: "private", instagram: false, authorize: false, provider: "" });

export default function Schedules() {
  const toast = useToast();
  const nav = useNavigate();
  const { profile, refreshProfile } = useAuth();
  const [edit, setEdit] = useState<Form | null>(null);
  const [del, setDel] = useState<Schedule | null>(null);
  const [publishNow, setPublishNow] = useState<Schedule | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const list = useQuery<Schedule[]>(async () => {
    const { data, error } = await supabase.from("schedules").select("*").order("created_at");
    if (error) throw new Error(error.message);
    return (data ?? []) as Schedule[];
  }, [], 30000);
  const runs = useQuery<ScheduleRun[]>(async () => ((await supabase.from("schedule_runs").select("*").order("created_at", { ascending: false }).limit(60)).data ?? []) as ScheduleRun[], [], 30000);
  const accts = useQuery<ConnectedAccount[]>(async () => ((await supabase.from("connected_accounts").select("*")).data ?? []) as ConnectedAccount[], []);
  const provs = useQuery<ProviderRow[]>(async () => ((await supabase.from("model_providers").select("*")).data ?? []) as ProviderRow[], []);
  useRealtime("schedules", undefined, () => list.reload());
  useRealtime("schedule_runs", undefined, () => runs.reload());

  const paused = !!profile?.settings?.autopilot_paused;
  const tzs = useMemo(zones, []);
  rememberProviders(provs.data);
  const ready = (provs.data ?? []).filter((p) => p.key_hint && p.enabled);
  const acct = (s: string) => (accts.data ?? []).find((a) => a.service === s);
  const canPublish = (s: string) => acct(s)?.status === "active" && acct(s)?.allow_write;

  async function call<T>(key: string, body: Record<string, unknown>, ok?: string): Promise<T | null> {
    setBusy(key);
    try { const r = await api<T>("schedules", body); if (ok) toast("success", ok); list.reload(); runs.reload(); return r; }
    catch (e) { toast("error", e instanceof Error ? e.message : "Something went wrong."); return null; }
    finally { setBusy(null); }
  }
  async function save() {
    const f = edit!;
    const r = await call("save", { action: "save", ...f, provider: f.provider || undefined }, f.id ? "Schedule updated." : "Schedule created. The first run is on its next scheduled time.");
    if (r) setEdit(null);
  }
  const setPause = async (v: boolean) => { await call("pause", { action: "pauseAll", enabled: v }, v ? "All autopilot runs are paused." : "Autopilot resumed."); refreshProfile(); };
  const runNow = async (s: Schedule, publish: boolean) => {
    const r = await call<{ taskId: string }>(`run-${s.id}`, { action: "run", id: s.id, publish });
    setPublishNow(null);
    if (r) nav(`/tasks/${r.taskId}`);
  };

  const publishing = edit && (edit.youtube || edit.instagram);

  return (
    <>
      <PageHeader title="Autopilot" subtitle="Pick a time. The agent makes a new video every day (or on the days you choose) and can upload it, even when you are offline."
        actions={<><button className={`btn ${paused ? "btn-primary" : ""}`} onClick={() => setPause(!paused)}>{paused ? <Play size={15} /> : <Pause size={15} />}{paused ? "Resume all" : "Pause all"}</button>
          <button className="btn btn-primary" onClick={() => setEdit(blank())}><Plus size={15} />New schedule</button></>} />

      {paused && <div className="card mb-5 flex items-center gap-3 p-4" style={{ borderColor: "var(--warn)" }}><Pause size={18} style={{ color: "var(--warn)" }} /><p className="text-sm">Autopilot is paused for your whole account. Nothing runs until you press Resume all.</p></div>}
      <div className="card mb-6 flex gap-3 p-4"><ShieldCheck size={18} style={{ color: "var(--accent)" }} className="mt-0.5 shrink-0" />
        <p className="muted text-sm">Automatic uploads happen only because <b>you switched them on for that schedule</b>. The agent can publish only the video it makes in that run, nothing else. Limits: 3 runs per day per schedule, and a schedule pauses itself after 2 failed runs in a row. Every action appears in the account log.</p></div>

      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading ? <SkeletonList rows={2} /> : (list.data ?? []).length === 0 ? (
        <div className="card"><EmptyState icon={<CalendarClock size={22} />} title="No schedules yet" text="Create one, for example “Daily science fact, 45 seconds, every day at 6:00 PM”." action={<button className="btn btn-primary" onClick={() => setEdit(blank())}><Plus size={15} />New schedule</button>} /></div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">{(list.data ?? []).map((s) => {
          const sr = (runs.data ?? []).filter((r) => r.schedule_id === s.id).slice(0, 5);
          const outs = [s.outputs.youtube?.enabled && `YouTube (${s.outputs.youtube.privacy})`, s.outputs.instagram?.enabled && "Instagram Reel"].filter(Boolean);
          return (
            <div key={s.id} className="card flex flex-col p-5" style={{ opacity: s.enabled ? 1 : 0.75 }}>
              <div className="flex items-start justify-between gap-3"><div className="min-w-0"><h3 className="flex items-center gap-2 font-semibold"><Clapperboard size={16} style={{ color: "var(--accent)" }} />{s.name}</h3>
                <p className="muted mt-0.5 text-sm">{s.time_of_day} · {s.timezone} · {s.days.length === 7 ? "every day" : s.days.map((d) => DAYS[d]).join(", ")}</p></div>
                <Pill color={s.enabled ? "var(--ok)" : "var(--warn)"}>{s.enabled ? "Active" : "Paused"}</Pill></div>
              <p className="muted mono mt-3 line-clamp-2 text-xs">{s.config.prompt}</p>
              <div className="mt-3 flex flex-wrap gap-2"><Pill>{s.config.language === "hi" ? "Hindi" : "English"} · {s.config.seconds}s</Pill>
                <Pill color={outs.length ? "var(--warn)" : "var(--muted)"}>{outs.length ? `Auto-publish: ${outs.join(" + ")}` : "Saves the video only"}</Pill>
                {s.config.provider && <Pill>{providerName(s.config.provider)}</Pill>}</div>
              {s.paused_reason && <p className="mt-3 flex gap-2 text-xs" style={{ color: "var(--warn)" }}><AlertTriangle size={14} className="shrink-0" />{s.paused_reason}</p>}
              <p className="faint mt-3 text-xs">{s.enabled ? `Next run: ${when(s.next_run_at, s.timezone)}` : "Not scheduled"} · Last: {s.last_status ?? "never"}{s.last_run_at ? ` (${timeAgo(s.last_run_at)})` : ""}</p>

              {sr.length > 0 && <div className="mt-3 space-y-1.5" style={{ borderTop: "1px solid var(--line-soft)", paddingTop: 12 }}>{sr.map((r) => (
                <div key={r.id} className="flex items-center gap-2 text-xs"><span className="h-1.5 w-1.5 rounded-full" style={{ background: r.status === "completed" ? "var(--ok)" : r.status === "failed" ? "var(--err)" : r.status === "skipped" ? "var(--warn)" : "var(--accent)" }} />
                  {r.task_id ? <Link className="min-w-0 flex-1 truncate hover:underline" to={`/tasks/${r.task_id}`}>{r.title ?? "Video"}</Link> : <span className="min-w-0 flex-1 truncate muted">{r.error ?? "Skipped"}</span>}
                  <span className="faint shrink-0">{r.status} · {timeAgo(r.created_at)}</span></div>))}</div>}

              <div className="mt-auto flex flex-wrap gap-2 pt-4">
                <button className="btn btn-sm" disabled={busy === `run-${s.id}`} onClick={() => runNow(s, false)} title="Makes the video only; nothing is uploaded"><Play size={13} />Test run</button>
                {outs.length > 0 && <button className="btn btn-sm" onClick={() => setPublishNow(s)}><Rocket size={13} />Run &amp; publish now</button>}
                <button className="btn btn-sm" onClick={() => call("t", { action: "toggle", id: s.id, enabled: !s.enabled })}>{s.enabled ? "Pause" : "Resume"}</button>
                <button className="btn btn-sm btn-icon ml-auto" aria-label="Edit" onClick={() => setEdit({ id: s.id, name: s.name, prompt: s.config.prompt ?? "", language: s.config.language ?? "en", seconds: s.config.seconds ?? 45, time: s.time_of_day, timezone: s.timezone, days: s.days,
                  youtube: !!s.outputs.youtube?.enabled, youtubePrivacy: s.outputs.youtube?.privacy ?? "private", instagram: !!s.outputs.instagram?.enabled, authorize: false, provider: s.config.provider ?? "" })}><Pencil size={14} /></button>
                <button className="btn btn-sm btn-icon btn-danger" aria-label="Delete" onClick={() => setDel(s)}><Trash2 size={14} /></button></div>
            </div>); })}</div>)}

      <Modal wide open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? "Edit schedule" : "New schedule"}>
        {edit && <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2"><div><label className="lbl">Name</label><input className="input" maxLength={60} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Daily science fact" /></div>
            <div><label className="lbl">Who writes it (brain)</label><select className="select" value={edit.provider} onChange={(e) => setEdit({ ...edit, provider: e.target.value })}><option value="">Auto (best available)</option>{ready.map((p) => <option key={p.provider} value={p.provider}>{providerName(p.provider)}{p.provider === "anthropic" ? " (Claude)" : ""}</option>)}</select>
              {!ready.some((p) => p.provider === "anthropic") && <p className="faint mt-1 text-xs">Want Claude? Add an Anthropic API key in Models &amp; Providers ({PROVIDER_DEFS.find((p) => p.id === "anthropic")?.name}).</p>}</div></div>
          <div><label className="lbl">What kind of video? (style and topics)</label><textarea className="textarea" maxLength={1500} value={edit.prompt} onChange={(e) => setEdit({ ...edit, prompt: e.target.value })} placeholder="A different surprising science fact each day. Friendly tone, simple words, strong hook in the first sentence." /></div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div><label className="lbl">Language</label><select className="select" value={edit.language} onChange={(e) => setEdit({ ...edit, language: e.target.value })}><option value="en">English</option><option value="hi">Hindi</option></select></div>
            <div><label className="lbl">Length</label><select className="select" value={edit.seconds} onChange={(e) => setEdit({ ...edit, seconds: Number(e.target.value) })}>{[30, 45, 60].map((n) => <option key={n} value={n}>{n} seconds</option>)}</select></div>
            <div><label className="lbl">Time</label><input className="input" type="time" value={edit.time} onChange={(e) => setEdit({ ...edit, time: e.target.value })} /></div></div>
          <div className="grid gap-4 sm:grid-cols-2"><div><label className="lbl">Time zone</label><input className="input" list="tzlist" value={edit.timezone} onChange={(e) => setEdit({ ...edit, timezone: e.target.value })} /><datalist id="tzlist">{tzs.map((z) => <option key={z} value={z} />)}</datalist></div>
            <div><label className="lbl">Days</label><div className="flex flex-wrap gap-1.5">{DAYS.map((d, i) => <button type="button" key={d} className={`btn btn-sm ${edit.days.includes(i) ? "btn-primary" : ""}`} onClick={() => setEdit({ ...edit, days: edit.days.includes(i) ? edit.days.filter((x) => x !== i) : [...edit.days, i].sort() })}>{d}</button>)}</div></div></div>

          <div className="rounded-xl p-4" style={{ background: "var(--raised)" }}>
            <p className="mb-2 text-sm font-medium">After the video is made</p>
            <p className="muted mb-3 text-xs">By default the video is only saved in File Manager. You can also let the agent upload it by itself.</p>
            <label className={`flex items-start gap-3 text-sm ${canPublish("youtube") ? "" : "opacity-60"}`}><input className="mt-1" type="checkbox" disabled={!canPublish("youtube")} checked={edit.youtube} onChange={(e) => setEdit({ ...edit, youtube: e.target.checked })} />
              <span>Upload to YouTube {edit.youtube && <select className="select !ml-2 !inline-block !h-7 !w-auto !py-0 text-xs" value={edit.youtubePrivacy} onChange={(e) => setEdit({ ...edit, youtubePrivacy: e.target.value })}><option value="private">as private (safest)</option><option value="unlisted">as unlisted</option><option value="public">as public</option></select>}
                {!canPublish("youtube") && <span className="muted block text-xs">Connect YouTube and allow writes in <Link to="/connections" className="underline">Connected Accounts</Link> first.</span>}</span></label>
            <label className={`mt-3 flex items-start gap-3 text-sm ${canPublish("instagram") ? "" : "opacity-60"}`}><input className="mt-1" type="checkbox" disabled={!canPublish("instagram")} checked={edit.instagram} onChange={(e) => setEdit({ ...edit, instagram: e.target.checked })} />
              <span>Post as an Instagram Reel{!canPublish("instagram") && <span className="muted block text-xs">Connect Instagram and allow writes in <Link to="/connections" className="underline">Connected Accounts</Link> first.</span>}</span></label>
            {publishing && <label className="mt-4 flex items-start gap-3 rounded-lg p-3 text-sm" style={{ border: "1px solid var(--warn)" }}><input className="mt-1" type="checkbox" checked={edit.authorize} onChange={(e) => setEdit({ ...edit, authorize: e.target.checked })} />
              <span>I allow this schedule to publish automatically, without asking me each time, only the video it creates, using the settings above. I can pause or delete it any time.<span className="muted mt-1 block text-xs">Videos are written by AI and nobody reviews them before they go out. Check YouTube's and Instagram's rules on AI-generated and repetitive content, and add disclosures where they require them. The description says “AI-assisted video.”</span></span></label>}
          </div>
          <div className="flex justify-end gap-2"><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn btn-primary" disabled={busy === "save"} onClick={save}>Save schedule</button></div>
        </div>}
      </Modal>
      <ConfirmDialog open={!!del} danger title="Delete this schedule?" confirmLabel="Delete" message="It stops running. Videos it already made stay in File Manager until the 14-video limit removes the oldest." onCancel={() => setDel(null)}
        onConfirm={async () => { await call("d", { action: "delete", id: del!.id }, "Schedule deleted."); setDel(null); }} />
      <ConfirmDialog open={!!publishNow} title="Make and publish now?" confirmLabel="Run & publish" danger message="This makes a new video and uploads it right away using this schedule's publishing settings." onCancel={() => setPublishNow(null)} onConfirm={() => runNow(publishNow!, true)} />
    </>
  );
}
