import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fakeDb";

const h = vi.hoisted(() => ({ db: null as unknown, dispatch: vi.fn() }));
vi.mock("../functions/_lib/supabase.js", () => ({
  requireUser: async () => ({ user: { id: "u1" }, db: h.db }),
  adminClient: () => h.db,
}));
vi.mock("../functions/_lib/github.js", () => ({ dispatchWorker: (...a: unknown[]) => h.dispatch(...a) }));

import tasks from "../functions/api-tasks";
import schedules from "../functions/api-schedules";
import connections from "../functions/api-connections";
import oauth from "../functions/api-oauth";
import { decrypt } from "../functions/_lib/crypto";

const post = (fn: (r: Request) => Promise<Response>, body: unknown) =>
  fn(new Request("http://site.test/api/x", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
const j = async (r: Response): Promise<{ status: number } & Record<string, any>> => ({ status: r.status, ...((await r.json()) as Record<string, any>) });
let db: FakeDb;

beforeEach(() => {
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  process.env.SITE_URL = "https://site.test";
  process.env.GOOGLE_CLIENT_ID = "gid"; process.env.GOOGLE_CLIENT_SECRET = "gsecret";
  process.env.INSTAGRAM_APP_ID = "iid"; process.env.INSTAGRAM_APP_SECRET = "isecret";
  db = new FakeDb(); h.db = db; h.dispatch.mockReset(); h.dispatch.mockResolvedValue({ ok: true });
});

const TID = "11111111-1111-4111-8111-111111111111";
const waiting = (over: Record<string, unknown> = {}) => ({ id: TID, user_id: "u1", mode: "accounts", status: "waiting_for_approval", attempt: 1, max_attempts: 2,
  updated_at: new Date().toISOString(), checkpoint: { pending_approval: { position: 2, hash: "H1", summary: "Send an email" } }, ...over });

describe("api-tasks", () => {
  it("approves only the exact content that was shown (hash must match)", async () => {
    db.seed("tasks", waiting());
    expect(await j(await post(tasks, { action: "approve", taskId: TID, decision: "approve", payloadHash: "WRONG" }))).toMatchObject({ status: 409 });
    expect(db.rows("tasks")[0].status).toBe("waiting_for_approval");
    expect(h.dispatch).not.toHaveBeenCalled();
    expect((await j(await post(tasks, { action: "approve", taskId: TID, decision: "approve", payloadHash: "H1" }))).status).toBe(200);
    expect(db.rows("tasks")[0]).toMatchObject({ status: "queued" });
    expect(db.rows("tasks")[0].checkpoint.approval).toMatchObject({ decision: "approve", hash: "H1" });
    expect(h.dispatch).toHaveBeenCalledTimes(1);
  });
  it("rejecting needs no hash and still resumes the worker", async () => {
    db.seed("tasks", waiting());
    expect((await j(await post(tasks, { action: "approve", taskId: TID, decision: "reject" }))).status).toBe(200);
    expect(db.rows("tasks")[0].checkpoint.approval.decision).toBe("reject");
  });
  it("refuses approval when nothing is waiting, or for another user's task", async () => {
    db.seed("tasks", waiting({ status: "running" }));
    expect((await j(await post(tasks, { action: "approve", taskId: TID, decision: "approve", payloadHash: "H1" }))).status).toBe(400);
    db.t.tasks = [waiting({ user_id: "someone-else" })];
    expect((await j(await post(tasks, { action: "approve", taskId: TID, decision: "approve", payloadHash: "H1" }))).status).toBe(404);
  });
  it("will not blindly re-run a step that may already have happened", async () => {
    db.seed("tasks", waiting({ status: "failed", checkpoint: { inflight_write: { position: 2 } } }));
    const r = await j(await post(tasks, { action: "retry", taskId: TID }));
    expect(r.status).toBe(409); expect(r.error).toContain("UNCERTAIN_WRITE");
    expect(h.dispatch).not.toHaveBeenCalled();
    expect((await j(await post(tasks, { action: "retry", taskId: TID, acknowledge: true }))).status).toBe(200);
    expect(db.rows("tasks")[0].checkpoint.inflight_write).toBeUndefined();
    expect(h.dispatch).toHaveBeenCalledTimes(1);
  });
  it("cancels a task that is waiting for approval immediately", async () => {
    db.seed("tasks", waiting());
    await post(tasks, { action: "cancel", taskId: TID });
    expect(db.rows("tasks")[0]).toMatchObject({ status: "cancelled", cancel_requested: true });
  });
  it("rejects bad input", async () => {
    expect((await j(await post(tasks, { action: "create", instruction: "hi" }))).status).toBe(400);
    expect((await j(await post(tasks, { action: "wipe", confirm: "yes" }))).status).toBe(400);
    expect((await j(await post(tasks, { action: "approve", taskId: "not-a-uuid", decision: "approve" }))).status).toBe(400);
    expect((await j(await post(tasks, { action: "nope" }))).status).toBe(400);
  });
  it("create requires a saved provider key and is idempotent", async () => {
    expect((await j(await post(tasks, { action: "create", instruction: "research ai tools please" }))).status).toBe(400);
    db.seed("provider_credentials", { user_id: "u1", provider: "groq" }).seed("profiles", { id: "u1", settings: {} });
    const body = { action: "create", instruction: "research ai tools please", idempotencyKey: "abc" };
    expect((await j(await post(tasks, body))).status).toBe(200);
    expect((await j(await post(tasks, body))).duplicate).toBe(true);
    expect(db.rows("tasks")).toHaveLength(1);
  });
});

const sBody = (over: Record<string, unknown> = {}) => ({ action: "save", name: "Daily facts", prompt: "A surprising science fact each day", language: "en", seconds: 45,
  time: "18:00", timezone: "Asia/Kolkata", days: [0, 1, 2, 3, 4, 5, 6], ...over });
const connect = (service: string, allow = true) => db.seed("connected_accounts", { user_id: "u1", service, status: "active", allow_write: allow });

describe("api-schedules", () => {
  it.each([
    [{ time: "25:00" }], [{ time: "6pm" }], [{ timezone: "Mars/Base" }], [{ days: [] }], [{ days: [9] }], [{ name: "x" }], [{ prompt: "short" }],
  ])("rejects invalid input %j", async (over) => expect((await j(await post(schedules, sBody(over)))).status).toBe(400));

  it("saves a video-only schedule with a future next_run_at and no publish permission", async () => {
    const r = await j(await post(schedules, sBody()));
    expect(r.status).toBe(200);
    const s = db.rows("schedules")[0];
    expect(new Date(s.next_run_at).getTime()).toBeGreaterThan(Date.now());
    expect(s.publish_permission).toBeNull();
    expect(s.config.disclose_ai).toBe(true);
  });
  it("publishing needs a connected account, write switched on, and an explicit permission tick", async () => {
    expect((await j(await post(schedules, sBody({ youtube: true, authorize: true })))).error).toContain("Connect youtube first");
    connect("youtube", false);
    expect((await j(await post(schedules, sBody({ youtube: true, authorize: true })))).error).toContain("Allow the agent to propose writes");
    db.t.connected_accounts = []; connect("youtube", true);
    expect((await j(await post(schedules, sBody({ youtube: true })))).error).toContain("Tick the box");
    expect((await j(await post(schedules, sBody({ youtube: true, authorize: true })))).status).toBe(200);
    const s = db.rows("schedules")[0];
    expect(s.publish_permission.accepted_at).toBeTruthy();
    expect(s.outputs.youtube).toEqual({ enabled: true, privacy: "private" });
  });
  it("asks for the permission again when publishing is widened, and clears it when turned off", async () => {
    connect("youtube");
    await post(schedules, sBody({ youtube: true, authorize: true }));
    const id = db.rows("schedules")[0].id;
    const widened = await j(await post(schedules, sBody({ id, youtube: true, youtubePrivacy: "public" })));
    expect(widened.status).toBe(400); expect(widened.error).toContain("Tick the box");
    expect((await j(await post(schedules, sBody({ id, youtube: true })))).status).toBe(200);   // unchanged settings: no new tick needed
    await post(schedules, sBody({ id, youtube: false }));
    expect(db.rows("schedules")[0].publish_permission).toBeNull();
  });
  it("limits an account to 5 schedules", async () => {
    for (let i = 0; i < 5; i++) db.seed("schedules", { id: `s${i}`, user_id: "u1" });
    expect((await j(await post(schedules, sBody()))).status).toBe(400);
  });
  it("a manual test run never publishes; toggling on clears the pause", async () => {
    connect("youtube"); db.seed("profiles", { id: "u1", settings: {} });
    await post(schedules, sBody({ youtube: true, authorize: true }));
    const id = db.rows("schedules")[0].id;
    const r = await j(await post(schedules, { action: "run", id, publish: false }));
    expect(r.status).toBe(200);
    expect(db.rows("tasks")[0].plan).toHaveLength(1);
    db.rows("schedules")[0].paused_reason = "Paused automatically";
    await post(schedules, { action: "toggle", id, enabled: true });
    expect(db.rows("schedules")[0]).toMatchObject({ enabled: true, paused_reason: null, consecutive_failures: 0 });
  });
  it("pauseAll flips the account-wide switch and keeps other settings", async () => {
    db.seed("profiles", { id: "u1", settings: { auto_retry: false } });
    await post(schedules, { action: "pauseAll", enabled: true });
    expect(db.rows("profiles")[0].settings).toEqual({ auto_retry: false, autopilot_paused: true });
  });
  it("cannot touch another user's schedule", async () => {
    db.seed("schedules", { id: "22222222-2222-4222-8222-222222222222", user_id: "other" });
    expect((await j(await post(schedules, { action: "delete", id: "22222222-2222-4222-8222-222222222222" }))).status).toBe(404);
  });
});

describe("api-connections info (redirect_uri_mismatch helper)", () => {
  it("shows the exact redirect addresses, including a custom GMAIL_REDIRECT_URI", async () => {
    let r = await j(await post(connections, { action: "info" }));
    expect(r.google).toMatchObject({ gmail: "https://site.test/api/oauth/google", youtube: "https://site.test/api/oauth/google", configured: true });
    process.env.GMAIL_REDIRECT_URI = "https://site.test/.netlify/functions/gmail-callback";
    try {
      r = await j(await post(connections, { action: "info" }));
      expect(r.google.gmail).toBe("https://site.test/.netlify/functions/gmail-callback");
      expect(r.google.youtube).toBe("https://site.test/api/oauth/google");
    } finally { delete process.env.GMAIL_REDIRECT_URI; }
  });
});

describe("api-connections", () => {
  it("builds a Google login URL with offline access, a one-time state and no dangerous scopes", async () => {
    const r = await j(await post(connections, { action: "start", service: "gmail" }));
    const u = new URL(r.url);
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("redirect_uri")).toBe("https://site.test/api/oauth/google");
    expect(u.searchParams.get("access_type")).toBe("offline");
    const scope = u.searchParams.get("scope")!;
    expect(scope).toContain("gmail.readonly"); expect(scope).not.toContain("mail.google.com");
    expect(db.rows("oauth_states")[0]).toMatchObject({ state: u.searchParams.get("state"), service: "gmail", user_id: "u1" });
  });
  it("Instagram asks for publishing and comments only (no messages)", async () => {
    const u = new URL((await j(await post(connections, { action: "start", service: "instagram" }))).url);
    expect(u.origin).toBe("https://www.instagram.com");
    expect(u.searchParams.get("scope")).toBe("instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments");
  });
  it("explains what to configure when the server is not set up", async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    expect((await j(await post(connections, { action: "start", service: "youtube" }))).error).toContain("GOOGLE_CLIENT_ID");
  });
  it("write permission is changed only for a connected account and is audited", async () => {
    expect((await j(await post(connections, { action: "update", service: "gmail", allowWrite: true }))).status).toBe(404);
    connect("gmail", false);
    expect((await j(await post(connections, { action: "update", service: "gmail", allowWrite: true }))).status).toBe(200);
    expect(db.rows("connected_accounts")[0].allow_write).toBe(true);
    expect(db.rows("account_actions")[0].action).toBe("permission");
  });
  it("disconnect deletes the saved login", async () => {
    connect("instagram"); db.seed("account_credentials", { user_id: "u1", service: "instagram", ciphertext: "x" });
    await post(connections, { action: "disconnect", service: "instagram" });
    expect(db.rows("connected_accounts")).toHaveLength(0); expect(db.rows("account_credentials")).toHaveLength(0);
  });
  it("rejects unknown services", async () => expect((await j(await post(connections, { action: "start", service: "tiktok" }))).status).toBe(400));
});

const STATE = "a".repeat(48);
const callback = (path: string, qs: string) => oauth(new Request(`https://site.test/api/oauth/${path}?${qs}`));
const loc = (r: Response) => new URL(r.headers.get("location")!, "https://site.test");
const mockFetch = (map: Record<string, unknown>) => vi.stubGlobal("fetch", vi.fn(async (url: string) => {
  const key = Object.keys(map).find((k) => String(url).startsWith(k));
  return key ? new Response(JSON.stringify(map[key]), { status: 200 }) : new Response("{}", { status: 404 });
}));

describe("api-oauth callback", () => {
  const google = { "https://oauth2.googleapis.com/token": { refresh_token: "RT-secret", access_token: "AT", scope: "openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose" },
    "https://openidconnect.googleapis.com/v1/userinfo": { email: "me@gmail.com", sub: "123" } };
  const seedState = (service = "gmail", over: Record<string, unknown> = {}) => db.seed("oauth_states", { state: STATE, user_id: "u1", service, expires_at: new Date(Date.now() + 5 * 60_000).toISOString(), ...over });

  it("stores the login encrypted, switches write ON (approval still needed), and uses the state only once", async () => {
    mockFetch(google); seedState();
    const r = await callback("google", `code=abc&state=${STATE}`);
    expect(loc(r).pathname).toBe("/connections"); expect(loc(r).searchParams.get("connected")).toBe("gmail");
    const cred = db.rows("account_credentials")[0];
    expect(cred.ciphertext).not.toContain("RT-secret");
    expect(JSON.parse(decrypt(cred.ciphertext))).toEqual({ refresh_token: "RT-secret", client_id: "gid", client_secret: "gsecret" });
    expect(db.rows("connected_accounts")[0]).toMatchObject({ service: "gmail", account_label: "me@gmail.com", allow_write: true, status: "active" });
    expect(db.rows("oauth_states")).toHaveLength(0);
    expect(loc(await callback("google", `code=abc&state=${STATE}`)).searchParams.get("error")).toContain("expired or was already used");
  });
  it("keeps an existing write permission when reconnecting", async () => {
    mockFetch(google); seedState(); connect("gmail", true);
    await callback("google", `code=abc&state=${STATE}`);
    expect(db.rows("connected_accounts")[0].allow_write).toBe(true);
  });
  it("rejects forged, expired and mismatched states", async () => {
    mockFetch(google);
    expect(loc(await callback("google", "code=abc&state=nope")).searchParams.get("error")).toBeTruthy();
    seedState("gmail", { expires_at: new Date(Date.now() - 1000).toISOString() });
    expect(loc(await callback("google", `code=abc&state=${STATE}`)).searchParams.get("error")).toContain("expired");
    seedState("instagram");   // an Instagram login flow used on the Google URL
    expect(loc(await callback("google", `code=abc&state=${STATE}`)).searchParams.get("error")).toBeTruthy();
    expect(db.rows("account_credentials")).toHaveLength(0);
  });
  it("reports a denied consent screen", async () => {
    expect(loc(await callback("google", "error=access_denied&error_description=User%20denied")).searchParams.get("error")).toContain("denied");
  });
  it("requires the main permission to be granted and a refresh token", async () => {
    mockFetch({ ...google, "https://oauth2.googleapis.com/token": { access_token: "AT", scope: "openid email" } }); seedState();
    expect(loc(await callback("google", `code=abc&state=${STATE}`)).searchParams.get("error")).toContain("long-term token");
    mockFetch({ ...google, "https://oauth2.googleapis.com/token": { refresh_token: "R", access_token: "AT", scope: "openid email" } }); seedState();
    expect(loc(await callback("google", `code=abc&state=${STATE}`)).searchParams.get("error")).toContain("permission was not granted");
  });
  it("names the unticked permission and explains a disabled Gmail API", async () => {
    mockFetch({ ...google, "https://oauth2.googleapis.com/token": { refresh_token: "R", access_token: "AT", scope: "openid email https://www.googleapis.com/auth/gmail.readonly" } }); seedState();
    expect(loc(await callback("google", `code=abc&state=${STATE}`)).searchParams.get("error")).toContain("gmail.compose");
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith("https://oauth2.googleapis.com/token")) return new Response(JSON.stringify(google["https://oauth2.googleapis.com/token"]), { status: 200 });
      if (u.startsWith("https://openidconnect")) return new Response(JSON.stringify({ email: "me@gmail.com", sub: "1" }), { status: 200 });
      return new Response(JSON.stringify({ error: { message: "Gmail API has not been used in project 1 before or it is disabled." } }), { status: 403 });
    })); seedState();
    const err = loc(await callback("google", `code=abc&state=${STATE}`)).searchParams.get("error");
    expect(err).toContain("Gmail API"); expect(err).toContain("Enable");
    expect(db.rows("connected_accounts")).toHaveLength(0);
  });
  it("rejects a personal Instagram account and accepts a creator account", async () => {
    const ig = (type: string) => ({ "https://api.instagram.com/oauth/access_token": { access_token: "short", user_id: "1784", permissions: "instagram_business_basic" },
      "https://graph.instagram.com/access_token": { access_token: "LONG", expires_in: 5184000 }, "https://graph.instagram.com/me": { user_id: "1784", username: "creator", account_type: type } });
    mockFetch(ig("PERSONAL")); seedState("instagram");
    expect(loc(await callback("instagram", `code=abc%23_&state=${STATE}`)).searchParams.get("error")).toContain("Business or Creator");
    mockFetch(ig("MEDIA_CREATOR")); seedState("instagram");
    expect(loc(await callback("instagram", `code=abc&state=${STATE}`)).searchParams.get("connected")).toBe("instagram");
    expect(db.rows("connected_accounts")[0]).toMatchObject({ account_label: "@creator" });
    expect(db.rows("connected_accounts")[0].token_expires_at).toBeTruthy();
  });
});
