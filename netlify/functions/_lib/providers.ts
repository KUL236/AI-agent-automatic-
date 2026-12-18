import registry from "../../../shared/providers.json";
import { HttpError } from "./http.js";

export type TaskType = "general" | "planning" | "coding" | "research" | "summarization";
export const TASK_TYPES = registry.taskTypes as TaskType[];

export interface ChatMsg {
  role: "system" | "user" | "assistant";
  content: string;
}
export interface ModelDef {
  id: string;
  label: string;
  strengths: string[];
}
export interface ProviderDef {
  id: string;
  name: string;
  baseUrl: string;
  supportsModelList: boolean;
  extraHeaders?: Record<string, string>;
  speed: number;
  quality: number;
  models: ModelDef[];
}
/** A provider the user added themselves: any OpenAI-compatible endpoint (Together, DeepSeek, xAI, NVIDIA, OpenAI, your own server...). */
export interface CustomConfig {
  name: string;
  baseUrl: string;
  models: string[];
}
export interface ProviderSettings {
  accountId?: string;
  models?: Partial<Record<TaskType, string>>;
  custom?: CustomConfig;
}

export const PROVIDERS = registry.providers as unknown as ProviderDef[];

export function getProvider(id: string): ProviderDef {
  const p = PROVIDERS.find((x) => x.id === id);
  if (!p) throw new HttpError(400, "Unknown provider.");
  return p;
}

export const CUSTOM_ID = /^custom_[a-z0-9]{3,24}$/;
export const isCustomId = (id: string) => CUSTOM_ID.test(id);
export const MAX_CUSTOM = 10;

/** Returns a clean https base URL (no trailing slash, no /chat/completions) or throws a friendly error. */
export function validateBaseUrl(raw: string): string {
  let u: URL;
  try { u = new URL(String(raw ?? "").trim()); } catch { throw new HttpError(400, "Enter a full address, for example https://api.together.xyz/v1"); }
  if (u.protocol !== "https:") throw new HttpError(400, "The address must start with https://");
  if (u.username || u.password) throw new HttpError(400, "Do not put a username or password in the address.");
  if (u.search || u.hash) throw new HttpError(400, "Remove everything after ? or # from the address.");
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const privateV4 = /^(0\.|10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
  if (!h.includes(".") && !h.includes(":")
    || h === "localhost" || /\.(local|internal|localhost|lan|home|corp)$/.test(h)
    || privateV4.test(h) || h === "::1" || /^(fc|fd|fe80)/.test(h) || h.startsWith("::ffff:")) {
    throw new HttpError(400, "Private or local addresses cannot be used: the agent runs in the cloud and could not reach them anyway. Use a public https API address.");
  }
  let path = u.pathname.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  if (path === "/") path = "";
  return `${u.origin}${path}`;
}

export function cleanModelList(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : String(input ?? "").split(/[\n,]+/);
  const out: string[] = [];
  for (const m of raw) {
    const v = String(m).trim();
    if (!v) continue;
    if (v.length > 200 || /[\s"'<>]/.test(v)) throw new HttpError(400, `Model name “${v.slice(0, 40)}” is not valid (no spaces or quotes).`);
    if (!out.includes(v)) out.push(v);
  }
  if (!out.length) throw new HttpError(400, "Add at least one model name, for example gpt-4o-mini.");
  return out.slice(0, 30);
}

export function customDef(id: string, settings: ProviderSettings | null | undefined): ProviderDef {
  const c = settings?.custom;
  if (!isCustomId(id) || !c) throw new HttpError(400, "Unknown provider.");
  const all = ["general", "planning", "coding", "research", "summarization"];
  return {
    id, name: c.name, baseUrl: c.baseUrl, supportsModelList: true, speed: 3, quality: 3,
    models: c.models.map((m) => ({ id: m, label: m, strengths: all })),
  };
}

export function baseUrl(def: ProviderDef, settings: ProviderSettings): string {
  if (def.baseUrl.includes("{accountId}")) {
    const id = settings.accountId ?? "";
    if (!/^[a-f0-9]{32}$/i.test(id)) {
      throw new HttpError(400, "Cloudflare needs your 32-character Account ID in the provider settings.");
    }
    return def.baseUrl.replace("{accountId}", id);
  }
  return def.baseUrl;
}

export function pickModel(def: ProviderDef, settings: ProviderSettings, type: TaskType): string {
  const chosen = settings.models?.[type] ?? settings.models?.general;
  if (chosen) return chosen;
  const match = def.models.find((m) => m.strengths.includes(type));
  return (match ?? def.models[0]).id;
}

export class ProviderError extends Error {
  status: number;
  retryable: boolean;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.retryable = status === 0 || status === 429 || status >= 500;
  }
}

interface CallOptions {
  def: ProviderDef;
  key: string;
  settings: ProviderSettings;
  model: string;
  messages: ChatMsg[];
  stream?: boolean;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** One HTTP call to an OpenAI-compatible /chat/completions endpoint, with one retry on 5xx/network errors. */
export async function chatRequest(o: CallOptions): Promise<Response> {
  const url = `${baseUrl(o.def, o.settings)}/chat/completions`;
  const body = JSON.stringify({
    model: o.model,
    messages: o.messages,
    stream: !!o.stream,
    max_tokens: o.maxTokens ?? 2048,
    temperature: o.temperature ?? 0.4,
  });
  let last: ProviderError | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const timeout = AbortSignal.timeout(o.timeoutMs ?? 45_000);
    const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${o.key}`,
          "Content-Type": "application/json",
          ...(o.def.extraHeaders ?? {}),
        },
        body,
        signal,
      });
      if (res.ok) return res;
      const text = await res.text().catch(() => "");
      last = new ProviderError(res.status, extractError(text) || `HTTP ${res.status}`);
    } catch (e) {
      if (o.signal?.aborted) throw e;
      last = new ProviderError(0, e instanceof Error && e.name === "TimeoutError" ? "Timed out" : "Network error");
    }
    if (!last.retryable || last.status === 429) break;
    await new Promise((r) => setTimeout(r, 700));
  }
  throw last ?? new ProviderError(0, "Unknown error");
}

function extractError(text: string): string {
  try {
    const j = JSON.parse(text);
    const m = j?.error?.message ?? j?.message ?? j?.error ?? j?.detail;
    if (typeof m === "string") return m.slice(0, 300);
    if (Array.isArray(j) && j[0]?.error?.message) return String(j[0].error.message).slice(0, 300);
  } catch {
    /* not json */
  }
  return text.slice(0, 200);
}

export async function completeText(o: Omit<CallOptions, "stream">) {
  const res = await chatRequest({ ...o, stream: false });
  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  return {
    text: data.choices?.[0]?.message?.content ?? "",
    tokensIn: data.usage?.prompt_tokens ?? null,
    tokensOut: data.usage?.completion_tokens ?? null,
  };
}

export async function listModels(def: ProviderDef, key: string, settings: ProviderSettings): Promise<string[]> {
  if (!def.supportsModelList) return def.models.map((m) => m.id);
  const res = await fetch(`${baseUrl(def, settings)}/models`, {
    headers: { Authorization: `Bearer ${key}`, ...(def.extraHeaders ?? {}) },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new ProviderError(res.status, extractError(await res.text().catch(() => "")));
  const j = (await res.json()) as { data?: { id?: string }[]; models?: { name?: string; id?: string }[] };
  const ids = (j.data ?? j.models ?? []).map((m: { id?: string; name?: string }) => (m.id ?? m.name ?? "").replace(/^models\//, ""));
  return ids.filter(Boolean).slice(0, 300);
}
