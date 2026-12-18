import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fakeDb";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../functions/_lib/supabase.js", () => ({
  requireUser: async () => ({ user: { id: "u1" }, db: h.db }),
  adminClient: () => h.db,
}));

import providers from "../functions/api-providers";
import { routeCandidates } from "../functions/_lib/llm";
import { decrypt } from "../functions/_lib/crypto";
import { validateBaseUrl, cleanModelList, customDef } from "../functions/_lib/providers";

const post = (body: unknown) =>
  providers(new Request("http://site.test/api/providers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
const j = async (r: Response): Promise<{ status: number } & Record<string, any>> => ({ status: r.status, ...((await r.json()) as Record<string, any>) });
let db: FakeDb;

beforeEach(() => {
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  db = new FakeDb(); h.db = db;
});
afterEach(() => vi.unstubAllGlobals());

const CREATE = { action: "create_custom", name: "My DeepSeek", baseUrl: "https://api.deepseek.com/v1/", models: "deepseek-chat, deepseek-reasoner", apiKey: "sk-deepseek-123456" };

describe("custom provider helpers", () => {
  it("accepts public https addresses and tidies them", () => {
    expect(validateBaseUrl("https://api.together.xyz/v1/")).toBe("https://api.together.xyz/v1");
    expect(validateBaseUrl("https://api.openai.com/v1/chat/completions")).toBe("https://api.openai.com/v1");
    expect(validateBaseUrl("https://example.com/")).toBe("https://example.com");
  });
  it.each([
    "http://api.example.com/v1", "https://localhost/v1", "https://127.0.0.1/v1", "https://10.0.0.5/v1", "https://192.168.1.2/v1",
    "https://172.20.1.1/v1", "https://169.254.169.254/latest", "https://[::1]/v1", "https://intranet/v1", "https://svc.internal/v1",
    "https://user:pw@api.example.com/v1", "https://api.example.com/v1?key=1", "not a url", "",
  ])("rejects %s", (u) => { expect(() => validateBaseUrl(u)).toThrow(); });
  it("cleans model lists", () => {
    expect(cleanModelList("a, b\nc, a")).toEqual(["a", "b", "c"]);
    expect(() => cleanModelList("")).toThrow();
    expect(() => cleanModelList("bad model")).toThrow();
  });
});

describe("api-providers custom flow", () => {
  it("creates a custom provider: key encrypted, definition stored, id is custom_*", async () => {
    const r = await j(await post(CREATE));
    expect(r.status).toBe(200); expect(r.provider).toMatch(/^custom_[a-z0-9]{3,24}$/);
    const cred = db.rows("provider_credentials")[0];
    expect(cred.ciphertext).not.toContain("sk-deepseek"); expect(decrypt(cred.ciphertext)).toBe("sk-deepseek-123456");
    const row = db.rows("model_providers")[0];
    expect(row).toMatchObject({ key_hint: "…3456", enabled: true });
    expect(row.settings.custom).toEqual({ name: "My DeepSeek", baseUrl: "https://api.deepseek.com/v1", models: ["deepseek-chat", "deepseek-reasoner"] });
  });
  it("refuses private addresses, bad names, empty models and short keys", async () => {
    for (const bad of [{ baseUrl: "http://x.com/v1" }, { baseUrl: "https://localhost/v1" }, { name: "<b>" }, { models: "" }, { apiKey: "x" }]) {
      expect((await j(await post({ ...CREATE, ...bad }))).status).toBe(400);
    }
    expect(db.rows("model_providers")).toHaveLength(0);
  });
  it("limits how many custom providers one user can add", async () => {
    for (let i = 0; i < 10; i++) db.seed("model_providers", { user_id: "u1", provider: `custom_seed${i}abc`, enabled: true, settings: {} });
    const r = await j(await post(CREATE));
    expect(r.status).toBe(400); expect(r.error).toContain("up to 10");
  });
  it("tests the connection against the custom address with the chosen model", async () => {
    const { provider } = await j(await post(CREATE));
    const f = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    const r = await j(await post({ action: "test", provider, model: "deepseek-reasoner" }));
    expect(r).toMatchObject({ status: 200, ok: true, model: "deepseek-reasoner" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.deepseek.com/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-deepseek-123456");
    expect(db.rows("model_providers")[0].status).toBe("connected");
  });
  it("edits name, address, models and key; models that were dropped are unselected", async () => {
    const { provider } = await j(await post(CREATE));
    await post({ action: "update", provider, settings: { models: { coding: "deepseek-reasoner" } } });
    const r = await j(await post({ action: "edit_custom", provider, name: "DS", baseUrl: "https://api.deepseek.com", models: ["deepseek-chat"], apiKey: "sk-new-key-9999" }));
    expect(r.status).toBe(200);
    const row = db.rows("model_providers")[0];
    expect(row.settings.custom).toEqual({ name: "DS", baseUrl: "https://api.deepseek.com", models: ["deepseek-chat"] });
    expect(row.settings.models.coding).toBeUndefined();
    expect(row).toMatchObject({ key_hint: "…9999", status: "untested" });
    expect(decrypt(db.rows("provider_credentials")[0].ciphertext)).toBe("sk-new-key-9999");
  });
  it("cannot turn a built-in provider into a custom one, and can delete only custom ones", async () => {
    expect((await j(await post({ action: "edit_custom", provider: "groq", name: "x", baseUrl: "https://a.com", models: ["m"] }))).status).toBe(400);
    expect((await j(await post({ action: "delete_custom", provider: "groq" }))).status).toBe(400);
    const { provider } = await j(await post(CREATE));
    expect((await j(await post({ action: "delete_custom", provider }))).status).toBe(200);
    expect(db.rows("model_providers")).toHaveLength(0); expect(db.rows("provider_credentials")).toHaveLength(0);
  });
  it("an unknown or forged custom id is rejected", async () => {
    expect((await j(await post({ action: "test", provider: "custom_doesnotexist" }))).status).toBe(400);
  });
});

describe("routing with custom providers", () => {
  it("a custom provider takes part in routing with its own model and can be pinned", async () => {
    const { provider } = await j(await post(CREATE));
    const c = await routeCandidates(db as never, "u1", { taskType: "general" });
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ model: "deepseek-chat" });
    expect(c[0].def.id).toBe(provider); expect(c[0].def.baseUrl).toBe("https://api.deepseek.com/v1");
    const pinned = await routeCandidates(db as never, "u1", { taskType: "coding", provider, model: "any-random-model" });
    expect(pinned[0].model).toBe("any-random-model");           // any model id may be typed, not only the listed ones
  });
  it("a disabled custom provider is skipped", async () => {
    const { provider } = await j(await post(CREATE));
    await post({ action: "update", provider, enabled: false });
    expect(await routeCandidates(db as never, "u1", { taskType: "general" })).toHaveLength(0);
  });
  it("customDef needs a valid id and definition", () => {
    expect(() => customDef("groq", { custom: { name: "x", baseUrl: "https://a.com", models: ["m"] } })).toThrow();
    expect(() => customDef("custom_abc123", {})).toThrow();
  });
});
