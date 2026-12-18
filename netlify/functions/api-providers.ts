import type { Config } from "@netlify/functions";
import { handle, json, readJson, rateLimit, redact, HttpError } from "./_lib/http.js";
import { requireUser } from "./_lib/supabase.js";
import { encrypt, decrypt } from "./_lib/crypto.js";
import { randomBytes } from "node:crypto";
import {
  getProvider, pickModel, completeText, listModels, ProviderError, TASK_TYPES,
  customDef, isCustomId, validateBaseUrl, cleanModelList, MAX_CUSTOM,
  type ProviderSettings, type TaskType,
} from "./_lib/providers.js";
import { recordUsage } from "./_lib/llm.js";
import { env, providerEnvKey } from "./_lib/env.js";

interface Body {
  action?: string;
  provider?: string;
  apiKey?: string;
  enabled?: boolean;
  priority?: number;
  settings?: ProviderSettings;
  model?: string;
  name?: string;
  baseUrl?: string;
  models?: string[] | string;
}

function cleanSettings(input: ProviderSettings | undefined, current: ProviderSettings = {}): ProviderSettings {
  const next: ProviderSettings = { ...current };
  if (!input) return next;
  if (input.accountId !== undefined) {
    if (input.accountId && !/^[a-f0-9]{32}$/i.test(input.accountId)) {
      throw new HttpError(400, "Account ID must be 32 hexadecimal characters.");
    }
    next.accountId = input.accountId || undefined;
  }
  if (input.models) {
    next.models = { ...(current.models ?? {}) };
    for (const t of TASK_TYPES) {
      const v = input.models[t as TaskType];
      if (v === undefined) continue;
      if (v.length > 200 || /[\s"'<>]/.test(v)) throw new HttpError(400, "Model names cannot contain spaces or quotes.");
      if (v) next.models[t as TaskType] = v;
      else delete next.models[t as TaskType];
    }
  }
  return next;
}

export default handle(async (req) => {
  rateLimit(req.headers.get("x-nf-client-connection-ip") ?? "anon", 60, 60_000);
  const { user, db } = await requireUser(req);
  const body = await readJson<Body>(req, 20_000);
  const uid = user.id;

  // ---- custom providers: any OpenAI-compatible endpoint the user adds (no fixed list)
  if (body.action === "create_custom") {
    rateLimit(`custom:${uid}`, 20, 60_000);
    const name = String(body.name ?? "").trim();
    if (name.length < 2 || name.length > 40 || /[<>]/.test(name)) throw new HttpError(400, "Give the provider a short name (2 to 40 characters).");
    const url = validateBaseUrl(String(body.baseUrl ?? ""));
    const models = cleanModelList(body.models);
    const key = (body.apiKey ?? "").trim();
    if (key.length < 3 || key.length > 600 || /\s/.test(key)) throw new HttpError(400, "That does not look like a valid API key (no spaces).");
    const { data: mine } = await db.from("model_providers").select("provider").eq("user_id", uid).like("provider", "custom\\_%");
    if ((mine ?? []).length >= MAX_CUSTOM) throw new HttpError(400, `You can add up to ${MAX_CUSTOM} custom providers. Remove one first.`);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 12) || "model";
    const id = `custom_${slug}${randomBytes(2).toString("hex")}`;
    const { error: e1 } = await db.from("provider_credentials")
      .upsert({ user_id: uid, provider: id, ciphertext: encrypt(key) }, { onConflict: "user_id,provider" });
    if (e1) throw new HttpError(500, "Could not store the key.");
    const { error: e2 } = await db.from("model_providers").upsert({
      user_id: uid, provider: id, key_hint: `…${key.slice(-4)}`, status: "untested", enabled: true, priority: 100,
      settings: { custom: { name, baseUrl: url, models }, models: { general: models[0] } },
    }, { onConflict: "user_id,provider" });
    if (e2) {
      console.error("create_custom failed:", e2.message);
      throw new HttpError(500, "Could not save the provider. Run the newest SQL file (20261214000000_custom_providers.sql) in Supabase.");
    }
    return json(200, { ok: true, provider: id });
  }

  const providerId = String(body.provider ?? "");
  const { data: existing } = await db.from("model_providers").select("*")
    .eq("user_id", uid).eq("provider", providerId).maybeSingle();
  const def = isCustomId(providerId) ? customDef(providerId, existing?.settings as ProviderSettings) : getProvider(providerId);
  const currentSettings = (existing?.settings ?? {}) as ProviderSettings;

  switch (body.action) {
    case "save": {
      const key = (body.apiKey ?? "").trim();
      if (key.length < 8 || key.length > 600 || /\s/.test(key)) {
        throw new HttpError(400, "That does not look like a valid API key (8 to 600 characters, no spaces).");
      }
      const settings = cleanSettings(body.settings, currentSettings);
      const { error: e1 } = await db.from("provider_credentials")
        .upsert({ user_id: uid, provider: def.id, ciphertext: encrypt(key) }, { onConflict: "user_id,provider" });
      if (e1) throw new HttpError(500, "Could not store the key.");
      const { error: e2 } = await db.from("model_providers").upsert({
        user_id: uid, provider: def.id, key_hint: `…${key.slice(-4)}`, status: "untested",
        last_error: null, last_tested_at: null, enabled: existing?.enabled ?? true,
        priority: existing?.priority ?? 100, settings,
      }, { onConflict: "user_id,provider" });
      if (e2) throw new HttpError(500, "Could not save provider settings.");
      return json(200, { ok: true });
    }

    case "edit_custom": {
      if (!isCustomId(def.id)) throw new HttpError(400, "Only custom providers can be edited this way.");
      const name = String(body.name ?? currentSettings.custom!.name).trim();
      if (name.length < 2 || name.length > 40 || /[<>]/.test(name)) throw new HttpError(400, "Give the provider a short name (2 to 40 characters).");
      const url = body.baseUrl !== undefined ? validateBaseUrl(body.baseUrl) : currentSettings.custom!.baseUrl;
      const models = body.models !== undefined ? cleanModelList(body.models) : currentSettings.custom!.models;
      const next: ProviderSettings = { ...currentSettings, custom: { name, baseUrl: url, models } };
      const chosen = { ...(next.models ?? {}) };
      for (const t of Object.keys(chosen) as TaskType[]) if (!models.includes(chosen[t]!)) delete chosen[t];   // dropped models can no longer be selected
      next.models = chosen;
      const patch: Record<string, unknown> = { settings: next, status: "untested", last_error: null };
      const key = (body.apiKey ?? "").trim();
      if (key) {
        if (key.length < 3 || key.length > 600 || /\s/.test(key)) throw new HttpError(400, "That does not look like a valid API key (no spaces).");
        const { error } = await db.from("provider_credentials").upsert({ user_id: uid, provider: def.id, ciphertext: encrypt(key) }, { onConflict: "user_id,provider" });
        if (error) throw new HttpError(500, "Could not store the key.");
        patch.key_hint = `…${key.slice(-4)}`;
      }
      const { error } = await db.from("model_providers").update(patch).eq("user_id", uid).eq("provider", def.id);
      if (error) throw new HttpError(500, "Could not update the provider.");
      return json(200, { ok: true });
    }

    case "delete_custom": {
      if (!isCustomId(def.id)) throw new HttpError(400, "Only custom providers can be deleted.");
      await db.from("provider_credentials").delete().eq("user_id", uid).eq("provider", def.id);
      await db.from("model_providers").delete().eq("user_id", uid).eq("provider", def.id);
      return json(200, { ok: true });
    }

    case "remove": {
      await db.from("provider_credentials").delete().eq("user_id", uid).eq("provider", def.id);
      await db.from("model_providers").update({
        key_hint: null, status: "untested", last_error: null, last_tested_at: null,
      }).eq("user_id", uid).eq("provider", def.id);
      return json(200, { ok: true });
    }

    case "update": {
      const patch: Record<string, unknown> = {};
      if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
      if (typeof body.priority === "number") patch.priority = Math.max(1, Math.min(1000, Math.round(body.priority)));
      if (body.settings) patch.settings = cleanSettings(body.settings, currentSettings);
      const { error } = await db.from("model_providers").upsert(
        { user_id: uid, provider: def.id, ...patch }, { onConflict: "user_id,provider" });
      if (error) throw new HttpError(500, "Could not update provider.");
      return json(200, { ok: true });
    }

    case "test":
    case "models": {
      rateLimit(`test:${uid}`, 20, 60_000);
      const { data: cred } = await db.from("provider_credentials").select("ciphertext")
        .eq("user_id", uid).eq("provider", def.id).maybeSingle();
      let key = "";
      if (cred) {
        try { key = decrypt(cred.ciphertext); } catch { key = ""; }
      }
      if (!key) key = providerEnvKey(def.id);
      if (!key) throw new HttpError(400, "Save an API key for this provider first.");
      if (def.id === "cloudflare" && !currentSettings.accountId && env("CLOUDFLARE_ACCOUNT_ID", false)) {
        currentSettings.accountId = env("CLOUDFLARE_ACCOUNT_ID", false);
      }

      if (body.action === "models") {
        try {
          return json(200, { ok: true, models: await listModels(def, key, currentSettings) });
        } catch (e) {
          const msg = e instanceof ProviderError ? e.message : "Could not load models.";
          return json(200, { ok: false, error: redact(msg, [key]), models: def.models.map((m) => m.id) });
        }
      }

      const model = body.model || pickModel(def, currentSettings, "general");
      const started = Date.now();
      try {
        const out = await completeText({
          def, key, settings: currentSettings, model,
          messages: [{ role: "user", content: "Reply with the single word: ok" }],
          maxTokens: 16, timeoutMs: 25_000,
        });
        const latencyMs = Date.now() - started;
        await db.from("model_providers").update({
          status: "connected", last_error: null, last_tested_at: new Date().toISOString(),
        }).eq("user_id", uid).eq("provider", def.id);
        await recordUsage(db, { userId: uid, provider: def.id, model, success: true, latencyMs,
          tokensIn: out.tokensIn, tokensOut: out.tokensOut });
        return json(200, { ok: true, latencyMs, model, reply: out.text.slice(0, 40) });
      } catch (e) {
        const err = e instanceof ProviderError ? e : new ProviderError(0, "Test failed");
        const message = redact(err.message, [key]);
        await db.from("model_providers").update({
          status: err.status === 429 ? "rate_limited" : "failed",
          last_error: message, last_tested_at: new Date().toISOString(),
        }).eq("user_id", uid).eq("provider", def.id);
        await recordUsage(db, { userId: uid, provider: def.id, model, success: false, latencyMs: Date.now() - started });
        return json(200, { ok: false, status: err.status, error: message, model });
      }
    }

    default:
      throw new HttpError(400, "Unknown action.");
  }
});

export const config: Config = { path: "/api/providers" };
