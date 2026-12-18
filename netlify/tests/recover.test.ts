import { describe, expect, it, vi, beforeEach } from "vitest";
import { FakeDb } from "./fakeDb";

const dispatch = vi.fn();
vi.mock("../functions/_lib/github.js", () => ({ dispatchWorker: (...a: unknown[]) => dispatch(...a) }));
import { isTransient, recoverTasks, retryDelayMs } from "../functions/_lib/recover";

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const task = (over: Record<string, unknown> = {}) => ({
  id: "t1", user_id: "u1", mode: "video", status: "failed", error: "All providers failed. Groq: HTTP 503", auto_retries: 0, attempt: 1, max_attempts: 2,
  updated_at: ago(30), cancel_requested: false, checkpoint: {}, ...over,
});
const world = (...tasks: Record<string, unknown>[]) => new FakeDb().seed("tasks", ...tasks).seed("profiles", { id: "u1", settings: {} });

describe("isTransient", () => {
  it.each([
    ["All providers failed. Groq: HTTP 503", true], ["Time limit for one run reached. Progress is saved.", true], ["Mistral: Rate limit reached (429)", true],
    ["VideoError: ffmpeg took too long.", true], ["Gmail is not connected. Open Connected Accounts", false], ["Google access expired or was revoked. Reconnect", false],
    ["UNCERTAIN_WRITE: step 2 was interrupted", false], ["No usable provider. Add an API key", false], ["Timed out; permission denied 403", false], ["", false],
  ])("%s -> %s", (msg, want) => expect(isTransient(msg)).toBe(want));
  it("backs off 3, 6, 12 minutes", () => expect([0, 1, 2].map(retryDelayMs)).toEqual([180_000, 360_000, 720_000]));
});

describe("recoverTasks", () => {
  beforeEach(() => { dispatch.mockReset(); dispatch.mockResolvedValue({ ok: true }); });

  it("restarts a task that failed with a temporary error, from the checkpoint", async () => {
    const db = world(task());
    expect(await recoverTasks(db as never)).toBe(1);
    const t = db.rows("tasks")[0];
    expect(t).toMatchObject({ status: "queued", error: null, auto_retries: 1, max_attempts: 2 });
    expect(dispatch).toHaveBeenCalledWith("t1", false, true);
    expect(db.rows("task_logs")[0].message).toContain("Automatic retry 1 of 3");
  });
  it("waits for the back-off before retrying", async () => {
    const db = world(task({ updated_at: ago(1) }));
    expect(await recoverTasks(db as never)).toBe(0);
    expect(db.rows("tasks")[0].status).toBe("failed");
  });
  it("leaves problems that need the user alone", async () => {
    expect(await recoverTasks(world(task({ error: "Gmail is not connected." })) as never)).toBe(0);
    expect(await recoverTasks(world(task({ error: "UNCERTAIN_WRITE: step 2" })) as never)).toBe(0);
  });
  it("never retries cancelled-by-user, waiting-for-approval or finished tasks", async () => {
    const db = world(task({ id: "a", cancel_requested: true }), task({ id: "b", status: "waiting_for_approval" }), task({ id: "c", status: "completed" }));
    expect(await recoverTasks(db as never)).toBe(0);
  });
  it("stops after 3 automatic retries", async () => {
    expect(await recoverTasks(world(task({ auto_retries: 3 })) as never)).toBe(0);
  });
  it("recovers a stalled run and a stuck queue, but not fresh ones", async () => {
    const db = world(task({ id: "s", status: "running", error: null, updated_at: ago(20) }), task({ id: "f", status: "running", error: null, updated_at: ago(2) }),
      task({ id: "q", status: "queued", error: null, updated_at: ago(20) }), task({ id: "q2", status: "queued", error: null, updated_at: ago(1) }));
    expect(await recoverTasks(db as never)).toBe(2);
    expect(dispatch.mock.calls.map((c) => c[0]).sort()).toEqual(["q", "s"]);
  });
  it("does not repeat an action that may already have happened", async () => {
    expect(await recoverTasks(world(task({ checkpoint: { inflight_write: { position: 2 } } })) as never)).toBe(0);
  });
  it("respects the user's opt-out", async () => {
    const db = world(task()); db.rows("profiles")[0].settings = { auto_retry: false };
    expect(await recoverTasks(db as never)).toBe(0);
  });
  it("records a clear error when the worker cannot be started", async () => {
    dispatch.mockResolvedValue({ ok: false, error: "Could not reach GitHub." });
    const db = world(task());
    await recoverTasks(db as never);
    expect(db.rows("tasks")[0]).toMatchObject({ status: "failed" });
    expect(db.rows("tasks")[0].error).toContain("Could not restart");
  });
});
