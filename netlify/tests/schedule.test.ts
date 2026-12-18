import { describe, expect, it, vi, beforeEach } from "vitest";
import { FakeDb } from "./fakeDb";

const dispatch = vi.fn();
vi.mock("../functions/_lib/github.js", () => ({ dispatchWorker: (...a: unknown[]) => dispatch(...a) }));

import { computeNextRun, startScheduledRun, validTimezone, zonedToUtc, type ScheduleRow } from "../functions/_lib/schedule";

const iso = (d: Date) => d.toISOString();
const ALL = [0, 1, 2, 3, 4, 5, 6];

describe("computeNextRun", () => {
  it("picks later today or tomorrow in the user's zone (India has no DST)", () => {
    expect(iso(computeNextRun("09:00", "Asia/Kolkata", ALL, new Date("2026-12-11T02:00:00Z")))).toBe("2026-12-11T03:30:00.000Z");
    expect(iso(computeNextRun("09:00", "Asia/Kolkata", ALL, new Date("2026-12-11T05:00:00Z")))).toBe("2026-12-12T03:30:00.000Z");
  });
  it("is strictly after the reference time", () => {
    expect(iso(computeNextRun("09:00", "Asia/Kolkata", [], new Date("2026-12-11T03:30:00Z")))).toBe("2026-12-12T03:30:00.000Z");
  });
  it("respects the weekday filter (0 = Sunday)", () => {
    expect(iso(computeNextRun("09:00", "Asia/Kolkata", [1], new Date("2026-12-11T02:00:00Z")))).toBe("2026-12-14T03:30:00.000Z"); // Friday -> Monday
  });
  it("handles daylight saving changes", () => {
    expect(iso(computeNextRun("09:00", "America/New_York", [], new Date("2027-03-13T00:00:00Z")))).toBe("2027-03-13T14:00:00.000Z");
    expect(iso(computeNextRun("09:00", "America/New_York", [], new Date("2027-03-13T15:00:00Z")))).toBe("2027-03-14T13:00:00.000Z");
  });
  it("throws when no day is selectable only if days are impossible", () => {
    expect(() => computeNextRun("09:00", "UTC", [9], new Date())).toThrow();
  });
  it("validates time zones and converts wall-clock time", () => {
    expect(validTimezone("Asia/Kolkata")).toBe(true);
    expect(validTimezone("Mars/Base")).toBe(false);
    expect(iso(zonedToUtc(2026, 12, 11, 18, 0, "Asia/Tokyo"))).toBe("2026-12-11T09:00:00.000Z");
  });
});

const sched = (over: Partial<ScheduleRow> = {}): ScheduleRow => ({
  id: "s1", user_id: "u1", name: "Daily facts", enabled: true, config: { prompt: "science facts", language: "en", seconds: 45 },
  time_of_day: "18:00", timezone: "Asia/Kolkata", days: ALL, outputs: { youtube: { enabled: true, privacy: "private" } },
  publish_permission: { accepted_at: "2026-12-01T00:00:00Z" }, next_run_at: null, consecutive_failures: 0, ...over,
});
function world() {
  const db = new FakeDb();
  db.seed("schedules", { id: "s1", user_id: "u1" });
  db.seed("connected_accounts", { user_id: "u1", service: "youtube", status: "active", allow_write: true });
  db.seed("profiles", { id: "u1", settings: {} });
  return db;
}

describe("startScheduledRun", () => {
  beforeEach(() => { dispatch.mockReset(); dispatch.mockResolvedValue({ ok: true }); });

  it("creates a task whose plan uploads only the video from this run", async () => {
    const db = world();
    const r = await startScheduledRun(db as never, sched(), { key: "k1", publish: true, trigger: "schedule" });
    expect(r.ok).toBe(true);
    const task = db.rows("tasks")[0];
    expect(task.mode).toBe("video");
    expect(task.plan.map((s: { tool: string }) => s.tool)).toEqual(["make_video", "account"]);
    expect(task.plan[1].args.params).toEqual({ file_id: "@last_video", privacy: "private" });
    expect(task.checkpoint.autopilot).toMatchObject({ youtube: true, instagram: false, youtube_privacy: "private" });
    expect(task.checkpoint.schedule_id).toBe("s1");
    expect(dispatch).toHaveBeenCalledWith(task.id, false, true);
    expect(db.rows("schedule_runs")).toHaveLength(1);
  });

  it("a test run only makes the video: no upload step, no autopilot permission", async () => {
    const db = world();
    await startScheduledRun(db as never, sched(), { key: "k2", publish: false, trigger: "manual" });
    const task = db.rows("tasks")[0];
    expect(task.plan).toHaveLength(1);
    expect(task.checkpoint.autopilot).toBeUndefined();
    expect(task.title).toContain("(test)");
  });

  it("refuses to publish without a recorded permission, and asks to pause the schedule", async () => {
    const r = await startScheduledRun(world() as never, sched({ publish_permission: null }), { key: "k3", publish: true, trigger: "schedule" });
    expect(r).toMatchObject({ ok: false, pause: true });
  });

  it("refuses when the account is disconnected or write is switched off", async () => {
    const db = world(); db.rows("connected_accounts")[0].allow_write = false;
    expect(await startScheduledRun(db as never, sched(), { key: "k4", publish: true, trigger: "schedule" })).toMatchObject({ ok: false, pause: true });
    const db2 = world(); db2.t.connected_accounts = [];
    expect(await startScheduledRun(db2 as never, sched(), { key: "k5", publish: true, trigger: "schedule" })).toMatchObject({ ok: false, pause: true });
  });

  it("respects the account-wide pause switch", async () => {
    const db = world(); db.rows("profiles")[0].settings = { autopilot_paused: true };
    const r = await startScheduledRun(db as never, sched(), { key: "k6", publish: true, trigger: "schedule" });
    expect(r.ok).toBe(false);
    expect(db.rows("tasks")).toHaveLength(0);
  });

  it("caps runs at 3 per 24 hours and 3 active tasks", async () => {
    const db = world();
    for (let i = 0; i < 3; i++) db.seed("schedule_runs", { schedule_id: "s1", created_at: new Date().toISOString() });
    expect((await startScheduledRun(db as never, sched(), { key: "k7", publish: true, trigger: "schedule" })).ok).toBe(false);
    const db2 = world();
    for (let i = 0; i < 3; i++) db2.seed("tasks", { user_id: "u1", status: "running", idempotency_key: `x${i}` });
    expect((await startScheduledRun(db2 as never, sched(), { key: "k8", publish: true, trigger: "schedule" })).ok).toBe(false);
  });

  it("never starts the same run twice (idempotency key)", async () => {
    const db = world();
    expect((await startScheduledRun(db as never, sched(), { key: "same", publish: true, trigger: "schedule" })).ok).toBe(true);
    expect((await startScheduledRun(db as never, sched(), { key: "same", publish: true, trigger: "schedule" })).ok).toBe(false);
    expect(db.rows("tasks")).toHaveLength(1);
  });

  it("marks the task failed when GitHub cannot be reached", async () => {
    dispatch.mockResolvedValue({ ok: false, error: "GitHub rejected the token" });
    const db = world();
    const r = await startScheduledRun(db as never, sched(), { key: "k9", publish: true, trigger: "schedule" });
    expect(r.ok).toBe(false);
    expect(db.rows("tasks")[0].status).toBe("failed");
    expect(db.rows("schedule_runs")[0].status).toBe("failed");
  });
});
