/** Data from github.com/ClawLabsAI/free-ai-models (MIT): a daily-updated, ranked list of free LLM APIs. We only READ its public data file. */
export const FREE_MODELS_URL = "https://raw.githubusercontent.com/ClawLabsAI/free-ai-models/main/data/models.json";

export interface FreeModel {
  id: string; name: string; provider: string; rank: number; score: number;
  context: number | null; maxOutput: number | null; tools: boolean; vision: boolean;
  dataUse: "no-training" | "may-train" | "unknown"; retentionDays: number | null;
  rateLimit: string | null; health: string | null; servedBy: string[]; source: string | null;
}
export interface FreeModelList { updatedAt: string | null; total: number; models: FreeModel[] }

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The file comes from a third party, so keep only the fields we show, cap lengths and drop anything odd. */
export function sanitizeFreeModels(raw: unknown): FreeModelList {
  const r = (raw ?? {}) as { updated_at?: unknown; models?: unknown };
  const rows = Array.isArray(r.models) ? r.models : [];
  const models: FreeModel[] = [];
  for (const x of rows.slice(0, 200)) {
    const m = x as Record<string, unknown>;
    const id = str(m.id, 200);
    if (!id || /[\s"'<>]/.test(id)) continue;                // the id is later used as a model name: no spaces or quotes
    if ((m.kind ?? "chat") !== "chat" || m.excluded) continue;
    const du = m.data_use === "no-training" ? "no-training" : m.data_use === "may-train" || m.data_use === "trains" ? "may-train" : "unknown";
    const src = str(m.source, 300);
    models.push({
      id, name: str(m.name, 120) ?? id, provider: str(m.provider, 60) ?? "",
      rank: num(m.rank) ?? 999, score: num(m.score) ?? 0,
      context: num(m.context_window), maxOutput: num(m.max_output),
      tools: m.supports_tools === true,
      vision: Array.isArray(m.modalities) && m.modalities.includes("image"),
      dataUse: du, retentionDays: num(m.retention), rateLimit: str(m.rate_limit, 80), health: str(m.health, 20),
      servedBy: Array.isArray(m.served_by) ? m.served_by.filter((s): s is string => typeof s === "string").slice(0, 5).map((s) => s.slice(0, 40)) : [],
      source: src && src.startsWith("https://") ? src : null,
    });
  }
  models.sort((a, b) => a.rank - b.rank);
  return { updatedAt: str(r.updated_at, 40), total: models.length, models: models.slice(0, 60) };
}

let cache: { at: number; data: FreeModelList } | null = null;
export const FRESH_MS = 60 * 60_000;

export async function loadFreeModels(fetcher: typeof fetch = fetch, now = Date.now()): Promise<FreeModelList & { stale?: boolean }> {
  if (cache && now - cache.at < FRESH_MS) return cache.data;
  try {
    const res = await fetcher(FREE_MODELS_URL, { signal: AbortSignal.timeout(10_000), headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const text = await res.text();
    if (text.length > 2_000_000) throw new Error("The list is unexpectedly large.");
    cache = { at: now, data: sanitizeFreeModels(JSON.parse(text)) };
    return cache.data;
  } catch (e) {
    if (cache) return { ...cache.data, stale: true };        // better an old list than none
    throw e;
  }
}
export const _resetFreeModelsCache = () => { cache = null; };
