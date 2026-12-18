import { env } from "./env.js";
import { HttpError } from "./http.js";

export type Service = "gmail" | "youtube" | "instagram";
export const SERVICES: Service[] = ["gmail", "youtube", "instagram"];

/** Public address of the site, used for the OAuth redirect URLs (Netlify sets URL automatically). */
export function siteUrl(): string {
  const u = env("SITE_URL", false) || env("URL", false);
  if (!u) throw new HttpError(500, "Set SITE_URL in Netlify (your site address, e.g. https://your-site.netlify.app).");
  return u.replace(/\/+$/, "");
}

/**
 * Redirect URL sent to the provider. It must match an "Authorized redirect URI" in Google Cloud exactly.
 * GMAIL_REDIRECT_URI / YOUTUBE_REDIRECT_URI / GOOGLE_REDIRECT_URI override the default /api/oauth/google.
 */
export function redirectUri(target: "google" | "instagram" | Service): string {
  if (target === "gmail" || target === "youtube") {
    const own = env(target === "gmail" ? "GMAIL_REDIRECT_URI" : "YOUTUBE_REDIRECT_URI", false) || env("GOOGLE_REDIRECT_URI", false);
    if (own) return own.replace(/\s+/g, "");
    target = "google";
  }
  return `${siteUrl()}/api/oauth/${target}`;
}
export const providerOf = (s: Service): "google" | "instagram" => (s === "instagram" ? "instagram" : "google");

/** Least-privilege scopes. Nothing here can delete mail or videos, or read direct messages. */
export const SCOPES: Record<Service, string[]> = {
  gmail: ["openid", "email", "https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose"],
  youtube: [
    "openid", "email",
    "https://www.googleapis.com/auth/youtube.readonly",
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube.force-ssl",
  ],
  instagram: ["instagram_business_basic", "instagram_business_content_publish", "instagram_business_manage_comments"],
};

export function missingConfig(service: Service): string | null {
  if (service === "instagram") {
    return env("INSTAGRAM_APP_ID", false) && env("INSTAGRAM_APP_SECRET", false)
      ? null : "Instagram is not set up on the server yet: add INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET in Netlify (see README, Connected accounts).";
  }
  return env("GOOGLE_CLIENT_ID", false) && env("GOOGLE_CLIENT_SECRET", false)
    ? null : "Google is not set up on the server yet: add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Netlify (see README, Connected accounts).";
}

export function authUrl(service: Service, state: string): string {
  if (service === "instagram") {
    const p = new URLSearchParams({
      client_id: env("INSTAGRAM_APP_ID"), redirect_uri: redirectUri("instagram"), response_type: "code",
      scope: SCOPES.instagram.join(","), state, force_reauth: "true",
    });
    return `https://www.instagram.com/oauth/authorize?${p}`;
  }
  const p = new URLSearchParams({
    client_id: env("GOOGLE_CLIENT_ID"), redirect_uri: redirectUri(service), response_type: "code",
    scope: SCOPES[service].join(" "), access_type: "offline", prompt: "consent select_account",
    include_granted_scopes: "false", state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

async function jsonOrThrow(res: Response, what: string) {
  const text = await res.text();
  let data: Record<string, any> = {};
  try { data = JSON.parse(text); } catch { /* not json */ }
  if (!res.ok) {
    const msg = data.error_description || data.error_message || data.error?.message || (typeof data.error === "string" ? data.error : "") || `HTTP ${res.status}`;
    throw new Error(`${what} failed: ${String(msg).slice(0, 200)}`);
  }
  return data;
}

/** Turns Google's "API has not been used / is disabled" answer into an instruction the person can follow. */
async function apiSwitchedOff(res: Response, api: string, library: string): Promise<void> {
  if (res.ok || res.status !== 403) return;
  const text = (await res.clone().text().catch(() => "")).toLowerCase();
  if (text.includes("has not been used") || text.includes("service_disabled") || text.includes("accessnotconfigured") || text.includes("is disabled")) {
    throw new Error(`${api} is not switched on in your Google Cloud project. Open Google Cloud Console > APIs & Services > Library > search "${library}" > Enable, wait 1 minute, then Connect again.`);
  }
}

export interface GoogleResult { refreshToken: string; scopes: string[]; email: string; label: string; externalId: string }

export async function finishGoogle(service: "gmail" | "youtube", code: string): Promise<GoogleResult> {
  const tok = await jsonOrThrow(await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code, client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"),
      redirect_uri: redirectUri(service), grant_type: "authorization_code",
    }),
    signal: AbortSignal.timeout(20_000),
  }), "Google sign-in");
  if (!tok.refresh_token) throw new Error("Google did not return a long-term token. Remove this app at myaccount.google.com/permissions and connect again.");
  const scopes = String(tok.scope ?? "").split(" ").filter(Boolean);
  // Google lets people untick single boxes on the consent screen. Every permission below is needed (reading AND drafting/uploading).
  const need = service === "gmail" ? ["gmail.readonly", "gmail.compose"] : ["youtube.readonly", "youtube.upload"];
  const missing = need.filter((n) => !scopes.some((s) => s.endsWith(n)));
  if (missing.length) throw new Error(`The required permission was not granted (not ticked: ${missing.join(", ")}). Press Connect again and tick ALL the boxes on the Google screen.`);

  const info = await jsonOrThrow(await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(15_000),
  }), "Reading your Google profile");
  let label = String(info.email ?? "Google account");
  let externalId = String(info.sub ?? "");
  if (service === "gmail") {
    // Fails here, with a clear message, instead of later inside a task when the Gmail API is not enabled.
    const g = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
      headers: { Authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(15_000),
    });
    await apiSwitchedOff(g, "The Gmail API", "Gmail API");
  }
  if (service === "youtube") {
    const ch = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
      headers: { Authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(15_000),
    });
    await apiSwitchedOff(ch, "The YouTube Data API v3", "YouTube Data API v3");
    const j = (await ch.json().catch(() => ({}))) as { items?: { id: string; snippet?: { title?: string } }[] };
    const item = j.items?.[0];
    if (!item) throw new Error("This Google account has no YouTube channel. Create one on youtube.com first.");
    label = item.snippet?.title ?? label;
    externalId = item.id;
  }
  return { refreshToken: String(tok.refresh_token), scopes, email: String(info.email ?? ""), label, externalId };
}

export interface InstagramResult { accessToken: string; expiresAt: string; scopes: string[]; label: string; externalId: string; accountType: string }

export async function finishInstagram(codeRaw: string): Promise<InstagramResult> {
  const code = codeRaw.replace(/#_$/, "");
  const short = await jsonOrThrow(await fetch("https://api.instagram.com/oauth/access_token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env("INSTAGRAM_APP_ID"), client_secret: env("INSTAGRAM_APP_SECRET"),
      grant_type: "authorization_code", redirect_uri: redirectUri("instagram"), code,
    }),
    signal: AbortSignal.timeout(20_000),
  }), "Instagram sign-in");
  const first = Array.isArray(short.data) ? short.data[0] : short; // some API versions wrap the result in data[]
  const shortToken = String(first.access_token ?? "");
  if (!shortToken) throw new Error("Instagram did not return an access token.");
  const scopes = String(first.permissions ?? "").split(",").map((s: string) => s.trim()).filter(Boolean);

  const long = await jsonOrThrow(await fetch(
    `https://graph.instagram.com/access_token?${new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: env("INSTAGRAM_APP_SECRET"), access_token: shortToken })}`,
    { signal: AbortSignal.timeout(20_000) }), "Instagram long-lived token");
  const token = String(long.access_token);
  const expiresAt = new Date(Date.now() + Number(long.expires_in ?? 5_184_000) * 1000).toISOString();

  const me = await jsonOrThrow(await fetch("https://graph.instagram.com/me?fields=user_id,username,account_type", {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000),
  }), "Reading your Instagram profile");
  const accountType = String(me.account_type ?? "");
  if (accountType && !["BUSINESS", "MEDIA_CREATOR", "CREATOR"].includes(accountType.toUpperCase())) {
    throw new Error("This Instagram account is not a Business or Creator account. Switch it in Instagram settings (Account type and tools).");
  }
  return { accessToken: token, expiresAt, scopes, label: me.username ? `@${me.username}` : "Instagram account", externalId: String(me.user_id ?? first.user_id ?? ""), accountType };
}
