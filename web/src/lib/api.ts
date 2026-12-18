import { supabase } from "./supabase";

async function token(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? "";
}

export async function api<T = Record<string, unknown>>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token()}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  return data as T;
}

export const tasksApi = (action: string, payload: Record<string, unknown> = {}) => api<Record<string, any>>("tasks", { action, ...payload });
export const providersApi = (action: string, provider: string, payload: Record<string, unknown> = {}) =>
  api<Record<string, any>>("providers", { action, provider, ...payload });

export const freeModelsApi = () => api<import("./types").FreeModelList>("freemodels", {});

export type ChatEvent =
  | { type: "meta"; provider: string; providerName: string; model: string; conversationId: string }
  | { type: "delta"; text: string }
  | { type: "fallback"; from: string; reason: string }
  | { type: "done"; approxTokens?: boolean }
  | { type: "error"; message: string };

export async function streamChat(body: unknown, onEvent: (e: ChatEvent) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token()}` },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const d = await res.json().catch(() => ({}));
    throw new Error((d as { error?: string }).error || `Chat failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const parts = buf.split("\n\n");
    buf = parts.pop() ?? "";
    for (const p of parts) {
      const line = p.split("\n").find((l) => l.startsWith("data:"));
      if (!line) continue;
      try { onEvent(JSON.parse(line.slice(5))); } catch { /* ignore */ }
    }
  }
}
