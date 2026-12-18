import { useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Loader2, Paperclip, Play, X } from "lucide-react";
import { supabase } from "../lib/supabase";
import { tasksApi } from "../lib/api";
import { useQuery } from "../lib/hooks";
import type { FileRow, ProviderRow, Task } from "../lib/types";
import { findDef, rememberProviders, timeAgo, fmtBytes, providerName } from "../lib/util";
import { Pill, ProgressBar, StatusBadge, useToast } from "./ui";

export const MODES = [
  { id: "auto", label: "Auto", hint: "Agent decides the tools" },
  { id: "research", label: "Research", hint: "Web research + report" },
  { id: "coding", label: "Coding", hint: "Write and test code" },
  { id: "browser", label: "Browser", hint: "Use a real browser" },
  { id: "documents", label: "Documents", hint: "Work with your files" },
  { id: "accounts", label: "My accounts", hint: "Gmail, YouTube, Instagram" },
  { id: "video", label: "Video", hint: "Create a short video" },
];

export function TaskRow({ t }: { t: Task }) {
  return (
    <Link to={`/tasks/${t.id}`} className="row-hover block rounded-xl px-3 py-3 transition-colors">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{t.title}</p>
          <p className="faint mt-0.5 truncate text-xs">{t.mode} · {timeAgo(t.created_at)}{t.provider ? ` · ${providerName(t.provider)}` : ""}</p>
        </div>
        <StatusBadge status={t.status} />
      </div>
      {["planning", "running", "queued"].includes(t.status) && <div className="mt-2.5"><ProgressBar value={t.progress} status={t.status} /></div>}
    </Link>
  );
}

export function useReadyProviders() {
  return useQuery<ProviderRow[]>(async () => {
    const { data, error } = await supabase.from("model_providers").select("*").order("priority");
    if (error) throw new Error(error.message);
    return (data ?? []) as ProviderRow[];
  }, []);
}

export function NewTaskForm({ initial = "", mode: initialMode = "auto", compact, placeholder, onCreated, extraOptions }: {
  initial?: string; mode?: string; compact?: boolean; placeholder?: string; extraOptions?: Record<string, unknown>;
  onCreated?: (t: Task) => void;
}) {
  const toast = useToast();
  const nav = useNavigate();
  const [text, setText] = useState(initial);
  const [mode, setMode] = useState(initialMode);
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [fileIds, setFileIds] = useState<string[]>([]);
  const [showFiles, setShowFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const key = useRef(crypto.randomUUID());
  const providers = useReadyProviders();
  const files = useQuery<FileRow[]>(async () => {
    const { data } = await supabase.from("files").select("*").order("created_at", { ascending: false }).limit(50);
    return (data ?? []) as FileRow[];
  }, []);
  const ready = (providers.data ?? []).filter((p) => p.key_hint && p.enabled);
  rememberProviders(providers.data);
  const models = useMemo(() => findDef(provider)?.models ?? [], [provider, providers.data]);

  async function submit() {
    if (text.trim().length < 5) return toast("error", "Describe the task in a few words (at least 5 characters).");
    setBusy(true);
    try {
      const res = await tasksApi("create", { instruction: text, mode, provider: provider || undefined, model: model || undefined, fileIds, idempotencyKey: key.current, options: extraOptions });
      const task = res.task as Task;
      toast("success", "Task queued. The worker is starting.");
      key.current = crypto.randomUUID();
      setText(""); setFileIds([]);
      onCreated ? onCreated(task) : nav(`/tasks/${task.id}`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Could not create the task.");
    } finally { setBusy(false); }
  }

  return (
    <div>
      <textarea className="textarea" style={{ minHeight: compact ? 90 : 120, fontSize: 15 }} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={placeholder ?? "Describe what you want done. For example: Research the best AI tools for developers and create a PDF report."}
        onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit(); }} maxLength={8000} aria-label="Task instruction" />
      {fileIds.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {fileIds.map((id) => { const f = files.data?.find((x) => x.id === id); return (
            <Pill key={id}><Paperclip size={11} />{f?.name ?? "file"}<button aria-label="Remove file" onClick={() => setFileIds(fileIds.filter((x) => x !== id))}><X size={11} /></button></Pill>); })}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select className="select !w-auto" value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Execution mode" title={MODES.find((m) => m.id === mode)?.hint}>
          {MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
        <select className="select !w-auto" value={provider} onChange={(e) => { setProvider(e.target.value); setModel(""); }} aria-label="Provider">
          <option value="">Auto provider</option>
          {ready.map((p) => <option key={p.provider} value={p.provider}>{providerName(p.provider)}</option>)}
        </select>
        {provider && (
          <>
            <input className="input mono !w-56" list="task-models" value={model} placeholder="Default model (or type any model id)" onChange={(e) => setModel(e.target.value.trim())} aria-label="Model" />
            <datalist id="task-models">{models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</datalist>
          </>
        )}
        <div className="relative">
          <button type="button" className="btn" onClick={() => setShowFiles(!showFiles)}><Paperclip size={15} />Attach</button>
          {showFiles && (
            <div className="card absolute bottom-11 left-0 z-20 max-h-64 w-72 overflow-auto p-1">
              {(files.data ?? []).length === 0 && <p className="muted p-3 text-sm">No files yet. Upload some in File Manager.</p>}
              {(files.data ?? []).map((f) => (
                <label key={f.id} className="row-hover flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm">
                  <input type="checkbox" checked={fileIds.includes(f.id)} onChange={(e) => setFileIds(e.target.checked ? [...fileIds, f.id].slice(0, 10) : fileIds.filter((x) => x !== f.id))} />
                  <span className="truncate">{f.name}</span><span className="faint ml-auto text-xs">{fmtBytes(f.size_bytes)}</span>
                </label>))}
            </div>
          )}
        </div>
        <button className="btn btn-primary ml-auto" onClick={submit} disabled={busy}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}Run task
        </button>
      </div>
      {!providers.loading && ready.length === 0 && (
        <p className="mt-3 text-sm" style={{ color: "var(--warn)" }}>No provider is configured yet. <Link className="underline" to="/providers">Add an API key</Link> first.</p>
      )}
    </div>
  );
}
