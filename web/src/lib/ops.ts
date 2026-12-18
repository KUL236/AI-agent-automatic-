import type { AccountAction, Task, TaskLog, TaskStep } from "./types";

export type NodeId = "task" | "planner" | "think" | "web" | "browser" | "files" | "code" | "docs" | "video" | "gmail" | "youtube" | "instagram" | "model" | "check" | "result";

export function nodeForStep(tool: string | null, input?: Record<string, unknown> | null): NodeId {
  switch (tool) {
    case "research": case "read_url": return "web";
    case "browser": return "browser";
    case "read_files": return "files";
    case "write_code": return "code";
    case "make_report": case "make_spreadsheet": return "docs";
    case "make_video": return "video";
    case "account": { const s = String((input as { service?: string } | null)?.service ?? ""); return s === "gmail" || s === "youtube" || s === "instagram" ? s : "think"; }
    default: return "think";
  }
}

export interface NeuralState { active: Set<NodeId>; done: Set<NodeId>; failed: Set<NodeId> }

export function neuralState(task: Task | null, steps: TaskStep[]): NeuralState {
  const active = new Set<NodeId>(), done = new Set<NodeId>(), failed = new Set<NodeId>();
  if (!task) return { active, done, failed };
  const live = ["queued", "planning", "running"].includes(task.status);
  if (task.status === "planning") active.add("planner"); else if (steps.length || task.plan) done.add("planner");
  done.add("task");
  for (const s of steps) {
    const n = nodeForStep(s.tool, s.input as Record<string, unknown> | null);
    if (s.status === "running") { active.add(n); active.add("model"); }
    else if (s.status === "completed") done.add(n);
    else if (s.status === "failed") failed.add(n);
  }
  if (live && task.status === "running" && task.progress >= 90) { active.add("check"); active.add("model"); }
  if (task.evaluation || task.status === "completed") done.add("check");
  if (task.status === "completed") { done.add("result"); done.add("model"); }
  if (task.status === "failed") failed.add("result");
  if (task.provider && !active.has("model")) done.add("model");
  return { active, done, failed };
}

export interface OpEvent { key: string; at: string; kind: "log" | "step" | "account"; level: "info" | "warn" | "error" | "ok"; text: string; node?: NodeId }

/** Merges logs, step changes and account actions into one live timeline (newest last). */
export function buildEvents(steps: TaskStep[], logs: TaskLog[], actions: AccountAction[]): OpEvent[] {
  const ev: OpEvent[] = [];
  for (const l of logs) if (l.level !== "debug") ev.push({ key: `l${l.id}`, at: l.created_at, kind: "log", level: l.level as OpEvent["level"], text: l.message });
  for (const a of actions) ev.push({ key: `a${a.id}`, at: a.created_at, kind: "account", level: a.status === "ok" ? "ok" : a.status === "error" || a.status === "blocked" ? "error" : "warn",
    text: `${a.service} · ${a.summary ?? a.action}`, node: nodeForStep("account", { service: a.service }) });
  for (const s of steps) {
    if (s.finished_at) ev.push({ key: `s${s.id}f`, at: s.finished_at, kind: "step", level: s.status === "failed" ? "error" : s.status === "skipped" ? "warn" : "ok", text: `Step ${s.position} ${s.status}: ${s.title}`, node: nodeForStep(s.tool, s.input as Record<string, unknown> | null) });
  }
  return ev.sort((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key));
}

export function nowDoing(task: Task | null, steps: TaskStep[]): string {
  if (!task) return "";
  if (task.status === "waiting_for_approval") return "Waiting for your approval";
  if (task.status === "queued") return task.auto_retries ? `Restarting automatically (retry ${task.auto_retries})` : "Starting the worker on GitHub";
  if (task.status === "planning") return "Planning the steps";
  if (task.status === "completed") return "Finished";
  if (task.status === "failed") return "Stopped with an error";
  if (task.status === "cancelled") return "Cancelled";
  const run = steps.find((s) => s.status === "running");
  if (run) return run.title;
  return task.progress >= 90 ? "Checking the result" : "Working";
}
