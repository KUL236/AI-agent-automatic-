import type { Config } from "@netlify/functions";
import { adminClient } from "./_lib/supabase.js";
import { encrypt } from "./_lib/crypto.js";
import { env } from "./_lib/env.js";
import { SCOPES, SERVICES, finishGoogle, finishInstagram, providerOf, siteUrl, type Service } from "./_lib/oauth.js";

function back(params: Record<string, string>): Response {
  let base: string;
  try { base = siteUrl(); } catch { base = ""; }
  return new Response(null, { status: 302, headers: { Location: `${base}/connections?${new URLSearchParams(params)}`, "Cache-Control": "no-store" } });
}

/** GET /api/oauth/google and /api/oauth/instagram: the browser lands here after the provider's consent screen. */
export default async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const provider = url.pathname.endsWith("/instagram") ? "instagram" : "google";
  const providerError = url.searchParams.get("error");
  if (providerError) return back({ error: url.searchParams.get("error_description")?.slice(0, 120) || "Permission was not granted." });

  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  if (!code || !/^[a-f0-9]{48}$/.test(state)) return back({ error: "Invalid sign-in response. Please try again." });

  const db = adminClient();
  const { data: st } = await db.from("oauth_states").select("*").eq("state", state).maybeSingle();
  if (st) await db.from("oauth_states").delete().eq("state", state); // one-time use
  if (!st || new Date(st.expires_at).getTime() < Date.now() || !SERVICES.includes(st.service) || providerOf(st.service as Service) !== provider) {
    return back({ error: "This sign-in link expired or was already used. Please start again." });
  }
  const service = st.service as Service;
  const userId = st.user_id as string;

  try {
    let label: string, externalId: string, scopes: string[], secret: Record<string, string>, expires: string | null = null;
    if (service === "instagram") {
      const r = await finishInstagram(code);
      label = r.label; externalId = r.externalId; scopes = r.scopes.length ? r.scopes : SCOPES.instagram;
      secret = { access_token: r.accessToken }; expires = r.expiresAt;
    } else {
      const r = await finishGoogle(service, code);
      label = r.label; externalId = r.externalId; scopes = r.scopes; secret = {
        refresh_token: r.refreshToken,
        // Saved (encrypted) so the worker can renew the login without separate GitHub secrets.
        client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"),
      };
    }
    await db.from("account_credentials").upsert({ user_id: userId, service, ciphertext: encrypt(JSON.stringify(secret)) }, { onConflict: "user_id,service" });
    const { data: existing } = await db.from("connected_accounts").select("allow_write").eq("user_id", userId).eq("service", service).maybeSingle();
    await db.from("connected_accounts").upsert({
      user_id: userId, service, account_label: label, external_id: externalId, scopes, status: "active", last_error: null,
      token_expires_at: expires, allow_write: existing?.allow_write ?? true,
    }, { onConflict: "user_id,service" });
    await db.from("account_actions").insert({ user_id: userId, service, action: "connect", is_write: false, status: "ok", summary: `Connected ${label}. Write actions are ${existing?.allow_write ?? true ? "on (each send/upload still needs your approval)" : "off"}.` });
    return back({ connected: service });
  } catch (e) {
    console.error("OAuth callback failed:", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    return back({ error: e instanceof Error ? e.message.slice(0, 160) : "Could not connect the account." });
  }
};

export const config: Config = { path: ["/api/oauth/google", "/api/oauth/instagram"] };
