import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fakeDb";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../functions/_lib/supabase.js", () => ({
  requireUser: async () => ({ user: { id: "u1" }, db: h.db }),
  adminClient: () => h.db,
}));

import voice, { parseVoiceReply, looksLikeWork, normalizeSpokenEmail } from "../functions/api-voice";
import { encrypt } from "../functions/_lib/crypto";

const T = "5d0c1b7e-8f3a-4c1e-9a52-0b6f2f8d1a11";
const known = new Set([T]);

describe("parseVoiceReply", () => {
  it("reads a clean JSON reply with an action", () => {
    const r = parseVoiceReply('{"reply":"Theek hai","action":{"type":"create_task","instruction":"Make a 30 second video about space"}}', known);
    expect(r.reply).toBe("Theek hai");
    expect(r.action).toEqual({ type: "create_task", instruction: "Make a 30 second video about space" });
  });
  it("tolerates code fences and extra text", () => {
    const r = parseVoiceReply('Sure!\n```json\n{"reply":"Khol raha hu","action":{"type":"open","page":"files"}}\n```', known);
    expect(r.action).toEqual({ type: "open", page: "files" });
  });
  it("drops unknown pages, unknown task ids and too-short instructions", () => {
    expect(parseVoiceReply('{"reply":"x","action":{"type":"open","page":"../admin"}}', known).action).toBeNull();
    expect(parseVoiceReply(`{"reply":"x","action":{"type":"open_task","taskId":"nope"}}`, known).action).toBeNull();
    expect(parseVoiceReply(`{"reply":"x","action":{"type":"open_task","taskId":"${T}"}}`, known).action).toEqual({ type: "open_task", taskId: T });
    expect(parseVoiceReply('{"reply":"x","action":{"type":"create_task","instruction":"hi"}}', known).action).toBeNull();
  });
  it("falls back to plain text", () => {
    expect(parseVoiceReply("Bas aise hi bol raha hu", known)).toEqual({ reply: "Bas aise hi bol raha hu", action: null });
  });
});

describe("POST /api/voice", () => {
  let db: FakeDb;
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    db = new FakeDb(); h.db = db;
  });
  afterEach(() => vi.unstubAllGlobals());
  const post = (body: unknown) => voice(new Request("http://site.test/api/voice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));

  it("asks for text and for a provider", async () => {
    expect((await post({ text: "" })).status).toBe(400);
    expect((await post({ text: "hello" })).status).toBe(400);
  });

  it("answers using the user's tasks and returns a validated action", async () => {
    db.seed("model_providers", { user_id: "u1", provider: "groq", enabled: true, key_hint: "…1234", settings: {}, priority: 1, status: "ok" })
      .seed("provider_credentials", { user_id: "u1", provider: "groq", ciphertext: encrypt("gsk_test_123456") })
      .seed("tasks", { id: T, user_id: "u1", title: "Space video", status: "completed", progress: 100, result: "Video ready", created_at: "2026-01-01" });
    let sent = "";
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: any) => {
      sent = String(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: `{"reply":"Aapka space video ready hai","action":{"type":"open_task","taskId":"${T}"}}` } }] }), { status: 200 });
    }));
    const res = await post({ text: "mera video ready hai kya?" });
    const j: any = await res.json();
    expect(res.status).toBe(200);
    expect(j.reply).toContain("ready");
    expect(j.action).toEqual({ type: "open_task", taskId: T });
    expect(sent).toContain("Space video");
  });
});

describe("looksLikeWork (safety net when the model only talks)", () => {
  it("catches clear do-it requests", () => {
    expect(looksLikeWork("mujhe latest AI news ki report bana do")).toBe(true);
    expect(looksLikeWork("आज की खबर की रिपोर्ट बनाओ")).toBe(true);
    expect(looksLikeWork("space ka video banao")).toBe(true);
  });
  it("leaves questions and chit-chat alone", () => {
    expect(looksLikeWork("report kya hota hai?")).toBe(false);
    expect(looksLikeWork("mera last task ka kya hua")).toBe(false);
    expect(looksLikeWork("hello kaise ho")).toBe(false);
  });
});

describe("POST /api/voice mode=report and the safety net", () => {
  let db: FakeDb;
  const post = (body: unknown) => voice(new Request("http://site.test/api/voice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  const seed = () => {
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    db = new FakeDb(); h.db = db;
    db.seed("model_providers", { user_id: "u1", provider: "groq", enabled: true, key_hint: "…1234", settings: {}, priority: 1, status: "ok" })
      .seed("provider_credentials", { user_id: "u1", provider: "groq", ciphertext: encrypt("gsk_test_123456") });
  };
  afterEach(() => vi.unstubAllGlobals());

  it("turns a transcript into a report and rejects a too-short one", async () => {
    seed();
    let sent = "";
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: any) => { sent = String(init.body); return new Response(JSON.stringify({ choices: [{ message: { content: "## Saransh\nMeeting ki baat" } }] }), { status: 200 }); }));
    expect((await post({ mode: "report", transcript: "chhota" })).status).toBe(400);
    const res = await post({ mode: "report", lang: "hi", transcript: "Kal hum client ko demo dikhayenge aur Rahul pricing sheet Friday tak bhejega. Hume budget bhi final karna hai." });
    const j: any = await res.json();
    expect(res.status).toBe(200);
    expect(j.report).toContain("Saransh");
    expect(sent).toContain("<transcript>");
    expect(sent).toContain("Rahul");
  });

  it("starts a task even when the model only talks", async () => {
    seed();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"Main dekhti hu","action":null}' } }] }), { status: 200 })));
    const j: any = await (await post({ text: "mujhe latest AI news ki report bana do", lang: "hi" })).json();
    expect(j.action?.type).toBe("create_task");
    expect(j.action.instruction).toContain("news");
  });
});

describe("robust answers", () => {
  it("reads the plain-text + @@ACTION format", () => {
    const r = parseVoiceReply('Theek hai, mail bhej rahi hu.\n@@ACTION {"type":"create_task","instruction":"Send an email to a@b.com saying hello"}', known);
    expect(r.reply).toBe("Theek hai, mail bhej rahi hu.");
    expect(r.action?.type).toBe("create_task");
  });
  it("answers without an action line", () => {
    expect(parseVoiceReply("Python me list ek ordered collection hoti hai.", known)).toEqual({ reply: "Python me list ek ordered collection hoti hai.", action: null });
  });
  it("survives reasoning blocks and cut-off JSON", () => {
    expect(parseVoiceReply("<think>hmm let me see</think>Namaste!", known).reply).toBe("Namaste!");
    expect(parseVoiceReply('{"reply":"Ye ek lamba jawab hai jo beech me', known).reply).toBe("Ye ek lamba jawab hai jo beech me");
    expect(parseVoiceReply("<think>only thinking, never finished", known).reply).toBe("");
  });
  it("turns spoken email addresses into real ones", () => {
    expect(normalizeSpokenEmail("rahul at gmail dot com ko mail bhejo")).toBe("rahul@gmail.com ko mail bhejo");
    expect(normalizeSpokenEmail("kuldeep.rao at the rate yahoo dot in")).toBe("kuldeep.rao@yahoo.in");
    expect(normalizeSpokenEmail("kal milte hain")).toBe("kal milte hain");
  });
  it("does not start a mail task without an address, but does with one", () => {
    expect(looksLikeWork("Rahul ko mail bhejo ki kal meeting hai")).toBe(false);
    expect(looksLikeWork("rahul@gmail.com ko mail bhejo ki kal meeting hai")).toBe(true);
  });
});
