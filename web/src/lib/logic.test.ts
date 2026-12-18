import { describe, expect, it } from "vitest";
import { ALLOWED_EXT, duration, extOf, fmtBytes, looksSecret, timeAgo, validateUpload } from "./util";
import { buildEvents, neuralState, nodeForStep, nowDoing } from "./ops";
import type { Task, TaskStep } from "./types";

const task = (o: Partial<Task> = {}): Task => ({ id: "t", title: "T", instruction: "i", status: "running", progress: 40, mode: "auto", provider: "groq", model: null, plan: null, checkpoint: null,
  result: null, error: null, cancel_requested: false, attempt: 1, max_attempts: 2, auto_retries: 0, started_at: null, completed_at: null, created_at: "", updated_at: "", evaluation: null, ...o });
const step = (o: Partial<TaskStep>): TaskStep => ({ id: "s", position: 1, title: "x", status: "pending", tool: null, input: null, output: null, started_at: null, finished_at: null, ...o });

describe("formatting and validation", () => {
  it("formats sizes and times", () => {
    expect(fmtBytes(0)).toBe("0 B"); expect(fmtBytes(1536)).toBe("1.5 KB"); expect(fmtBytes(10 * 1024 * 1024)).toBe("10 MB");
    expect(timeAgo(null)).toBe("never"); expect(timeAgo(new Date().toISOString())).toBe("just now");
    expect(duration("2026-01-01T00:00:00Z", "2026-01-01T00:01:05Z")).toBe("1m 5s");
  });
  it("validates uploads", () => {
    const f = (name: string, size: number) => ({ name, size }) as File;
    expect(validateUpload(f("a.pdf", 1000))).toBeNull();
    expect(validateUpload(f("virus.exe", 1000))).toContain("not supported");
    expect(validateUpload(f("big.pdf", 11 * 1024 * 1024))).toContain("10 MB");
    expect(validateUpload(f("song.mp3", 30 * 1024 * 1024))).toBeNull();
    expect(validateUpload(f("clip.MP4", 49 * 1024 * 1024))).toBeNull();
    expect(validateUpload(f("photo.jpg", 5 * 1024 * 1024))).toBeNull();
    expect(validateUpload(f("huge.mp4", 51 * 1024 * 1024))).toContain("50 MB");
    expect(validateUpload(f("empty.txt", 0))).toContain("empty");
    for (const ok of ["table.glb", "part.stl", "scan.obj", "deck.pptx", "a.flac", "scan.tiff"]) expect(validateUpload(f(ok, 1000)), ok).toBeNull();
    expect(validateUpload(f("setup.msi", 1000))).toContain("not supported");
    expect(extOf("archive.tar.GZ")).toBe("gz"); expect(ALLOWED_EXT).not.toContain("exe");
  });
  it("blocks secrets from being saved to memory", () => {
    expect(looksSecret("my password is hunter2")).toBe(true);
    expect(looksSecret("key sk-abcdefghijklmnopqrstuv")).toBe(true);
    expect(looksSecret("I prefer short bullet-point summaries")).toBe(false);
  });
});

describe("live view logic", () => {
  it("maps tools to nodes", () => {
    expect(nodeForStep("research")).toBe("web"); expect(nodeForStep("make_video")).toBe("video");
    expect(nodeForStep("account", { service: "youtube" })).toBe("youtube"); expect(nodeForStep("account", { service: "?" })).toBe("think");
    expect(nodeForStep(null)).toBe("think");
  });
  it("lights the running tool, the model, and marks finished/failed parts", () => {
    const s = neuralState(task(), [step({ status: "completed", tool: "make_video" }), step({ status: "running", tool: "account", input: { service: "youtube" } }), step({ status: "failed", tool: "research" })]);
    expect([...s.active].sort()).toEqual(["model", "youtube"]);
    expect(s.done.has("video")).toBe(true); expect(s.failed.has("web")).toBe(true); expect(s.done.has("planner")).toBe(true);
  });
  it("planning lights the planner; completed turns the result green", () => {
    expect(neuralState(task({ status: "planning" }), []).active.has("planner")).toBe(true);
    expect(neuralState(task({ status: "completed", progress: 100 }), []).done.has("result")).toBe(true);
  });
  it("describes what is happening now", () => {
    expect(nowDoing(task({ status: "queued", auto_retries: 2 }), [])).toContain("retry 2");
    expect(nowDoing(task({ status: "waiting_for_approval" }), [])).toBe("Waiting for your approval");
    expect(nowDoing(task(), [step({ status: "running", title: "Reading Gmail" })])).toBe("Reading Gmail");
    expect(nowDoing(null, [])).toBe("");
  });
  it("merges logs, steps and account actions in time order and hides debug lines", () => {
    const ev = buildEvents(
      [step({ id: "s1", status: "completed", title: "Render", tool: "make_video", finished_at: "2026-01-01T00:00:03Z" })],
      [{ id: 1, task_id: "t", level: "info", message: "first", created_at: "2026-01-01T00:00:01Z" }, { id: 2, task_id: "t", level: "debug", message: "hidden", created_at: "2026-01-01T00:00:02Z" }],
      [{ id: 9, task_id: "t", service: "gmail", action: "gmail.search", is_write: false, status: "ok", summary: "3 result(s)", created_at: "2026-01-01T00:00:02.500Z" }]);
    expect(ev.map((e) => e.kind)).toEqual(["log", "account", "step"]);
    expect(ev.some((e) => e.text === "hidden")).toBe(false);
  });
});

