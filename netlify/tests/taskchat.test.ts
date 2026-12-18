import { beforeEach, describe, expect, it } from "vitest";
import { FakeDb } from "./fakeDb";
import { buildTaskContext } from "../functions/_lib/taskContext";

const T = "5d0c1b7e-8f3a-4c1e-9a52-0b6f2f8d1a11";
let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
  db.seed("tasks", { id: T, user_id: "u1", title: "Make video", instruction: "Make a 30s video", status: "completed", progress: 100, mode: "agent", result: "Video ready", error: null })
    .seed("tasks", { id: "other", user_id: "u2", title: "Secret", instruction: "x", status: "completed" })
    .seed("task_steps", { task_id: T, user_id: "u1", position: 1, title: "Render", tool: "make_video", status: "completed", output: "ok" })
    .seed("files", { task_id: T, user_id: "u1", name: "v.mp4", kind: "video", size_bytes: 10 })
    .seed("task_logs", { task_id: T, user_id: "u1", level: "info", message: "rendered", created_at: "2026-01-01" });
});

describe("task context for follow-up chat", () => {
  it("describes the task, steps, files and logs", async () => {
    const c = await buildTaskContext(db as any, "u1", T);
    expect(c?.info.title).toBe("Make video");
    expect(c?.text).toContain("Make a 30s video");
    expect(c?.text).toContain("Render");
    expect(c?.text).toContain("v.mp4");
    expect(c?.text).toContain("rendered");
  });
  it("never returns another user's task", async () => {
    expect(await buildTaskContext(db as any, "u1", "other")).toBeNull();
  });
});
