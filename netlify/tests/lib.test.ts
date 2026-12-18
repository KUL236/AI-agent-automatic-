import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { decrypt, encrypt } from "../functions/_lib/crypto";
import { HttpError, rateLimit, redact } from "../functions/_lib/http";
import { SCOPES, authUrl, missingConfig } from "../functions/_lib/oauth";
import { PROVIDERS, baseUrl, getProvider, pickModel } from "../functions/_lib/providers";

beforeEach(() => { process.env.ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64"); process.env.SITE_URL = "https://site.test"; });

describe("crypto", () => {
  it("round-trips and uses a fresh IV each time", () => {
    const a = encrypt("gsk_secret_key"), b = encrypt("gsk_secret_key");
    expect(a).not.toBe(b); expect(decrypt(a)).toBe("gsk_secret_key"); expect(a).not.toContain("gsk_secret");
  });
  it("detects tampering and a wrong key", () => {
    const c = Buffer.from(encrypt("hello"), "base64"); c[c.length - 1] ^= 1;
    expect(() => decrypt(c.toString("base64"))).toThrow();
    const good = encrypt("hello");
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64"); delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect(() => decrypt(good)).toThrow();
  });
  it("still decrypts with the service-role fallback key", () => {
    delete process.env.ENCRYPTION_KEY; process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-xyz";
    expect(decrypt(encrypt("legacy"))).toBe("legacy");
  });
});

describe("http helpers", () => {
  it("hides secrets in error text", () => {
    const t = redact("failed with key sk-abcdefghijklmnopqrst and Bearer abcdefghijklmnop for gsk_1234567890abcdefgh", ["mysecretvalue"]);
    expect(t).not.toMatch(/sk-abcdef|abcdefghijklmnop|gsk_1234/);
    expect(redact("token mysecretvalue here", ["mysecretvalue"])).not.toContain("mysecretvalue");
  });
  it("rate limits per key", () => {
    for (let i = 0; i < 3; i++) rateLimit("k-unit", 3, 60_000);
    expect(() => rateLimit("k-unit", 3, 60_000)).toThrow(HttpError);
    expect(() => rateLimit("other-key", 3, 60_000)).not.toThrow();
  });
});

describe("oauth config", () => {
  it("never requests mailbox-wide, delete or message scopes", () => {
    const all = Object.values(SCOPES).flat().join(" ");
    expect(all).not.toContain("https://mail.google.com/");
    expect(all).not.toMatch(/gmail\.modify|gmail\.settings|youtube\.channel-memberships|manage_messages/);
    expect(SCOPES.youtube).not.toContain("https://www.googleapis.com/auth/youtube");
  });
  it("reports missing config and builds URLs", () => {
    delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET;
    expect(missingConfig("gmail")).toContain("GOOGLE_CLIENT_ID");
    process.env.GOOGLE_CLIENT_ID = "id"; process.env.GOOGLE_CLIENT_SECRET = "s";
    expect(missingConfig("gmail")).toBeNull();
    expect(authUrl("youtube", "st")).toContain("state=st");
  });
});

describe("providers", () => {
  it("validates the Cloudflare account id and picks models by task", () => {
    const cf = getProvider("cloudflare");
    expect(() => baseUrl(cf, { accountId: "bad" })).toThrow();
    expect(baseUrl(cf, { accountId: "a".repeat(32) })).toContain("a".repeat(32));
    const g = getProvider("groq");
    expect(pickModel(g, { models: { coding: "custom-model" } }, "coding")).toBe("custom-model");
    expect(pickModel(g, {}, "general")).toBeTruthy();
  });
  it("registry, database constraint and worker adapters list the same providers", () => {
    const ids = PROVIDERS.map((p) => p.id).sort();
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of PROVIDERS) expect(p.models.length).toBeGreaterThan(0);
    const sql = readFileSync("supabase/migrations/20261210000000_connected_accounts.sql", "utf8");
    const listed = (sql.match(/check \(provider in\s*\(([^)]*)\)/)?.[1] ?? "").match(/'([a-z]+)'/g)!.map((s) => s.replace(/'/g, "")).sort();
    expect(listed).toEqual(ids);
    const py = readFileSync("worker/agent/providers.py", "utf8");
    for (const id of ids) expect(py).toContain(`id = "${id}"`);
  });
});
