import type { Config } from "@netlify/functions";
import { randomBytes } from "node:crypto";
import { handle, json, readJson, rateLimit, HttpError } from "./_lib/http.js";
import { requireUser } from "./_lib/supabase.js";
import { decrypt } from "./_lib/crypto.js";
import { SERVICES, authUrl, missingConfig, redirectUri, type Service } from "./_lib/oauth.js";

interface Body { action?: string; service?: string; allowWrite?: boolean }

export default handle(async (req) => {
  const { user, db } = await requireUser(req);
  rateLimit(`conn:${user.id}`, 30, 60_000);
  const body = await readJson<Body>(req, 5_000);
  if (body.action === "info") {
    // Shows the exact addresses that must be registered in Google Cloud / Meta ("redirect_uri_mismatch" fix).
    const safe = (f: () => string) => { try { return f(); } catch { return ""; } };
    return json(200, {
      google: { gmail: safe(() => redirectUri("gmail")), youtube: safe(() => redirectUri("youtube")), configured: !missingConfig("gmail") },
      instagram: { redirect: safe(() => redirectUri("instagram")), configured: !missingConfig("instagram") },
    });
  }
  const service = body.service as Service;
  if (!SERVICES.includes(service)) throw new HttpError(400, "Unknown service.");

  switch (body.action) {
    case "start": {
      const problem = missingConfig(service);
      if (problem) throw new HttpError(400, problem);
      await db.from("oauth_states").delete().lt("expires_at", new Date().toISOString());
      const state = randomBytes(24).toString("hex");
      const { error } = await db.from("oauth_states").insert({ state, user_id: user.id, service });
      if (error) throw new HttpError(500, "Could not start the connection.");
      return json(200, { url: authUrl(service, state) });
    }

    case "update": {
      if (typeof body.allowWrite !== "boolean") throw new HttpError(400, "Missing allowWrite.");
      const { data, error } = await db.from("connected_accounts").update({ allow_write: body.allowWrite })
        .eq("user_id", user.id).eq("service", service).select("id");
      if (error || !data?.length) throw new HttpError(404, "Connect this account first.");
      await db.from("account_actions").insert({ user_id: user.id, service, action: "permission", is_write: false, status: "ok",
        summary: body.allowWrite ? "You allowed the agent to request write actions (each still needs your approval)." : "You turned write actions off." });
      return json(200, { ok: true });
    }

    case "disconnect": {
      // Best effort: ask Google to revoke the token so access really ends.
      if (service !== "instagram") {
        const { data: cred } = await db.from("account_credentials").select("ciphertext").eq("user_id", user.id).eq("service", service).maybeSingle();
        if (cred) {
          try {
            const t = JSON.parse(decrypt(cred.ciphertext)) as { refresh_token?: string };
            if (t.refresh_token) await fetch("https://oauth2.googleapis.com/revoke", {
              method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: new URLSearchParams({ token: t.refresh_token }), signal: AbortSignal.timeout(10_000),
            });
          } catch { /* revocation is best effort */ }
        }
      }
      await db.from("account_credentials").delete().eq("user_id", user.id).eq("service", service);
      await db.from("connected_accounts").delete().eq("user_id", user.id).eq("service", service);
      await db.from("account_actions").insert({ user_id: user.id, service, action: "disconnect", is_write: false, status: "ok", summary: "Account disconnected and tokens deleted." });
      return json(200, { ok: true });
    }

    default:
      throw new HttpError(400, "Unknown action.");
  }
});

export const config: Config = { path: "/api/connections" };
