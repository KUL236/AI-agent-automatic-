import { describe, it, expect, beforeEach } from "vitest";
import { sanitizeFreeModels, loadFreeModels, _resetFreeModelsCache, FREE_MODELS_URL } from "../functions/_lib/freemodels";

const row = (o: Record<string, unknown>) => ({ id: "google/gemma-4-31b-it:free", name: "Gemma", provider: "Google", kind: "chat", rank: 1, score: 42.3, context_window: 262144, supports_tools: true, modalities: ["image", "text"], data_use: "no-training", retention: 55, source: "https://openrouter.ai/x", ...o });

describe("free-ai-models data", () => {
  beforeEach(() => _resetFreeModelsCache());

  it("keeps only what we show and maps the data policy", () => {
    const r = sanitizeFreeModels({ updated_at: "2026-12-17T10:00:00Z", models: [row({}), row({ id: "b/b:free", rank: 2, data_use: "may-train", evil: "<script>" })] });
    expect(r.models).toHaveLength(2);
    expect(r.models[0]).toMatchObject({ id: "google/gemma-4-31b-it:free", dataUse: "no-training", vision: true, tools: true, context: 262144 });
    expect(r.models[1].dataUse).toBe("may-train");
    expect(JSON.stringify(r)).not.toContain("evil");
  });
  it("drops ids with spaces or quotes, non-chat rows, excluded rows and non-https links", () => {
    const r = sanitizeFreeModels({ models: [row({ id: "a b" }), row({ id: 'x"y' }), row({ id: "img/m", kind: "image" }), row({ id: "ex/m", excluded: "old" }), row({ id: "ok/m", source: "javascript:alert(1)" })] });
    expect(r.models.map((m) => m.id)).toEqual(["ok/m"]);
    expect(r.models[0].source).toBeNull();
  });
  it("survives garbage", () => {
    expect(sanitizeFreeModels(null).models).toEqual([]);
    expect(sanitizeFreeModels({ models: "no" }).models).toEqual([]);
  });
  it("sorts by rank, caches for an hour, and serves the old copy when GitHub fails", async () => {
    let calls = 0; let fail = false;
    const f = (async (url: string) => {
      calls++; expect(url).toBe(FREE_MODELS_URL);
      if (fail) return new Response("no", { status: 500 });
      return new Response(JSON.stringify({ models: [row({ id: "b/b", rank: 2 }), row({ id: "a/a", rank: 1 })] }), { status: 200 });
    }) as unknown as typeof fetch;
    const a = await loadFreeModels(f, 1_000);
    expect(a.models.map((m) => m.id)).toEqual(["a/a", "b/b"]);
    await loadFreeModels(f, 2_000); expect(calls).toBe(1);
    fail = true;
    const old = await loadFreeModels(f, 1_000 + 2 * 3_600_000);
    expect(old.stale).toBe(true); expect(old.models).toHaveLength(2);
  });
  it("throws when there is no old copy and GitHub fails", async () => {
    const f = (async () => new Response("no", { status: 503 })) as unknown as typeof fetch;
    await expect(loadFreeModels(f)).rejects.toThrow();
  });
});
