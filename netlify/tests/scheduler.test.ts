import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fakeDb";

const h = vi.hoisted(() => ({ db: null as unknown, dispatch: vi.fn() }));
vi.mock("../functions/_lib/supabase.js", () => ({ adminClient: () => h.db, requireUser: async () => ({ user: { id: "u1" }, db: h.db }) }));
vi.mock("../functions/_lib/github.js", () => ({ dispatchWorker: (...a: unknown[]) => h.dispatch(...a) }));
import tick from "../functions/scheduler";

const mins = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const sched = (over: Record<string, unknown> = {}) => ({
  id: "s1", user_id: "u1", name: "Daily", enabled: true, config: { prompt: "facts", language: "en", seconds: 45 }, time_of_day: "18:00", timezone: "Asia/Kolkata",
  days: [0, 1, 2, 3, 4, 5, 6], outputs: { youtube: { enabled: true, privacy: "private" } }, publish_permission: { accepted_at: "2026-12-01T00:00:00Z" },
  next_run_at: mins(-2), consecutive_failures: 0, ...over,
});
let db: FakeDb;
beforeEach(() => {
  db = new FakeDb().seed("connected_accounts", { user_id: "u1", service: "youtube", status: "active", allow_write: true }).seed("profiles", { id: "u1", settings: {} });
  h.db = db; h.dispatch.mockReset(); h.dispatch.mockResolvedValue({ ok: true });
});

describe("scheduler tick", () => {
  it("starts a due schedule once and schedules the next run in the future", async () => {
    db.seed("schedules", sched());
    await tick();
    expect(db.rows("tasks")).toHaveLength(1);
    expect(new Date(db.rows("schedules")[0].next_run_at).getTime()).toBeGreaterThan(Date.now());
    await tick();                                   // a second, overlapping invocation must do nothing
    expect(db.rows("tasks")).toHaveLength(1);
    expect(h.dispatch).toHaveBeenCalledTimes(1);
  });
  it("does not run schedules that are not due or are paused", async () => {
    db.seed("schedules", sched({ id: "a", next_run_at: mins(60) }), sched({ id: "b", enabled: false }));
    await tick();
    expect(db.rows("tasks")).toHaveLength(0);
  });
  it("skips (never fires late at an odd hour) a run missed by more than 3 hours", async () => {
    db.seed("schedules", sched({ next_run_at: mins(-4 * 60) }));
    await tick();
    expect(db.rows("tasks")).toHaveLength(0);
    expect(db.rows("schedule_runs")[0]).toMatchObject({ status: "skipped" });
    expect(new Date(db.rows("schedules")[0].next_run_at).getTime()).toBeGreaterThan(Date.now());
  });
  it("pauses a schedule whose account permission disappeared, with a reason", async () => {
    db.rows("connected_accounts")[0].allow_write = false;
    db.seed("schedules", sched());
    await tick();
    expect(db.rows("tasks")).toHaveLength(0);
    expect(db.rows("schedules")[0]).toMatchObject({ enabled: false });
    expect(db.rows("schedules")[0].paused_reason).toContain("youtube");
  });
  it("one broken schedule does not stop the others", async () => {
    db.seed("schedules", sched({ id: "bad", timezone: "Mars/Base" }), sched({ id: "good" }));
    await tick();
    expect(db.rows("tasks").length).toBe(1);
  });
  it("also recovers failed tasks on the same tick", async () => {
    db.seed("tasks", { id: "t9", user_id: "u1", mode: "video", status: "failed", error: "All providers failed", auto_retries: 0, attempt: 1, max_attempts: 2,
      updated_at: new Date(Date.now() - 30 * 60_000).toISOString(), cancel_requested: false, checkpoint: {} });
    await tick();
    expect(db.rows("tasks")[0]).toMatchObject({ status: "queued", auto_retries: 1 });
  });
});
