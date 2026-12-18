import { useCallback, useEffect, useRef, useState } from "react";
import { Bot, Check, ListChecks, MessageSquarePlus, Paperclip, Pencil, RefreshCw, Send, Square, Trash2, User, X, Menu } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { streamChat, tasksApi } from "../lib/api";
import { useQuery } from "../lib/hooks";
import type { ChatMessage, Conversation, ProviderRow } from "../lib/types";
import { TEXT_EXT, extOf, findDef, providerName, rememberProviders, timeAgo } from "../lib/util";
import { ConfirmDialog, EmptyState, Modal, Pill, Skeleton, Spinner, useToast } from "../components/ui";
import { CopyButton, Markdown } from "../components/Markdown";

const TYPES = [{ id: "general", label: "General" }, { id: "planning", label: "Planning" }, { id: "coding", label: "Coding" }, { id: "research", label: "Research" }, { id: "summarization", label: "Summarize" }];

export default function Chat() {
  const toast = useToast();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const [taskId, setTaskId] = useState<string | null>(null);
  const [taskTitle, setTaskTitle] = useState("");
  const [convId, setConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [input, setInput] = useState("");
  const [attach, setAttach] = useState<{ name: string; text: string }[]>([]);
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [taskType, setTaskType] = useState("general");
  const [streaming, setStreaming] = useState<{ text: string; provider?: string; model?: string } | null>(null);
  const [sidebar, setSidebar] = useState(false);
  const [rename, setRename] = useState<Conversation | null>(null);
  const [del, setDel] = useState<Conversation | null>(null);
  const abort = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const convs = useQuery<Conversation[]>(async () => ((await supabase.from("conversations").select("*").order("updated_at", { ascending: false }).limit(100)).data ?? []) as Conversation[], []);
  const providers = useQuery<ProviderRow[]>(async () => ((await supabase.from("model_providers").select("*")).data ?? []) as ProviderRow[], []);
  const ready = (providers.data ?? []).filter((p) => p.key_hint && p.enabled);
  rememberProviders(providers.data);
  const models = findDef(provider)?.models ?? [];

  const loadMessages = useCallback(async (id: string) => {
    setLoadingMsgs(true);
    const { data } = await supabase.from("messages").select("id,role,content,provider,model").eq("conversation_id", id).order("created_at");
    setMessages((data ?? []) as ChatMessage[]); setLoadingMsgs(false);
  }, []);
  // Opened from a task ("Chat about this task"): continue its latest conversation or start a new one tied to it.
  const taskParam = sp.get("task");
  useEffect(() => {
    if (!taskParam || !/^[0-9a-f-]{36}$/i.test(taskParam)) return;
    let live = true;
    (async () => {
      const { data: t } = await supabase.from("tasks").select("id,title").eq("id", taskParam).maybeSingle();
      if (!live || !t) return;
      setTaskId(t.id as string); setTaskTitle(t.title as string);
      const { data: c } = await supabase.from("conversations").select("id").eq("task_id", taskParam).order("updated_at", { ascending: false }).limit(1);
      if (!live) return;
      setConvId(c?.[0]?.id ?? null);
      const q = sp.get("q"); if (q && !c?.[0]) setInput(q);
      setSp({}, { replace: true });
    })();
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskParam]);
  useEffect(() => { if (convId) loadMessages(convId); else setMessages([]); }, [convId, loadMessages]);
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); }, [messages, streaming?.text]);

  async function send(history: ChatMessage[], regenerate = false) {
    const ctrl = new AbortController(); abort.current = ctrl;
    setStreaming({ text: "" });
    let id = convId; let got = "";
    try {
      await streamChat({ conversationId: convId, messages: history.map((m) => ({ role: m.role, content: m.content })), provider: provider || undefined, model: model || undefined, taskType, regenerate, taskId }, (e) => {
        if (e.type === "meta") { id = e.conversationId; setStreaming((s) => ({ text: s?.text ?? "", provider: e.provider, model: e.model })); }
        else if (e.type === "delta") { got += e.text; setStreaming((s) => ({ ...(s ?? { text: "" }), text: (s?.text ?? "") + e.text })); }
        else if (e.type === "fallback") toast("info", `${e.from} failed (${e.reason}). Trying another provider…`);
        else if (e.type === "error") toast("error", e.message);
      }, ctrl.signal);
    } catch (e) { if (!ctrl.signal.aborted) toast("error", e instanceof Error ? e.message : "Chat failed."); }
    finally {
      setStreaming(null); abort.current = null;
      if (id) { if (!convId) setConvId(id); await loadMessages(id); convs.reload(); }
      else if (!got) setMessages(history.slice(0, -1));
    }
  }

  async function submit() {
    const text = input.trim();
    if ((!text && !attach.length) || streaming) return;
    const body = attach.map((a) => `\n\n--- Attached file: ${a.name} ---\n${a.text}`).join("") ;
    const msg: ChatMessage = { id: crypto.randomUUID(), role: "user", content: (text + body).trim() };
    setInput(""); setAttach([]);
    const history = [...messages, msg];
    setMessages(history);
    await send(history);
  }
  async function regenerate() {
    if (streaming) return;
    const last = messages[messages.length - 1];
    let history = messages;
    if (last?.role === "assistant") { await supabase.from("messages").delete().eq("id", last.id); history = messages.slice(0, -1); setMessages(history); }
    if (history[history.length - 1]?.role === "user") await send(history, true);
  }
  async function addFiles(list: FileList | null) {
    for (const f of Array.from(list ?? []).slice(0, 3)) {
      if (!TEXT_EXT.includes(extOf(f.name))) { toast("error", `${f.name}: chat accepts text and code files. For PDF/DOCX/XLSX use Agent Tasks.`); continue; }
      if (f.size > 200_000) { toast("error", `${f.name}: over 200 KB. Use Agent Tasks for larger files.`); continue; }
      setAttach((a) => [...a, { name: f.name, text: "" }]);
      const text = await f.text();
      setAttach((a) => a.map((x) => (x.name === f.name && !x.text ? { ...x, text } : x)));
    }
  }
  async function asTask() {
    const text = (input.trim() || [...messages].reverse().find((m) => m.role === "user")?.content) ?? "";
    if (text.length < 5) return toast("error", "Type the task first.");
    try { const r = await tasksApi("create", { instruction: text.slice(0, 8000), mode: "auto", idempotencyKey: crypto.randomUUID() }); nav(`/tasks/${r.task.id}`); }
    catch (e) { toast("error", e instanceof Error ? e.message : "Could not create the task."); }
  }
  const newChat = () => { abort.current?.abort(); setTaskId(null); setTaskTitle(""); setConvId(null); setMessages([]); setSidebar(false); };

  return (
    <div className="relative flex h-full">
      {sidebar && <div className="absolute inset-0 z-20 bg-black/55 lg:hidden" onClick={() => setSidebar(false)} aria-hidden />}
      <aside className={`${sidebar ? "absolute inset-y-0 left-0 z-30 flex" : "hidden"} w-72 max-w-[85%] shrink-0 flex-col lg:static lg:flex`} style={{ background: "var(--surface)", borderRight: "1px solid var(--line)" }}>
        <div className="flex items-center gap-2 p-3"><button className="btn btn-primary flex-1" onClick={newChat}><MessageSquarePlus size={15} />New conversation</button>
          <button type="button" className="btn btn-icon lg:hidden" onClick={() => setSidebar(false)} aria-label="Close"><X size={18} /></button></div>
        <div className="min-h-0 flex-1 space-y-0.5 overflow-auto px-2 pb-3">
          {convs.loading && <div className="space-y-2 p-2"><Skeleton className="h-9" /><Skeleton className="h-9" /></div>}
          {!convs.loading && (convs.data ?? []).length === 0 && <p className="muted p-3 text-sm">No conversations yet.</p>}
          {(convs.data ?? []).map((c) => (
            <div key={c.id} className={`group flex items-center gap-1 rounded-lg px-2 py-2 ${c.id === convId ? "" : "row-hover"}`} style={c.id === convId ? { background: "var(--accent-soft)" } : {}}>
              <button className="min-w-0 flex-1 text-left" onClick={() => { setConvId(c.id); setTaskId(c.task_id ?? null); setTaskTitle(""); setSidebar(false); }}><p className="truncate text-sm">{c.title}</p><p className="faint text-[11px]">{timeAgo(c.updated_at)}</p></button>
              <button className="faint opacity-0 hover:opacity-100 focus:opacity-100 group-hover:opacity-100" aria-label="Rename" onClick={() => setRename(c)}><Pencil size={13} /></button>
              <button className="faint opacity-0 hover:opacity-100 focus:opacity-100 group-hover:opacity-100" aria-label="Delete" onClick={() => setDel(c)}><Trash2 size={13} /></button></div>))}
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 px-4 py-3" style={{ borderBottom: "1px solid var(--line)" }}>
          <button type="button" className="btn btn-icon btn-sm lg:hidden" onClick={() => setSidebar(true)} aria-label="Conversations"><Menu size={15} /></button>
          <select className="select !h-8 !w-auto text-xs" value={taskType} onChange={(e) => setTaskType(e.target.value)} aria-label="Execution mode">{TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
          <select className="select !h-8 !w-auto text-xs" value={provider} onChange={(e) => { setProvider(e.target.value); setModel(""); }} aria-label="Provider"><option value="">Auto provider</option>{ready.map((p) => <option key={p.provider} value={p.provider}>{providerName(p.provider)}</option>)}</select>
          {provider && <><input className="input mono !h-8 !w-52 text-xs" list="chat-models" value={model} placeholder="Default model (or type any id)" onChange={(e) => setModel(e.target.value.trim())} aria-label="Model" /><datalist id="chat-models">{models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</datalist></>}
          <button className="btn btn-sm ml-auto" onClick={asTask} title="Send this as a background agent task"><ListChecks size={14} />Run as agent task</button>
        </div>

        {taskId && <div className="flex items-center gap-2 px-4 py-2 text-xs" style={{ background: "var(--accent-soft)", borderBottom: "1px solid var(--line)" }}>
          <ListChecks size={14} /><span className="min-w-0 flex-1 truncate">Chatting about task: <b>{taskTitle || "this task"}</b> — I can see its steps, result, files and logs.</span>
          <Link className="underline" to={`/tasks/${taskId}`}>Open task</Link></div>}

        <div ref={scroller} className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6">
            {loadingMsgs && <><Skeleton className="h-16" /><Skeleton className="h-24" /></>}
            {!loadingMsgs && messages.length === 0 && !streaming && (
              <EmptyState icon={<Bot size={22} />} title="Start a conversation" text={ready.length ? "Ask anything. Responses stream live and show which provider answered." : "Add an API key in Models & Providers first, then come back."} />)}
            {messages.map((m, i) => (
              <div key={m.id} className="flex gap-3">
                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: m.role === "user" ? "var(--raised)" : "var(--accent-soft)" }}>{m.role === "user" ? <User size={14} /> : <Bot size={14} style={{ color: "var(--accent)" }} />}</div>
                <div className="min-w-0 flex-1">
                  {m.role === "user" ? <p className="whitespace-pre-wrap">{m.content}</p> : <Markdown>{m.content}</Markdown>}
                  {m.role === "assistant" && <div className="mt-2 flex flex-wrap items-center gap-1">
                    {m.provider && <Pill>{providerName(m.provider)} · {m.model}</Pill>}<CopyButton text={m.content} />
                    {i === messages.length - 1 && <button className="btn btn-ghost btn-sm" onClick={regenerate} disabled={!!streaming}><RefreshCw size={14} />Regenerate</button>}</div>}
                </div></div>))}
            {streaming && (
              <div className="flex gap-3"><div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: "var(--accent-soft)" }}><Bot size={14} style={{ color: "var(--accent)" }} /></div>
                <div className="min-w-0 flex-1">{streaming.text ? <Markdown>{streaming.text}</Markdown> : <p className="muted flex items-center gap-2 text-sm"><Spinner />Thinking…</p>}
                  {streaming.provider && <div className="mt-2"><Pill color="var(--accent)"><span className="dot pulse" />{providerName(streaming.provider)} · {streaming.model}</Pill></div>}</div></div>)}
          </div>
        </div>

        <div className="px-4 pb-4 pt-2"><div className="mx-auto w-full max-w-3xl">
          {attach.length > 0 && <div className="mb-2 flex flex-wrap gap-2">{attach.map((a) => <Pill key={a.name}><Paperclip size={11} />{a.name}<button aria-label="Remove" onClick={() => setAttach(attach.filter((x) => x.name !== a.name))}><X size={11} /></button></Pill>)}</div>}
          <div className="card flex items-end gap-2 p-2">
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
            <button className="btn btn-ghost btn-icon" onClick={() => fileInput.current?.click()} aria-label="Attach text or code file"><Paperclip size={16} /></button>
            <textarea className="min-h-[40px] max-h-48 flex-1 resize-none bg-transparent px-1 py-2 outline-none" rows={1} value={input} placeholder="Message the agent…  (Enter to send, Shift+Enter for a new line)" aria-label="Message"
              onChange={(e) => { setInput(e.target.value); e.target.style.height = "auto"; e.target.style.height = Math.min(192, e.target.scrollHeight) + "px"; }}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }} />
            {streaming ? <button className="btn btn-danger" onClick={() => abort.current?.abort()}><Square size={14} />Stop</button>
              : <button className="btn btn-primary btn-icon" onClick={submit} disabled={!input.trim() && !attach.length} aria-label="Send"><Send size={15} /></button>}
          </div></div></div>
      </section>

      <Modal open={!!rename} onClose={() => setRename(null)} title="Rename conversation">
        <form onSubmit={async (e) => { e.preventDefault(); const t = (new FormData(e.currentTarget).get("t") as string).trim().slice(0, 80); if (t) { await supabase.from("conversations").update({ title: t }).eq("id", rename!.id); convs.reload(); } setRename(null); }}>
          <input name="t" className="input" defaultValue={rename?.title} autoFocus maxLength={80} aria-label="Title" /><div className="mt-4 flex justify-end gap-2"><button type="button" className="btn" onClick={() => setRename(null)}>Cancel</button><button className="btn btn-primary"><Check size={14} />Save</button></div></form>
      </Modal>
      <ConfirmDialog open={!!del} danger title="Delete this conversation?" confirmLabel="Delete" message="All messages in it will be removed." onCancel={() => setDel(null)}
        onConfirm={async () => { await supabase.from("conversations").delete().eq("id", del!.id); if (convId === del!.id) newChat(); setDel(null); convs.reload(); toast("success", "Conversation deleted."); }} />
    </div>
  );
}
