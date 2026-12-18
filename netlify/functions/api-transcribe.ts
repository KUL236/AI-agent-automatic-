import type { Config } from "@netlify/functions";
import { handle, rateLimit, readJson, HttpError, json } from "./_lib/http.js";
import { requireUser } from "./_lib/supabase.js";
import { routeCandidates } from "./_lib/llm.js";

interface Body { audio?: string; mime?: string; language?: string }

const EXT: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-m4a": "m4a" };

/** Speech to text for browsers without built-in speech recognition (Brave, Firefox). Uses the user's own Groq key (Whisper). */
export default handle(async (req) => {
  const { user, db } = await requireUser(req);
  rateLimit(`stt:${user.id}`, 20, 60_000);
  const body = await readJson<Body>(req, 5_500_000);
  const mime = String(body.mime ?? "audio/webm").split(";")[0].trim().toLowerCase();
  const ext = EXT[mime];
  if (!ext) throw new HttpError(400, "Unsupported audio format.");
  if (!body.audio || !/^[A-Za-z0-9+/=]+$/.test(body.audio)) throw new HttpError(400, "No audio received.");
  const bytes = Buffer.from(body.audio, "base64");
  if (bytes.length < 800) throw new HttpError(400, "Recording was too short.");
  if (bytes.length > 4_000_000) throw new HttpError(400, "Recording is too long. Keep it under about a minute.");

  const groq = (await routeCandidates(db, user.id, { taskType: "general", provider: "groq" })).find((c) => c.def.id === "groq");
  if (!groq) throw new HttpError(400, "Voice typing in this browser needs a free Groq key (Models & Providers). Or use Chrome, or type your message.");

  const form = new FormData();
  form.append("file", new Blob([bytes], { type: mime }), `speech.${ext}`);
  form.append("model", "whisper-large-v3-turbo");
  form.append("response_format", "json");
  const lang = String(body.language ?? "").slice(0, 2).toLowerCase();
  if (/^[a-z]{2}$/.test(lang)) form.append("language", lang);
  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST", headers: { Authorization: `Bearer ${groq.key}` }, body: form, signal: AbortSignal.timeout(30_000),
  }).catch(() => null);
  if (!res) throw new HttpError(502, "Speech service did not respond.");
  if (!res.ok) throw new HttpError(502, `Speech service error (${res.status}).`);
  const j = (await res.json().catch(() => ({}))) as { text?: string };
  return json(200, { text: String(j.text ?? "").trim() });
});

export const config: Config = { path: "/api/transcribe" };
