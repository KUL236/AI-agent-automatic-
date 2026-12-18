import type { SupabaseClient } from "@supabase/supabase-js";
import { decrypt } from "./crypto.js";
import { redact } from "./http.js";
import { env, providerEnvKey } from "./env.js";
import {
  PROVIDERS, getProvider, pickModel, ProviderError, customDef, isCustomId,
  type ProviderDef, type ProviderSettings, type TaskType,
} from "./providers.js";

export interface Candidate {
  def: ProviderDef;
  key: string;
  settings: ProviderSettings;
  model: string;
  score: number;
}

interface ProviderRow {
  provider: string;
  enabled: boolean;
  priority: number;
  status: string;
  last_tested_at: string | null;
  settings: ProviderSettings | null;
}

/**
 * Intelligent routing. Score = configured priority + health + task fit + speed/quality + measured latency.
 * An explicitly chosen provider always goes first; the rest remain as automatic fallbacks.
 */
export async function routeCandidates(
  db: SupabaseClient,
  userId: string,
  opts: { taskType: TaskType; provider?: string; model?: string },
): Promise<Candidate[]> {
  const [{ data: rows }, { data: creds }, { data: usage }] = await Promise.all([
    db.from("model_providers").select("provider,enabled,priority,status,last_tested_at,settings").eq("user_id", userId),
    db.from("provider_credentials").select("provider,ciphertext").eq("user_id", userId),
    db.from("usage_records").select("provider,latency_ms,success").eq("user_id", userId)
      .order("created_at", { ascending: false }).limit(60),
  ]);

  const credMap = new Map((creds ?? []).map((c) => [c.provider as string, c.ciphertext as string]));
  const latency = new Map<string, number[]>();
  for (const u of usage ?? []) {
    if (u.success && u.latency_ms) latency.set(u.provider, [...(latency.get(u.provider) ?? []), u.latency_ms]);
  }

  // Every provider the user configured in the app, plus any provider that has a server-side
  // key in the Netlify environment (e.g. GEMINI_API_KEY) and has not been disabled by the user.
  const rowMap = new Map(((rows ?? []) as ProviderRow[]).map((r) => [r.provider, r]));
  const out: Candidate[] = [];
  const defs: ProviderDef[] = [...PROVIDERS];
  for (const r of rowMap.values()) {
    if (!isCustomId(r.provider)) continue;
    try { defs.push(customDef(r.provider, r.settings)); } catch { /* broken custom provider: ignore */ }
  }
  for (const def of defs) {
    const row: ProviderRow = rowMap.get(def.id) ?? {
      provider: def.id, enabled: true, priority: 500, status: "untested", last_tested_at: null, settings: null,
    };
    if (!row.enabled) continue;
    const settings: ProviderSettings = { ...(row.settings ?? {}) };
    if (def.id === "cloudflare" && !settings.accountId) {
      const acct = env("CLOUDFLARE_ACCOUNT_ID", false);
      if (acct) settings.accountId = acct;
    }
    let key = "";
    const cipher = credMap.get(def.id);
    if (cipher) {
      try {
        key = decrypt(cipher);
      } catch {
        key = ""; // wrong master key or corrupt value: try the environment key instead
      }
    }
    if (!key) key = providerEnvKey(def.id);
    if (!key) continue;
    if (def.baseUrl.includes("{accountId}") && !/^[a-f0-9]{32}$/i.test(settings.accountId ?? "")) continue;
    const model = opts.provider === def.id && opts.model ? opts.model : pickModel(def, settings, opts.taskType);
    let score = -row.priority / 10;
    const recent = row.last_tested_at && Date.now() - new Date(row.last_tested_at).getTime() < 10 * 60_000;
    if (row.status === "connected") score += 5;
    if (row.status === "failed") score -= 4;
    if (row.status === "rate_limited" && recent) score -= 8;
    const m = def.models.find((x) => x.id === model);
    if (m?.strengths.includes(opts.taskType)) score += 2;
    score += (opts.taskType === "coding" || opts.taskType === "planning" ? def.quality : def.speed) * 0.5;
    const lat = latency.get(def.id);
    if (lat?.length) score -= (lat.reduce((a, b) => a + b, 0) / lat.length / 1000) * 0.3;
    if (opts.provider === def.id) score += 1000;
    out.push({ def, key, settings, model, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

export async function recordUsage(
  db: SupabaseClient,
  r: {
    userId: string; provider: string; model: string; success: boolean; latencyMs: number;
    tokensIn?: number | null; tokensOut?: number | null; taskId?: string; conversationId?: string;
  },
) {
  await db.from("usage_records").insert({
    user_id: r.userId, provider: r.provider, model: r.model, success: r.success,
    latency_ms: r.latencyMs, tokens_in: r.tokensIn ?? null, tokens_out: r.tokensOut ?? null,
    task_id: r.taskId ?? null, conversation_id: r.conversationId ?? null,
  });
}

/** Persist what we learned about a provider so the router and the dashboard stay accurate. */
export async function markProvider(db: SupabaseClient, userId: string, c: Candidate, err: ProviderError | null) {
  const patch: Record<string, unknown> = { last_tested_at: new Date().toISOString() };
  if (!err) {
    patch.status = "connected";
    patch.last_error = null;
  } else {
    patch.status = err.status === 429 ? "rate_limited" : "failed";
    patch.last_error = redact(err.message, [c.key]);
  }
  await db.from("model_providers").update(patch).eq("user_id", userId).eq("provider", c.def.id);
}

export { getProvider };
