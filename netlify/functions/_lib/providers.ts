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
export interface ProviderSettings {
  accountId?: string;
  models?: Partial<Record<TaskType, string>>;
}

export const PROVIDERS = registry.providers as unknown as ProviderDef[];

export function getProvider(id: string): ProviderDef {
  const p = PROVIDERS.find((x) => x.id === id);
  if (!p) throw new HttpError(400, "Unknown provider.");
  return p;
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
