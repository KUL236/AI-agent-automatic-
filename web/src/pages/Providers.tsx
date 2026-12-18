import { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { ArrowDown, ArrowRight, ArrowUp, CheckCircle2, ChevronDown, ExternalLink, KeyRound, Loader2, Pencil, Plus, Power, ShieldAlert, Sparkles, Trash2, X, Zap } from "lucide-react";
import { supabase } from "../lib/supabase";
import { providersApi } from "../lib/api";
import FreeModels from "../components/FreeModels";
import { useQuery } from "../lib/hooks";
import type { ProviderRow, Usage } from "../lib/types";
import { PROVIDER_DEFS, TASK_TYPES, defFromRow, rememberProviders, timeAgo, type ProviderDef } from "../lib/util";
import { ConfirmDialog, ErrorState, PageHeader, Pill, SkeletonList, useToast } from "../components/ui";

const STATUS_COLOR = { connected: "var(--ok)", untested: "var(--muted)", failed: "var(--err)", rate_limited: "var(--warn)" } as const;
const STATUS_LABEL = { connected: "Connected", untested: "Not tested", failed: "Failed", rate_limited: "Rate limited" } as const;
const Meter = ({ n }: { n: number }) => <span className="inline-flex gap-0.5" aria-label={`${n} of 5`}>{[1, 2, 3, 4, 5].map((i) => <span key={i} className="h-1.5 w-3 rounded-full" style={{ background: i <= n ? "var(--accent)" : "var(--raised)" }} />)}</span>;

function ProviderCard({ def, row, usage, rank, canUp, canDown, onMove, onChange }: {
  def: ProviderDef; row?: ProviderRow; usage: Usage[]; rank: number; canUp: boolean; canDown: boolean; onMove: (d: -1 | 1) => void; onChange: () => void;
}) {
  const toast = useToast();
  const [key, setKey] = useState("");
  const [account, setAccount] = useState(row?.settings?.accountId ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<string[]>(def.models.map((m) => m.id));
  const [picked, setPicked] = useState<Record<string, string>>(row?.settings?.models ?? {});
  const [confirm, setConfirm] = useState(false);
  const [testNote, setTestNote] = useState<string | null>(null);
  const hasKey = !!row?.key_hint;
  const status = row?.status ?? "untested";
  const needsAccount = !!def.extraFields?.length;
  const custom = row?.settings?.custom;
  const [editing, setEditing] = useState(false);

  const calls = usage.length;
  const tokens = usage.reduce((n, u) => n + (u.tokens_in ?? 0) + (u.tokens_out ?? 0), 0);
  const okCalls = usage.filter((u) => u.success);
  const avgLat = okCalls.filter((u) => u.latency_ms).length ? Math.round(okCalls.reduce((n, u) => n + (u.latency_ms ?? 0), 0) / okCalls.filter((u) => u.latency_ms).length) : null;

  async function run<T>(name: string, fn: () => Promise<T>) { setBusy(name); try { return await fn(); } catch (e) { toast("error", e instanceof Error ? e.message : "Something went wrong."); } finally { setBusy(null); } }
  const settings = () => ({ ...(needsAccount ? { accountId: account.trim() } : {}), models: picked });

  const saveKey = () => run("save", async () => {
    await providersApi("save", def.id, { apiKey: key, settings: settings() });
    setKey(""); toast("success", `${def.name} key saved securely. Now run Test Connection.`); onChange();
  });
  const test = () => run("test", async () => {
    setTestNote(null);
    const r = await providersApi("test", def.id, { model: picked.general || undefined });
    if (r.ok) { toast("success", `${def.name} works (${r.latencyMs} ms, ${r.model}).`); setTestNote(`OK · ${r.latencyMs} ms · ${r.model}`); }
    else { toast("error", `${def.name}: ${r.error}`); setTestNote(`Failed (${r.status || "network"}): ${r.error}`); }
    onChange();
  });
  const fetchModels = () => run("models", async () => {
    const r = await providersApi("models", def.id);
    setModels(Array.from(new Set([...(r.models as string[]), ...def.models.map((m) => m.id)])));
    toast(r.ok ? "success" : "info", r.ok ? `Loaded ${(r.models as string[]).length} models.` : `Could not load the live list (${r.error}). Showing built-in suggestions.`);
  });
  const saveSettings = () => run("settings", async () => { await providersApi("update", def.id, { settings: settings() }); toast("success", "Model choices saved."); onChange(); });
  const toggle = () => run("toggle", async () => { await providersApi("update", def.id, { enabled: !(row?.enabled ?? true) }); onChange(); });
  const remove = () => run("remove", async () => {
    if (custom) await providersApi("delete_custom", def.id); else await providersApi("remove", def.id);
    toast("success", custom ? `${def.name} deleted.` : `${def.name} key removed.`); setConfirm(false); onChange();
  });

  return (
    <motion.div layout className="card flex flex-col p-5" style={{ opacity: hasKey && row?.enabled === false ? 0.65 : 1 }}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0"><div className="flex items-center gap-2"><h3 className="font-semibold">{def.name}</h3>{hasKey && <span className="faint text-xs">#{rank}</span>}</div>
          {custom ? <p className="faint max-w-[230px] truncate text-xs" title={custom.baseUrl}>Custom · {custom.baseUrl}</p>
            : <a href={def.keyUrl} target="_blank" rel="noopener noreferrer" className="muted inline-flex items-center gap-1 text-xs hover:underline">Get an API key <ExternalLink size={11} /></a>}</div>
        <Pill color={STATUS_COLOR[status]}><span className={`dot ${status === "connected" ? "" : ""}`} />{STATUS_LABEL[status]}</Pill>
      </div>

      <div className="muted mt-3 flex gap-5 text-xs"><span className="flex items-center gap-2">Speed <Meter n={def.speed} /></span><span className="flex items-center gap-2">Quality <Meter n={def.quality} /></span></div>
      {def.note && <p className="muted mt-3 text-xs">{def.note}</p>}
      {def.privacy && <p className="mt-2 flex gap-1.5 text-xs" style={{ color: "var(--warn)" }}><ShieldAlert size={13} className="mt-0.5 shrink-0" />{def.privacy}</p>}

      {needsAccount && (
        <div className="mt-4"><label className="lbl">{def.extraFields![0].label}</label>
          <input className="input mono" value={account} placeholder={def.extraFields![0].placeholder} onChange={(e) => setAccount(e.target.value)} onBlur={() => hasKey && saveSettings()} /></div>)}

      <div className="mt-4">
        <label className="lbl" htmlFor={`k-${def.id}`}>{hasKey ? `API key (saved ${row!.key_hint})` : "API key"}</label>
        <div className="flex gap-2"><input id={`k-${def.id}`} className="input mono" type="password" autoComplete="off" spellCheck={false} placeholder={hasKey ? "Paste a new key to replace" : "Paste your key"} value={key} onChange={(e) => setKey(e.target.value)} />
          <button className="btn btn-primary" disabled={!key.trim() || busy === "save"} onClick={saveKey}>{busy === "save" ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}Save</button></div>
        <p className="faint mt-1.5 text-xs">Encrypted on the server. It is never shown again or kept in your browser.</p>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button className="btn" disabled={!hasKey || busy === "test"} onClick={test}>{busy === "test" ? <Loader2 size={14} className="animate-spin" /> : <Zap size={14} />}Test Connection</button>
        <button className="btn btn-icon" aria-label={row?.enabled === false ? "Enable" : "Disable"} title={row?.enabled === false ? "Enable" : "Disable"} disabled={!hasKey} onClick={toggle}><Power size={14} style={{ color: row?.enabled === false ? "var(--faint)" : "var(--ok)" }} /></button>
        <button className="btn btn-icon" aria-label="Higher priority" disabled={!hasKey || !canUp} onClick={() => onMove(-1)}><ArrowUp size={14} /></button>
        <button className="btn btn-icon" aria-label="Lower priority" disabled={!hasKey || !canDown} onClick={() => onMove(1)}><ArrowDown size={14} /></button>
        <button className="btn btn-icon btn-danger ml-auto" aria-label="Remove key" disabled={!hasKey} onClick={() => setConfirm(true)}><Trash2 size={14} /></button>
      </div>
      {(testNote || row?.last_error) && <p className="mt-3 text-xs" style={{ color: testNote?.startsWith("OK") ? "var(--ok)" : "var(--err)" }}>{testNote ?? `Last error: ${row?.last_error}`}</p>}
      {hasKey && <p className="faint mt-1 text-xs">Last tested {timeAgo(row?.last_tested_at)}</p>}

      <div className="mt-4 grid grid-cols-3 gap-2 text-center" style={{ borderTop: "1px solid var(--line-soft)", paddingTop: 14 }}>
        <div><p className="text-base font-semibold">{calls}</p><p className="faint text-[11px]">calls · 7d</p></div>
        <div><p className="text-base font-semibold">{tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : tokens}</p><p className="faint text-[11px]">tokens</p></div>
        <div><p className="text-base font-semibold">{avgLat ? `${avgLat}ms` : "—"}</p><p className="faint text-[11px]">avg latency</p></div>
      </div>
      {calls > 0 && <p className="faint mt-2 text-[11px]">{Math.round((okCalls.length / calls) * 100)}% success. Cost is not reported by these providers, so it is not estimated.</p>}

      <button className="muted mt-4 flex items-center gap-1 text-sm" onClick={() => setOpen(!open)} aria-expanded={open}><ChevronDown size={14} style={{ transform: open ? "rotate(180deg)" : undefined, transition: "transform .2s" }} />Model selection</button>
      {open && (
        <div className="mt-3 space-y-3">
          <datalist id={`models-${def.id}`}>{models.map((m) => <option key={m} value={m} />)}</datalist>
          {TASK_TYPES.map((t) => (
            <div key={t} className="grid grid-cols-[96px_1fr] items-center gap-2"><span className="muted text-xs capitalize">{t}</span>
              <input className="input mono !h-8 text-xs" list={`models-${def.id}`} value={picked[t] ?? ""} placeholder={def.models.find((m) => m.strengths.includes(t))?.id ?? def.models[0].id}
                onChange={(e) => setPicked({ ...picked, [t]: e.target.value.trim() })} /></div>))}
          <div className="flex gap-2"><button className="btn btn-sm" disabled={!hasKey || busy === "models" || !def.supportsModelList} onClick={fetchModels} title={def.supportsModelList ? "" : "This provider has no model list endpoint"}>{busy === "models" && <Loader2 size={12} className="animate-spin" />}Load models</button>
            <button className="btn btn-sm btn-primary" disabled={busy === "settings"} onClick={saveSettings}>Save choices</button></div>
          <p className="faint text-xs">Leave a field empty to let the router pick a suitable model. You can type <b>any</b> model id your key can use, even one that is not in the list. Model names change often, so use Load models.</p>
        </div>)}
      {custom && <button className="muted mt-3 inline-flex items-center gap-1 text-xs hover:underline" onClick={() => setEditing(true)}><Pencil size={12} />Edit name, address or models</button>}
      {editing && custom && <CustomForm initial={{ id: def.id, ...custom }} onClose={() => setEditing(false)} onDone={() => { setEditing(false); onChange(); }} />}
      <ConfirmDialog open={confirm} danger title={custom ? `Delete ${def.name}?` : `Remove ${def.name} key?`} confirmLabel={custom ? "Delete provider" : "Remove key"} message={custom ? "The provider and its encrypted key are deleted." : "The encrypted key is deleted. Tasks will use other providers."} onCancel={() => setConfirm(false)} onConfirm={remove} />
    </motion.div>
  );
}

/** Add (or edit) any OpenAI-compatible provider: OpenAI, DeepSeek, Together, Fireworks, xAI, NVIDIA, a self-hosted public server... */
/** Platforms that give a free API tier. The address is right; model names change often, so check the platform's model list and edit the field if needed. */
const FREE_PLATFORMS = [
  { name: "Cerebras", url: "https://api.cerebras.ai/v1", model: "llama-3.3-70b", site: "https://cloud.cerebras.ai", note: "Free tier, very fast." },
  { name: "NVIDIA NIM", url: "https://integrate.api.nvidia.com/v1", model: "meta/llama-3.3-70b-instruct", site: "https://build.nvidia.com", note: "Free credits for developers." },
  { name: "GitHub Models", url: "https://models.github.ai/inference", model: "openai/gpt-4.1-mini", site: "https://github.com/marketplace/models", note: "Free with a GitHub token (rate limited)." },
  { name: "SambaNova", url: "https://api.sambanova.ai/v1", model: "Meta-Llama-3.3-70B-Instruct", site: "https://cloud.sambanova.ai", note: "Free tier." },
  { name: "Together AI", url: "https://api.together.xyz/v1", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo-Free", site: "https://api.together.ai", note: "Has free models." },
];

function CustomForm({ initial, onClose, onDone }: { initial?: { id: string; name: string; baseUrl: string; models: string[] }; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(initial?.name ?? "");
  const [url, setUrl] = useState(initial?.baseUrl ?? "");
  const [models, setModels] = useState(initial?.models.join(", ") ?? "");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<string[]>([]);
  const editing = !!initial;
  const list = () => models.split(/[\n,]+/).map((m) => m.trim()).filter(Boolean);

  async function save() {
    setBusy(true);
    try {
      if (editing) await providersApi("edit_custom", initial!.id, { name, baseUrl: url, models: list(), ...(key.trim() ? { apiKey: key } : {}) });
      else await providersApi("create_custom", "", { name, baseUrl: url, models: list(), apiKey: key });
      toast("success", editing ? "Saved. Run Test Connection." : "Provider added. Now press Test Connection on its card.");
      onDone();
    } catch (e) { toast("error", e instanceof Error ? e.message : "Could not save."); } finally { setBusy(false); }
  }
  async function discover() {
    if (!editing) return toast("info", "Save the provider first, then use Load models on its card.");
    setBusy(true);
    try { const r = await providersApi("models", initial!.id); setFound((r.models as string[]) ?? []); toast(r.ok ? "success" : "info", r.ok ? `Found ${(r.models as string[]).length} models.` : `Could not load the list: ${r.error}`); }
    catch (e) { toast("error", e instanceof Error ? e.message : "Could not load models."); } finally { setBusy(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label={editing ? "Edit custom provider" : "Add custom provider"}>
      <div className="card max-h-[90vh] w-full max-w-lg overflow-y-auto p-5">
        <div className="flex items-start justify-between gap-3"><div><h3 className="text-lg font-semibold">{editing ? "Edit custom provider" : "Add any AI model"}</h3>
          <p className="muted mt-1 text-sm">Works with every service that offers an OpenAI-compatible API (OpenAI, DeepSeek, Together, Fireworks, xAI, NVIDIA, Perplexity, your own public server...).</p></div>
          <button className="btn btn-icon" aria-label="Close" onClick={onClose}><X size={16} /></button></div>
        <div className="mt-4 space-y-3">
          {!editing && <div><p className="lbl">Free API platforms (tap to fill)</p>
            <div className="flex flex-wrap gap-1.5">{FREE_PLATFORMS.map((f) => <button key={f.name} type="button" className="btn btn-sm" onClick={() => { setName(f.name); setUrl(f.url); setModels(f.model); }}>{f.name}</button>)}</div>
            {FREE_PLATFORMS.find((f) => f.url === url) && (() => { const f = FREE_PLATFORMS.find((x) => x.url === url)!; return <p className="faint mt-1 text-xs">{f.note} Get a free key at <a className="underline" href={f.site} target="_blank" rel="noopener noreferrer">{f.site.replace("https://", "")}</a>. Model names change: after saving use "Load the provider's model list" and pick a current one.</p>; })()}</div>}
          <div><label className="lbl">Name</label><input className="input" value={name} maxLength={40} placeholder="e.g. DeepSeek" onChange={(e) => setName(e.target.value)} /></div>
          <div><label className="lbl">API address (base URL)</label><input className="input mono" value={url} placeholder="https://api.deepseek.com/v1" onChange={(e) => setUrl(e.target.value)} />
            <p className="faint mt-1 text-xs">Must start with https:// and be public. Enter the part before <span className="mono">/chat/completions</span>. Local addresses (localhost, 192.168...) cannot work because the agent runs in the cloud.</p></div>
          <div><label className="lbl">Model name(s)</label><textarea className="input mono min-h-[64px]" value={models} placeholder="deepseek-chat, deepseek-reasoner" onChange={(e) => setModels(e.target.value)} />
            <p className="faint mt-1 text-xs">Exact model ids from the provider's docs, separated by commas. The first one is used by default.</p>
            {editing && <button className="btn btn-sm mt-2" disabled={busy} onClick={discover}>Load the provider's model list</button>}
            {found.length > 0 && <div className="mt-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">{found.slice(0, 60).map((m) => <button key={m} className="btn btn-sm mono !h-7 text-xs" onClick={() => !list().includes(m) && setModels([...list(), m].join(", "))}>+ {m}</button>)}</div>}</div>
          <div><label className="lbl">API key {editing && <span className="faint">(leave empty to keep the saved one)</span>}</label>
            <input className="input mono" type="password" autoComplete="off" spellCheck={false} value={key} placeholder={editing ? "Paste a new key to replace" : "Paste your key"} onChange={(e) => setKey(e.target.value)} />
            <p className="faint mt-1 text-xs">Encrypted on the server. Never shown again.</p></div>
        </div>
        <div className="mt-5 flex justify-end gap-2"><button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || name.trim().length < 2 || !url.trim() || list().length === 0 || (!editing && key.trim().length < 3)} onClick={save}>
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}{editing ? "Save changes" : "Add provider"}</button></div>
      </div>
    </div>
  );
}

export default function Providers() {
  const toast = useToast();
  const rows = useQuery<ProviderRow[]>(async () => {
    const { data, error } = await supabase.from("model_providers").select("*");
    if (error) throw new Error(error.message);
    return (data ?? []) as ProviderRow[];
  }, []);
  const usage = useQuery<Usage[]>(async () => {
    const since = new Date(Date.now() - 7 * 864e5).toISOString();
    return ((await supabase.from("usage_records").select("provider,model,tokens_in,tokens_out,latency_ms,success,created_at").gte("created_at", since).limit(3000)).data ?? []) as Usage[];
  }, []);

  const [adding, setAdding] = useState(false);
  rememberProviders(rows.data);
  const map = useMemo(() => new Map((rows.data ?? []).map((r) => [r.provider, r])), [rows.data]);
  const order = useMemo(() => {
    const defs: ProviderDef[] = [...PROVIDER_DEFS, ...(rows.data ?? []).map(defFromRow).filter((d): d is ProviderDef => !!d)];
    const configured = defs.filter((d) => map.get(d.id)?.key_hint).sort((a, b) => (map.get(a.id)!.priority) - (map.get(b.id)!.priority));
    return { configured, rest: defs.filter((d) => !map.get(d.id)?.key_hint), total: defs.length };
  }, [map, rows.data]);
  const connected = order.configured.filter((d) => map.get(d.id)?.status === "connected").length;

  async function move(id: string, dir: -1 | 1) {
    const ids = order.configured.map((d) => d.id);
    const i = ids.indexOf(id); const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    try { await Promise.all(ids.map((pid, n) => providersApi("update", pid, { priority: (n + 1) * 10 }))); rows.reload(); }
    catch (e) { toast("error", e instanceof Error ? e.message : "Could not reorder."); }
  }
  const reload = () => { rows.reload(); usage.reload(); };

  return (
    <>
      <PageHeader title="Models & Providers" subtitle="Connect the models you use. If a provider fails, requests automatically move through your other enabled providers." />
      <div className="card mb-6 overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-6 p-5 md:p-6" style={{ background: "linear-gradient(110deg, var(--accent-soft), transparent 70%)" }}>
          <div className="flex min-w-0 items-start gap-4">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}><Sparkles size={20} /></div>
            <div><p className="text-xs font-semibold uppercase tracking-[.14em]" style={{ color: "var(--accent)" }}>Automatic failover</p>
              <h2 className="mt-1 text-lg font-semibold">One request. Every available provider.</h2>
              <p className="muted mt-1 max-w-2xl text-sm">Routing weighs your priority, provider health, task fit and recent speed. If a model is unavailable or rate-limited, the next enabled provider gets a chance.</p>
            </div>
          </div>
          <div className="flex gap-3">
            <div className="card-flat min-w-24 px-4 py-2 text-center"><p className="text-lg font-semibold">{connected}</p><p className="faint text-[11px]">connected</p></div>
            <div className="card-flat min-w-24 px-4 py-2 text-center"><p className="text-lg font-semibold">{order.configured.filter((d) => map.get(d.id)?.enabled !== false).length}</p><p className="faint text-[11px]">enabled</p></div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 px-5 pb-5 md:px-6">
          <span className="muted mr-1 text-xs">Available routes</span>
          {order.configured.filter((d) => map.get(d.id)?.enabled !== false).map((d, i, enabled) => (
            <span key={d.id} className="inline-flex items-center gap-2">
              <Pill color="var(--text)">{d.name}</Pill>
              {i < enabled.length - 1 && <ArrowRight size={13} className="faint" />}
            </span>
          ))}
          {!order.configured.some((d) => map.get(d.id)?.enabled !== false) && <span className="faint text-xs">Save and enable a provider to get started.</span>}
        </div>
      </div>
      <div className="card mb-6 flex flex-wrap items-center gap-x-8 gap-y-3 p-4">
        <div className="flex items-center gap-3"><CheckCircle2 size={20} style={{ color: connected ? "var(--ok)" : "var(--faint)" }} /><div><p className="font-semibold">{order.configured.length} API keys saved</p><p className="muted text-xs">of {order.total} providers</p></div></div>
        <p className="muted max-w-xl text-sm">Use Load models to check a provider's live catalog, then Test Connection to verify your selected model. Catalogs and free-tier terms change often.</p>
        <button className="btn btn-primary ml-auto" onClick={() => setAdding(true)}><Plus size={15} />Add custom provider / any model</button>
      </div>
      <FreeModels openrouter={map.get("openrouter")} onChange={reload} />
      {adding && <CustomForm onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} />}
      {rows.error && <ErrorState message={rows.error} onRetry={rows.reload} />}
      {rows.loading ? <SkeletonList rows={3} /> : (
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
          {[...order.configured, ...order.rest].map((d) => {
            const idx = order.configured.indexOf(d);
            return <ProviderCard key={d.id} def={d} row={map.get(d.id)} usage={(usage.data ?? []).filter((u) => u.provider === d.id)} rank={idx + 1}
              canUp={idx > 0} canDown={idx >= 0 && idx < order.configured.length - 1} onMove={(dir) => move(d.id, dir)} onChange={reload} />;
          })}
        </div>)}
    </>
  );
}
