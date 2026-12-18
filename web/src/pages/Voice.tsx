import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Check, Copy, Download, Ear, Mic, MessageSquare, Paperclip, Search, Send, Square, Trash2, Volume2, VolumeX, X } from "lucide-react";
import { api, tasksApi } from "../lib/api";
import { uploadAttachment, type Uploaded } from "../lib/uploads";
import { ALLOWED_EXT, fmtBytes } from "../lib/util";
import { useAuth } from "../lib/hooks";
import { supabase } from "../lib/supabase";
import { countWords, dedupeSegment, isNo, isYes, isSessionReport, isStopListening, isStopNow, needsConfirm, speakable, splitWake } from "../lib/voice";
import { Spinner, useToast } from "../components/ui";
import { PixiRabbit, type PixiMood } from "../components/Pixi";

type Action = { type: "create_task"; instruction: string } | { type: "open"; page: string } | { type: "open_task"; taskId: string };
interface Turn { role: "user" | "assistant"; content: string; meta?: string }
interface Approval { taskId: string; title: string; summary: string; preview: Record<string, string>; hash?: string }
interface Watched { id: string; title: string; status: string; progress: number; step?: string; asked?: string; told?: boolean }
interface Report { id: number; text: string; at: string }

// Browser speech recognition (Chrome / Edge / Samsung Internet). Brave and Firefox lack it: there, short audio chunks are transcribed with Groq Whisper.
type SR = { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void; abort(): void; onresult: ((e: any) => void) | null; onerror: ((e: any) => void) | null; onend: (() => void) | null };
const SpeechRec: (new () => SR) | undefined = typeof window !== "undefined" ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition : undefined;
const canRecord = typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
const LANGS = [{ id: "hi-IN", label: "हिन्दी (Hindi)" }, { id: "en-IN", label: "English (India)" }, { id: "en-US", label: "English (US)" }];
const pagePath = (p: string) => (p === "dashboard" ? "/" : `/${p}`);
const DONE = ["completed", "failed", "cancelled"];
const pref = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };

export default function Voice() {
  const toast = useToast();
  const nav = useNavigate();
  const [tab, setTab] = useState<"talk" | "listen">("talk");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [micOn, setMicOn] = useState(false);       // talk mode: one question
  const [listenOn, setListenOn] = useState(false);  // listen mode: continuous
  const [busy, setBusy] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const { session } = useAuth();
  const [files, setFiles] = useState<Uploaded[]>([]);          // photos / audio / video / 3D / any file attached for Pixi to look at or edit
  const [uploading, setUploading] = useState(false);
  const filesRef = useRef<Uploaded[]>([]); filesRef.current = files;
  const picker = useRef<HTMLInputElement>(null);
  const [speak, setSpeak] = useState(pref("voice.speak", "1") !== "0");
  const [autoRun, setAutoRun] = useState(pref("voice.auto", "1") !== "0");
  const [lang, setLang] = useState(pref("voice.lang", "hi-IN"));
  const [pending, setPending] = useState<string | null>(null);
  const [watched, setWatched] = useState<Watched[]>([]);
  const [transcript, setTranscript] = useState<string[]>([]);
  const [interim, setInterim] = useState("");
  const [reports, setReports] = useState<Report[]>([]);
  const [reporting, setReporting] = useState(false);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [convo, setConvo] = useState(pref("voice.convo", "1") !== "0");

  const rec = useRef<SR | null>(null);
  const media = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const turnsRef = useRef<Turn[]>([]);
  const endRef = useRef<HTMLDivElement>(null);
  const listenRef = useRef(false);
  const runId = useRef(0);                         // every question gets a number; a Stop makes older answers silently dropped
  const sayDone = useRef<(() => void) | null>(null);
  const noReopen = useRef(false);
  const pauseRef = useRef(false);
  const armedUntil = useRef(0);
  const lastSeg = useRef("");
  const focusTask = useRef<string | null>(null);
  const transcriptRef = useRef<string[]>([]);
  const wake = useRef<any>(null);
  const fails = useRef(0);
  const speakRef = useRef(speak); speakRef.current = speak;
  const langRef = useRef(lang); langRef.current = lang;
  const autoRef = useRef(autoRun); autoRef.current = autoRun;
  const convoRef = useRef(convo); convoRef.current = convo;
  const approvalRef = useRef<Approval | null>(null); approvalRef.current = approval;
  const noSpeech = useRef(0);
  const watchedRef = useRef<Watched[]>([]); watchedRef.current = watched;
  const micRef = useRef(false); micRef.current = micOn;
  turnsRef.current = turns; transcriptRef.current = transcript;

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [turns, busy, watched, reports]);
  useEffect(() => { try { localStorage.setItem("voice.speak", speak ? "1" : "0"); localStorage.setItem("voice.lang", lang); localStorage.setItem("voice.auto", autoRun ? "1" : "0"); localStorage.setItem("voice.convo", convo ? "1" : "0"); } catch { /* ignore */ } }, [speak, lang, autoRun, convo]);

  /* ---------------- speaking ---------------- */
  const startRecognizer = useRef<() => void>(() => {});
  const say = useCallback(async (s: string) => {
    if (!speakRef.current || !("speechSynthesis" in window) || !s) return;
    const wasListening = listenRef.current;
    if (wasListening) { pauseRef.current = true; rec.current?.abort(); }   // do not hear Pixi's own voice
    setSpeaking(true);
    await new Promise<void>((done) => {
      sayDone.current = done;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(s);
      u.lang = langRef.current;
      const v = window.speechSynthesis.getVoices().find((x) => x.lang.replace("_", "-").toLowerCase() === u.lang.toLowerCase());
      if (v) u.voice = v;
      u.onend = () => done(); u.onerror = () => done();
      try { window.speechSynthesis.speak(u); } catch { done(); }   // a broken voice engine must never break the conversation
      setTimeout(done, Math.min(60_000, 4000 + s.length * 90));   // never get stuck if the browser never fires onend
    });
    sayDone.current = null; setSpeaking(false);
    if (wasListening && listenRef.current) { await new Promise((r) => setTimeout(r, 400)); pauseRef.current = false; startRecognizer.current(); }
  }, []);

  /* ---------------- tasks: start, watch, report back ---------------- */
  async function startTask(instruction: string, preface = "", fileIds?: string[]) {
    try {
      const r = await tasksApi("create", { instruction, mode: "auto", idempotencyKey: crypto.randomUUID(), ...(fileIds?.length ? { fileIds } : {}) });
      const t = r.task;
      setWatched((w) => [...w, { id: t.id, title: t.title, status: t.status, progress: 0 }]);
      const en = langRef.current !== "hi-IN";
      const m = en ? "The task has started. I will tell you when it is done. This usually takes a minute or two." : "Task shuru ho gaya hai. Isme aam taur par ek-do minute lagte hain, poora hote hi main bata dungi.";
      setTurns((x) => [...x, { role: "assistant", content: m }]); await say(`${preface} ${m}`.trim());
    } catch (e) {
      const m = e instanceof Error ? e.message : "Could not create the task.";
      setTurns((x) => [...x, { role: "assistant", content: `⚠ ${m}` }]); await say(m);
    }
  }

  async function decide(decision: "approve" | "reject") {
    const ap = approvalRef.current; if (!ap) return;
    setApproval(null);
    try {
      await tasksApi("approve", { taskId: ap.taskId, decision, payloadHash: decision === "approve" ? ap.hash : undefined });
      const en = langRef.current !== "hi-IN";
      const m = decision === "approve" ? (en ? "Approved. Sending now." : "Theek hai, approve kar diya. Abhi bhej rahi hu.") : (en ? "Okay, I will not send it." : "Theek hai, ye nahi bhejungi.");
      setTurns((x) => [...x, { role: "assistant", content: m }]); await say(m);
      if (decision === "approve") setWatched((w) => w.map((x) => (x.id === ap.taskId ? { ...x, told: false } : x)));
    } catch (e) { const m = e instanceof Error ? e.message : "Approval failed."; setTurns((x) => [...x, { role: "assistant", content: `⚠ ${m}` }]); toast("error", m); setApproval(ap); }
  }

  useEffect(() => {
    if (!watched.some((w) => !w.told)) return;
    const iv = setInterval(async () => {
      const ids = watched.filter((w) => !w.told).map((w) => w.id);
      if (!ids.length) return;
      const [{ data }, { data: steps }] = await Promise.all([
        supabase.from("tasks").select("id,title,status,progress,result,error,checkpoint").in("id", ids),
        supabase.from("task_steps").select("task_id,title,status").in("task_id", ids).eq("status", "running"),
      ]);
      if (!data) return;
      const speakLater: string[] = [];
      const en = langRef.current !== "hi-IN";
      let ask: Approval | null = null;
      const updated = watchedRef.current.map((w) => {
        const t = data.find((d) => d.id === w.id); if (!t || w.told) return w;
        const next: Watched = { ...w, status: t.status as string, progress: (t.progress as number) ?? 0, step: steps?.find((x) => x.task_id === w.id)?.title as string | undefined };
        if (t.status === "completed") {
          const full = String(t.result ?? "").trim();
          const shown = (en ? `Your task "${t.title}" is done.` : `Aapka task "${t.title}" ho gaya.`) + (full ? `\n\n${full.slice(0, 3500)}${full.length > 3500 ? "…" : ""}` : "");
          setTurns((x) => [...x, { role: "assistant", content: shown }]);
          speakLater.push((en ? `Your task "${t.title}" is done. ` : `Aapka task "${t.title}" ho gaya. `) + (full ? (en ? "Here is the result. " : "Result ye hai. ") + speakable(full, 450) : "") + (full.length > 450 ? (en ? " The full result is on screen." : " Poora result screen par hai.") : ""));
          focusTask.current = w.id; next.told = true;
        } else if (t.status === "failed" || t.status === "cancelled") {
          const msg = (en ? `The task "${t.title}" did not finish. ` : `Task "${t.title}" poora nahi hua. `) + speakable(String(t.error ?? ""), 220);
          setTurns((x) => [...x, { role: "assistant", content: msg }]); speakLater.push(msg); next.told = true;
        } else if (t.status === "waiting_for_approval") {
          const pa = (t.checkpoint as { pending_approval?: { summary?: string; hash?: string; position?: number; payload?: { preview?: Record<string, string> } } } | null)?.pending_approval;
          const key = `${pa?.hash ?? pa?.position ?? "x"}`;
          if (pa && w.asked !== key) {
            next.asked = key;
            ask = { taskId: w.id, title: String(t.title), summary: String(pa.summary ?? ""), preview: pa.payload?.preview ?? {}, hash: pa.hash };
          }
        }
        return next;
      });
      setWatched(updated);
      if (ask) {
        const a: Approval = ask;
        setApproval(a);
        const body = Object.values(a.preview).join(". ");
        const msg = en ? `I need your approval. ${a.summary}. ${speakable(body, 420)} Shall I go ahead? Say yes or no.` : `Mujhe aapki permission chahiye. ${a.summary}. ${speakable(body, 420)} Bhej du? Haan ya nahi bolo.`;
        setTurns((x) => [...x, { role: "assistant", content: en ? "Approval needed — check the card below." : "Permission chahiye — neeche card dekho." }]);
        speakLater.push(msg);
      }
      if (speakLater.length) { await say(speakLater.join(" ")); if (ask) maybeReopenMic(); }
    }, 4000);
    return () => clearInterval(iv);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watched, say]);

  /* ---------------- asking Pixi ---------------- */

  async function attach(list: FileList | null) {
    if (!list || !session) return;
    setUploading(true);
    for (const f of Array.from(list).slice(0, 5 - filesRef.current.length)) {
      try { const u = await uploadAttachment(session.user.id, f); setFiles((x) => [...x, u]); }
      catch (e) { toast("error", e instanceof Error ? e.message : "Upload failed."); }
    }
    setUploading(false);
    if (picker.current) picker.current.value = "";
  }
  /** Files + a request go to the agent as a task: it looks inside the files (inspect_media) and can edit them (edit_media). Nothing is ever run. */
  async function sendWithFiles(msg: string) {
    const f = filesRef.current; setFiles([]); setText("");
    const names = f.map((x) => x.name).join(", ");
    setTurns((t) => [...t, { role: "user", content: `${msg}\n📎 ${names}` }]);
    await startTask(`${msg}\n\n(The user attached ${f.length} file(s): ${names}. Use inspect_media to look inside them and edit_media to change them. Reply in the language the user wrote in.)`, "", f.map((x) => x.id));
  }
  const analyzeFiles = () => void sendWithFiles("Is file ke baare mein batao: ye kya hai, isme kya hai, aur ye kaise kaam karta hai? Simple Hinglish mein samjhao.");

  async function ask(q: string) {
    const msg = q.trim();
    if (!msg) return;
    if (isStopNow(msg)) { stopAll(); setText(""); return; }
    if (filesRef.current.length && !approvalRef.current) { await sendWithFiles(msg); return; }
    const my = ++runId.current; noReopen.current = false;
    window.speechSynthesis?.cancel();
    setText("");
    if (approvalRef.current && countWords(msg) <= 6 && (isYes(msg) || isNo(msg))) {   // answering "send it?" needs no AI round trip
      setTurns((t) => [...t, { role: "user", content: msg }]);
      await decide(isYes(msg) ? "approve" : "reject"); maybeReopenMic(); return;
    }
    const history = turnsRef.current.filter((t) => !t.content.startsWith("⚠")).slice(-10);
    setTurns((t) => [...t, { role: "user", content: msg }]); setBusy(true); setPending(null);
    let again = true;
    try {
      const r = await api<{ reply: string; action: Action | null; provider?: string; model?: string }>("voice", { text: msg, history, lang: lang.slice(0, 2), taskId: focusTask.current, tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
      if (my !== runId.current) return;   // Stop was pressed while Pixi was thinking: drop this answer, say nothing
      setTurns((t) => [...t, { role: "assistant", content: r.reply, meta: r.provider ? `${r.provider} · ${r.model ?? ""}` : undefined }]);
      const a = r.action;
      if (a?.type === "create_task") {
        if (!autoRef.current || needsConfirm(msg, a.instruction)) {
          setPending(a.instruction);   // only when "run by voice" is off, or for delete-type wording
          await say(r.reply + (lang === "hi-IN" ? " Ye sensitive hai, screen par Run task dabao." : " This one is sensitive, tap Run task on screen."));
        } else { setBusy(false); await startTask(a.instruction, r.reply); }
      } else {
        await say(r.reply);
        if (my !== runId.current) return;
        if (a?.type === "open" && !listenRef.current) { again = false; nav(pagePath(a.page)); }
        else if (a?.type === "open_task" && !listenRef.current) { again = false; nav(`/tasks/${a.taskId}`); }
      }
    } catch (e) {
      const m = e instanceof Error ? e.message : "Something went wrong.";
      setTurns((t) => [...t, { role: "assistant", content: `⚠ ${m}` }]); await say(m);
    } finally { if (my === runId.current) setBusy(false); }
    if (again && my === runId.current) maybeReopenMic();
  }

  /** Back-and-forth without tapping: after Pixi finishes talking, the mic opens again by itself (stops after silence). */
  function maybeReopenMic() {
    if (noReopen.current || !convoRef.current || listenRef.current || !SpeechRec || tab !== "talk" || noSpeech.current >= 1) return;
    setTimeout(() => { if (!listenRef.current && !micRef.current) startNativeOnce(); }, 250);
  }
  const askRef = useRef(ask); askRef.current = ask;

  async function confirmTask() {
    if (!pending) return;
    const i = pending; setPending(null); await startTask(i);
  }

  /* ---------------- continuous listening + report ---------------- */
  async function makeReport() {
    const tr = transcriptRef.current.join("\n");
    if (countWords(tr) < 8) { const m = lang === "hi-IN" ? "Abhi tak itna kuch suna nahi ki report bane. Thoda aur bolo." : "I have not heard enough yet. Please talk a bit more."; setTurns((t) => [...t, { role: "assistant", content: m }]); void say(m); return; }
    setReporting(true);
    try {
      const r = await api<{ report: string }>("voice", { mode: "report", transcript: tr, lang: lang.slice(0, 2) });
      setReports((x) => [...x, { id: Date.now(), text: r.report, at: new Date().toLocaleString() }]);
      setTranscript([]);   // the next report covers only what is said from now on
      void say(lang === "hi-IN" ? "Report ban gayi hai, screen par dekh lo." : "Your report is ready on screen.");
    } catch (e) { toast("error", e instanceof Error ? e.message : "Report failed."); }
    finally { setReporting(false); }
  }
  const reportRef = useRef(makeReport); reportRef.current = makeReport;

  function handleHeard(raw: string) {
    let seg = dedupeSegment(lastSeg.current, raw); lastSeg.current = raw.trim();
    seg = seg.trim(); if (!seg) return;
    const w = splitWake(seg);
    let cmd = "";
    if (w.woke) { cmd = w.command; if (!cmd) { armedUntil.current = Date.now() + 8000; setInterim("Pixi sun rahi hai…"); void say(langRef.current === "hi-IN" ? "Ji, boliye." : "Yes?"); return; } }
    else if (Date.now() < armedUntil.current) cmd = seg;
    if (!cmd && approvalRef.current && countWords(seg) <= 6 && (isYes(seg) || isNo(seg))) cmd = seg;   // answering the approval question needs no wake word
    if (!cmd) { setTranscript((t) => [...t, seg]); return; }   // ordinary talk: just remembered (in this browser only)
    armedUntil.current = 0;
    if (isStopListening(cmd)) { stopListen(); return; }
    if (isSessionReport(cmd)) { void reportRef.current(); return; }
    void askRef.current(cmd);
  }
  const heardRef = useRef(handleHeard); heardRef.current = handleHeard;

  function startNativeListen() {
    if (!listenRef.current || pauseRef.current || !SpeechRec) return;
    try { rec.current?.abort(); } catch { /* ignore */ }
    const r = new SpeechRec();
    r.lang = langRef.current; r.interimResults = true; r.continuous = true;
    r.onresult = (e: any) => {
      fails.current = 0; let live = "";
      for (let i = e.resultIndex; i < e.results.length; i++) { const res = e.results[i]; if (res.isFinal) heardRef.current(res[0].transcript); else live += res[0].transcript; }
      setInterim(live);
    };
    r.onerror = (e: any) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") { toast("error", "Microphone allowed nahi hai. Browser ki site settings me Microphone allow karo."); stopListen(); }
      else if (e.error === "network" && ++fails.current > 4) { toast("error", "Voice service se connection nahi ban raha. Internet check karo."); stopListen(); }
    };
    r.onend = () => { setInterim(""); if (listenRef.current && !pauseRef.current) setTimeout(() => startRecognizer.current(), 350); };
    rec.current = r;
    try { r.start(); } catch { /* already started */ }
  }
  startRecognizer.current = () => { if (SpeechRec) startNativeListen(); };

  // Fallback for browsers without SpeechRecognition: record ~9s chunks, skip silent ones, transcribe the rest.
  async function chunkLoop(s: MediaStream) {
    const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
    const ctx = AC ? new AC() : null; const an = ctx?.createAnalyser();
    if (ctx && an) { ctx.createMediaStreamSource(s).connect(an); an.fftSize = 512; }
    const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported(t));
    while (listenRef.current) {
      const chunks: Blob[] = []; let voiced = false; let tainted = pauseRef.current;
      const m = new MediaRecorder(s, type ? { mimeType: type, audioBitsPerSecond: 24000 } : undefined);
      media.current = m; m.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      const stopped = new Promise<void>((r) => { m.onstop = () => r(); });
      m.start();
      const buf = an ? new Uint8Array(an.fftSize) : null;
      for (let t = 0; t < 9000 && listenRef.current; t += 200) {
        await new Promise((r) => setTimeout(r, 200));
        if (pauseRef.current) tainted = true;
        if (an && buf) { an.getByteTimeDomainData(buf); if (buf.some((v) => Math.abs(v - 128) > 14)) voiced = true; }
      }
      if (m.state !== "inactive") m.stop();
      await stopped;
      if (!voiced || tainted || !listenRef.current && !chunks.length) continue;
      const blob = new Blob(chunks, { type: m.mimeType || "audio/webm" });
      if (blob.size < 800) continue;
      void (async () => {
        try {
          const b = new Uint8Array(await blob.arrayBuffer()); let bin = "";
          for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
          const r = await api<{ text: string }>("transcribe", { audio: btoa(bin), mime: blob.type, language: langRef.current.slice(0, 2) });
          if (r.text) heardRef.current(r.text);
        } catch (e) { if (++fails.current === 3) { toast("error", e instanceof Error ? e.message : "Transcription failed."); stopListen(); } }
      })();
    }
    ctx?.close().catch(() => {});
  }

  async function startListen() {
    if (!SpeechRec && !canRecord) return toast("error", "Is browser me mic support nahi hai.");
    window.speechSynthesis?.cancel();
    listenRef.current = true; pauseRef.current = false; fails.current = 0; lastSeg.current = "";
    try {
      if (!SpeechRec) { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); stream.current = s; void chunkLoop(s); }
      else startNativeListen();
      try { wake.current = await (navigator as any).wakeLock?.request("screen"); } catch { /* optional */ }
      setListenOn(true);
    } catch { listenRef.current = false; toast("error", "Microphone allowed nahi hai. Browser ki site settings me Microphone allow karo."); }
  }
  /** One big Stop: silence Pixi, forget the answer that is still being thought up, close the mic. (A running task is stopped with its own button.) */
  function stopAll() {
    runId.current++; noReopen.current = true;
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
    sayDone.current?.(); setSpeaking(false);
    if (rec.current) { rec.current.onend = null; try { rec.current.abort(); } catch { /* ignore */ } }
    if (media.current?.state === "recording") { try { media.current.stop(); } catch { /* ignore */ } }
    setMicOn(false); setBusy(false); setPending(null); setInterim("");
  }
  async function cancelTask(id: string) {
    try { await tasksApi("cancel", { taskId: id }); toast("success", "Task rok diya."); }
    catch (e) { toast("error", e instanceof Error ? e.message : "Could not stop the task."); }
  }
  function stopListen() {
    listenRef.current = false; setListenOn(false); setInterim("");
    try { rec.current?.abort(); } catch { /* ignore */ }
    if (media.current?.state === "recording") media.current.stop();
    stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null;
    wake.current?.release?.().catch(() => {}); wake.current = null;
  }
  useEffect(() => () => { listenRef.current = false; try { rec.current?.abort(); } catch { /* ignore */ } if (media.current?.state === "recording") media.current.stop(); stream.current?.getTracks().forEach((t) => t.stop()); wake.current?.release?.().catch(() => {}); window.speechSynthesis?.cancel(); }, []);

  /* ---------------- talk mode: one question per tap ---------------- */
  function startNativeOnce() {
    const r = new SpeechRec!();
    r.lang = lang; r.interimResults = true; r.continuous = false;
    let finalText = "";
    r.onresult = (e: any) => { let s = ""; for (let i = 0; i < e.results.length; i++) { s += e.results[i][0].transcript; if (e.results[i].isFinal) finalText = s; } setText(s); };
    r.onerror = (e: any) => { setMicOn(false); if (e.error === "no-speech") noSpeech.current = 1; else if (e.error === "not-allowed" || e.error === "service-not-allowed") toast("error", "Microphone allowed nahi hai. Browser ki site settings me Microphone allow karo."); else if (e.error !== "aborted") toast("error", `Voice error: ${e.error}`); };
    r.onend = () => { setMicOn(false); if (finalText.trim()) { noSpeech.current = 0; void ask(finalText); } };
    rec.current = r; setMicOn(true); r.start();
  }
  async function startRecordOnce() {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported(t));
      const m = new MediaRecorder(s, type ? { mimeType: type, audioBitsPerSecond: 24000 } : undefined);
      const chunks: Blob[] = [];
      m.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      m.onstop = async () => {
        s.getTracks().forEach((t) => t.stop()); setMicOn(false);
        const blob = new Blob(chunks, { type: m.mimeType || "audio/webm" });
        if (blob.size < 800) return toast("error", "Kuch sunai nahi diya. Dobara try karo.");
        setBusy(true);
        try {
          const b = new Uint8Array(await blob.arrayBuffer()); let bin = "";
          for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
          const r = await api<{ text: string }>("transcribe", { audio: btoa(bin), mime: blob.type, language: lang.slice(0, 2) });
          setBusy(false);
          if (r.text) await ask(r.text); else toast("error", "Samajh nahi aaya. Dobara bolo.");
        } catch (e) { setBusy(false); toast("error", e instanceof Error ? e.message : "Transcription failed."); }
      };
      media.current = m; m.start(); setMicOn(true);
      setTimeout(() => m.state === "recording" && m.stop(), 45_000);
    } catch { toast("error", "Microphone allowed nahi hai. Browser ki site settings me Microphone allow karo."); }
  }
  function toggleTalk() {
    window.speechSynthesis?.cancel();
    noSpeech.current = 0;
    if (micOn) { if (SpeechRec) rec.current?.stop(); else media.current?.stop(); return; }
    if (SpeechRec) startNativeOnce(); else if (canRecord) void startRecordOnce(); else toast("error", "Is browser me mic support nahi hai. Neeche type karke bhejo.");
  }

  const download = (r: Report) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([r.text], { type: "text/markdown" }));
    a.download = `pixi-report-${new Date(r.id).toISOString().slice(0, 16).replace(/[:T]/g, "-")}.md`; a.click(); URL.revokeObjectURL(a.href);
  };
  const hint = SpeechRec ? null : canRecord ? "Is browser me voice Groq Whisper se text banti hai (Models & Providers me free Groq key chahiye). Chrome me seedha chalta hai." : "Is browser me mic nahi chalega, type karke bhejo.";

  const mood: PixiMood = speaking ? "speaking" : micOn || listenOn ? "listening" : busy ? "thinking" : "idle";
  const status = mood === "speaking" ? "Bol rahi hoon…" : mood === "listening" ? "Sun rahi hoon…" : mood === "thinking" ? "Soch rahi hoon…" : "Main Pixi hoon. Bolo, kya karna hai?";
  const hero = turns.length === 0 && reports.length === 0 && watched.length === 0;

  return (
    <div className="mx-auto flex h-full max-w-2xl flex-col p-4 md:p-6">
      <div className="flex items-center gap-3 pb-2">
        {!hero && <button type="button" className="shrink-0" onClick={() => { if (speaking || busy) stopAll(); }} aria-label="Pixi (tap to stop)"><PixiRabbit mood={mood} size={64} /></button>}
        <div className="min-w-0 flex-1"><h1 className="text-xl font-semibold tracking-tight">Pixi</h1><p className="muted truncate text-sm">{status}</p></div>
        <select className="select !h-9 !w-auto text-xs" value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Language">{LANGS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</select>
        <button type="button" className="btn btn-icon" onClick={() => { setSpeak((v) => !v); window.speechSynthesis?.cancel(); }} aria-label={speak ? "Mute voice replies" : "Unmute voice replies"}>{speak ? <Volume2 size={18} /> : <VolumeX size={18} />}</button>
      </div>

      <div className="flex gap-2 pb-2">
        <button type="button" className={`btn flex-1 ${tab === "talk" ? "btn-primary" : ""}`} onClick={() => { if (listenOn) stopListen(); setTab("talk"); }}><MessageSquare size={15} />Baat-cheet</button>
        <button type="button" className={`btn flex-1 ${tab === "listen" ? "btn-primary" : ""}`} onClick={() => setTab("listen")}><Ear size={15} />Lagatar sunna + report</button>
      </div>
      <div className="mb-1 space-y-1"><label className="faint flex items-center gap-2 text-xs"><input type="checkbox" checked={autoRun} onChange={(e) => setAutoRun(e.target.checked)} />Bolte hi task chalao (mail/post/upload bhejne se pehle aapse approval maangega)</label>
        {SpeechRec && <label className="faint flex items-center gap-2 text-xs"><input type="checkbox" checked={convo} onChange={(e) => setConvo(e.target.checked)} />Jawab ke baad mic khud on ho (baat-cheet jaisa)</label>}</div>

      <div className="min-h-0 flex-1 space-y-3 overflow-auto py-3">
        {hero && <div className="flex flex-col items-center pb-1 pt-2 text-center"><button type="button" onClick={() => { if (speaking || busy) stopAll(); }} aria-label="Pixi (tap to stop)"><PixiRabbit mood={mood} size={168} /></button><p className="mt-1 text-lg font-semibold">Hi! Main Pixi hoon 🐰</p><p className="muted text-sm">{status}</p></div>}
        {turns.length === 0 && reports.length === 0 && (tab === "talk"
          ? <div className="card p-4 text-sm"><p className="mb-2 font-medium">Pixi se aise bol ke dekho:</p>
            <ul className="muted space-y-1.5">{["Aaj ki latest AI news ki report bana do", "Mere last task ka kya hua?", "पिक्सी, 30 सेकंड का स्पेस वीडियो बनाओ", "Files page kholo"].map((x) => <li key={x}><button type="button" className="text-left underline-offset-2 hover:underline" onClick={() => ask(x)}>{x}</button></li>)}</ul></div>
          : <div className="card p-4 text-sm"><p className="mb-2 font-medium">Lagatar sunna kaise chalta hai</p>
            <ul className="muted list-disc space-y-1.5 pl-5"><li>Mic on karo aur normal baat karo. Pixi chupchap sunti rehti hai aur likh leti hai (sirf aapke browser me).</li><li>Jab chahiye bolo: <b>"Pixi, report banao"</b> — meri ab tak ki baaton ka saransh, faisle aur action items milenge.</li><li>Ya <b>"Pixi, latest news ki report banao"</b> — ye agent task ban kar chalega aur poora hone par Pixi bolkar batayegi.</li><li>Band karne ke liye: <b>"Pixi, sunna band karo"</b>.</li><li>Screen on rakho aur ye tab khula rakho. Phone lock ya tab background me jaye to browser mic band kar deta hai.</li></ul></div>)}
        {turns.map((t, i) => <div key={i} className={`flex ${t.role === "user" ? "justify-end" : ""}`}>
          <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-sm" style={t.role === "user" ? { background: "var(--accent)", color: "var(--accent-text)" } : { background: "var(--raised)", border: "1px solid var(--line)" }}>{t.content}{t.meta && <div className="faint mt-1 text-[10px]">{t.meta}</div>}</div></div>)}
        {busy && <div className="muted flex items-center gap-2 text-sm"><Spinner />Pixi soch rahi hai…</div>}
        {pending && <div className="card p-3 text-sm" style={{ borderColor: "var(--accent)" }}>
          <p className="faint mb-1 text-xs">Agent task — confirm karo to hi chalega</p>
          <p className="whitespace-pre-wrap break-words">{pending}</p>
          <div className="mt-3 flex gap-2"><button type="button" className="btn btn-primary" onClick={confirmTask}><Check size={15} />Run task</button><button type="button" className="btn" onClick={() => setPending(null)}><X size={15} />Cancel</button></div></div>}
        {approval && <div className="card p-3 text-sm" style={{ borderColor: "var(--accent)" }}>
          <p className="faint mb-1 text-xs">Permission chahiye — exactly ye hi chalega</p>
          <p className="font-medium">{approval.summary}</p>
          <div className="mt-2 space-y-1.5">{Object.entries(approval.preview).map(([k, v]) => <div key={k}><span className="faint text-xs">{k}</span><p className="whitespace-pre-wrap break-words">{String(v).slice(0, 1500)}</p></div>)}</div>
          <div className="mt-3 flex gap-2"><button type="button" className="btn btn-primary" onClick={() => void decide("approve")}><Check size={15} />Approve / Bhejo</button><button type="button" className="btn" onClick={() => void decide("reject")}><X size={15} />Reject</button></div>
          <p className="faint mt-2 text-xs">Ya bolo: "haan bhej do" / "nahi".</p></div>}
        {watched.map((w) => <div key={w.id} className="card p-3 text-sm">
          <div className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate font-medium">{w.title}</span>
            <span className="faint text-xs">{w.status === "waiting_for_approval" ? "permission chahiye" : w.status}</span><Link className="text-xs underline" to={`/tasks/${w.id}`}>Open</Link>
            {!DONE.includes(w.status) && <button type="button" className="btn btn-sm btn-danger" onClick={() => void cancelTask(w.id)} aria-label={`Stop task ${w.title}`}><Square size={12} />Rok do</button>}</div>
          {!DONE.includes(w.status) && w.step && <p className="faint mt-1 text-xs">Abhi: {w.step}</p>}
          {!DONE.includes(w.status) && <div className="mt-2 h-1.5 overflow-hidden rounded-full" style={{ background: "var(--line)" }}><div className="h-full" style={{ width: `${Math.max(6, w.progress)}%`, background: "var(--accent)", transition: "width .4s" }} /></div>}
        </div>)}
        {reports.map((r) => <div key={r.id} className="card p-4 text-sm">
          <div className="mb-2 flex items-center gap-2"><b className="flex-1">Pixi ki report</b><span className="faint text-xs">{r.at}</span></div>
          <div className="whitespace-pre-wrap break-words">{r.text}</div>
          <div className="mt-3 flex gap-2"><button type="button" className="btn btn-sm" onClick={() => download(r)}><Download size={14} />Download .md</button>
            <button type="button" className="btn btn-sm" onClick={() => navigator.clipboard?.writeText(r.text).then(() => toast("success", "Copied"))}><Copy size={14} />Copy</button></div></div>)}
        <div ref={endRef} />
      </div>

      {tab === "listen" && <div className="card mb-2 p-3 text-xs">
        <div className="mb-1 flex items-center gap-2"><span className={listenOn ? "text-[var(--accent)]" : "faint"}>{listenOn ? "● Sun rahi hai" : "○ Band"}</span><span className="faint flex-1">{countWords(transcript.join(" "))} shabd likhe gaye</span>
          <button type="button" className="btn btn-sm" disabled={reporting || transcript.length === 0} onClick={() => void makeReport()}>{reporting ? <Spinner /> : null}Report banao</button>
          <button type="button" className="btn btn-sm btn-icon" aria-label="Clear transcript" disabled={transcript.length === 0} onClick={() => setTranscript([])}><Trash2 size={14} /></button></div>
        <p className="muted max-h-20 overflow-auto whitespace-pre-wrap break-words">{interim || transcript.slice(-3).join(" ") || "Abhi kuch nahi suna."}</p></div>}

      <div className="flex flex-col items-center gap-3 pt-2">
        {(speaking || busy || micOn) && <button type="button" className="btn btn-danger" onClick={stopAll} aria-label="Stop Pixi"><Square size={16} />Stop</button>}
        {tab === "talk"
          ? <button type="button" className={`mic-btn ${micOn ? "on" : ""}`} onClick={toggleTalk} aria-label={micOn ? "Stop listening" : "Start listening"} disabled={busy && !micOn}>{micOn ? <Square size={30} /> : <Mic size={34} />}</button>
          : <button type="button" className={`mic-btn ${listenOn ? "on" : ""}`} onClick={() => (listenOn ? stopListen() : void startListen())} aria-label={listenOn ? "Stop continuous listening" : "Start continuous listening"}>{listenOn ? <Square size={30} /> : <Ear size={34} />}</button>}
        <p className="faint text-xs">{tab === "talk" ? (micOn ? "Sun rahi hai… bolna band karo to bhej dungi" : "Mic dabao aur bolo") : listenOn ? "Lagatar sun rahi hai — 'Pixi, …' bolkar command do" : "Dabao: Pixi lagatar sunna shuru karegi"}</p>
        {hint && <p className="faint text-center text-xs">{hint}</p>}
        {files.length > 0 && <div className="w-full space-y-2">
          <div className="flex flex-wrap gap-2">{files.map((f) => <span key={f.id} className="card-flat inline-flex max-w-full items-center gap-1 rounded-full px-3 py-1 text-xs"><Paperclip size={12} /><span className="truncate">{f.name} · {fmtBytes(f.size)}</span>
            <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))}><X size={12} /></button></span>)}</div>
          <div className="flex flex-wrap items-center gap-2"><button type="button" className="btn btn-primary btn-sm" onClick={analyzeFiles}><Search size={14} />Ye kya hai? Kaise kaam karta hai?</button>
            <span className="faint text-xs">Ya likho/bolo: "video 10 second tak kaato", "photo 1:1 crop karo", "audio ko mp3 banao"</span></div></div>}
        <input ref={picker} type="file" multiple hidden accept={[...ALLOWED_EXT.map((e) => `.${e}`), "audio/*", "video/*", "image/*"].join(",")} onChange={(e) => void attach(e.target.files)} />
        <form className="flex w-full gap-2" onSubmit={(e) => { e.preventDefault(); void ask(text); }}>
          <button type="button" className="btn btn-icon" onClick={() => picker.current?.click()} disabled={uploading || files.length >= 5} aria-label="Attach a file">{uploading ? <Spinner /> : <Paperclip size={16} />}</button>
          <input className="input flex-1" value={text} onChange={(e) => setText(e.target.value)} placeholder="Ya yahan type karo…" maxLength={2000} aria-label="Message" />
          <button type="submit" className="btn btn-primary btn-icon" disabled={busy || !text.trim()} aria-label="Send"><Send size={16} /></button></form>
      </div>
    </div>
  );
}
