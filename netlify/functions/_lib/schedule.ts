import type { SupabaseClient } from "@supabase/supabase-js";
import { dispatchWorker } from "./github.js";

export interface ScheduleRow {
  id: string; user_id: string; name: string; enabled: boolean;
  config: { prompt?: string; language?: string; seconds?: number; provider?: string; model?: string; keep_videos?: number; disclose_ai?: boolean };
  time_of_day: string; timezone: string; days: number[];
  outputs: { youtube?: { enabled?: boolean; privacy?: string }; instagram?: { enabled?: boolean } };
  publish_permission: { accepted_at?: string } | null;
  next_run_at: string | null; consecutive_failures: number;
}

export function validTimezone(tz: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

function partsIn(date: Date, tz: string) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(date)) if (p.type !== "literal") o[p.type] = Number(p.value);
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Wall-clock time in a time zone -> the real UTC instant (handles daylight saving). */
export function zonedToUtc(y: number, m: number, d: number, hh: number, mm: number, tz: string): Date {
  let guess = Date.UTC(y, m - 1, d, hh, mm);
  for (let i = 0; i < 3; i++) {
    const p = partsIn(new Date(guess), tz);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = Date.UTC(y, m - 1, d, hh, mm) - shown;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

/** Next run strictly after `after`, on one of `days` (0 = Sunday; empty = every day), at HH:MM in `tz`. */
export function computeNextRun(timeOfDay: string, tz: string, days: number[], after: Date): Date {
  const [hh, mm] = timeOfDay.split(":").map(Number);
  const p = partsIn(after, tz);
  for (let i = 0; i < 9; i++) {
    const day = new Date(Date.UTC(p.year, p.month - 1, p.day + i));
    if (days.length && !days.includes(day.getUTCDay())) continue;
    const cand = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hh, mm, tz);
    if (cand.getTime() > after.getTime()) return cand;
  }
  throw new Error("No valid run day.");
}

export const ACTIVE = ["queued", "planning", "running"];
export const MAX_PER_DAY = 3;
export const CATCH_UP_MS = 3 * 3600_000; // a run missed by more than 3 hours is skipped, never fired at an odd hour

export type StartResult = { ok: true; taskId: string } | { ok: false; reason: string; pause?: boolean };

/**
 * Creates and starts one scheduled run. `publish` = honour the standing permission you gave (scheduled runs);
 * a manual "test run" passes publish=false and only makes the video.
 */
export async function startScheduledRun(db: SupabaseClient, s: ScheduleRow, opts: { key: string; publish: boolean; trigger: "schedule" | "manual" }): Promise<StartResult> {
  const { data: prof } = await db.from("profiles").select("settings").eq("id", s.user_id).maybeSingle();
  if ((prof?.settings as { autopilot_paused?: boolean } | null)?.autopilot_paused) return { ok: false, reason: "Autopilot is paused for your account." };

  const yt = !!s.outputs.youtube?.enabled && opts.publish;
  const ig = !!s.outputs.instagram?.enabled && opts.publish;
  if ((yt || ig) && !s.publish_permission?.accepted_at) return { ok: false, reason: "No standing permission to publish is recorded.", pause: true };
  for (const [flag, svc] of [[yt, "youtube"], [ig, "instagram"]] as const) {
    if (!flag) continue;
    const { data: c } = await db.from("connected_accounts").select("status,allow_write").eq("user_id", s.user_id).eq("service", svc).maybeSingle();
    if (!c || c.status !== "active" || !c.allow_write) return { ok: false, reason: `${svc} is not connected, needs reconnecting, or write actions are switched off.`, pause: true };
  }

  const dup = await db.from("tasks").select("id").eq("user_id", s.user_id).eq("idempotency_key", opts.key).maybeSingle();
  if (dup.data) return { ok: false, reason: "Already started." };
  const { count: active } = await db.from("tasks").select("id", { count: "exact", head: true }).eq("user_id", s.user_id).in("status", ACTIVE);
  if ((active ?? 0) >= 3) return { ok: false, reason: "Too many tasks are running." };
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { count: today } = await db.from("schedule_runs").select("id", { count: "exact", head: true }).eq("schedule_id", s.id).gte("created_at", since);
  if ((today ?? 0) >= MAX_PER_DAY) return { ok: false, reason: `Limit of ${MAX_PER_DAY} runs per 24 hours reached.` };

  const privacy = ["private", "unlisted", "public"].includes(s.outputs.youtube?.privacy ?? "") ? s.outputs.youtube!.privacy! : "private";
  const steps: unknown[] = [{ title: "Write the script and render the video", tool: "make_video", needs_approval: false,
    args: { prompt: s.config.prompt, language: s.config.language ?? "en", seconds: s.config.seconds ?? 45, disclose_ai: s.config.disclose_ai !== false } }];
  if (yt) steps.push({ title: "Upload to YouTube", tool: "account", needs_approval: false, args: { service: "youtube", action: "upload", params: { file_id: "@last_video", privacy } } });
  if (ig) steps.push({ title: "Publish to Instagram", tool: "account", needs_approval: false, args: { service: "instagram", action: "publish", params: { file_id: "@last_video" } } });

  const stamp = new Intl.DateTimeFormat("en-GB", { timeZone: s.timezone, dateStyle: "medium" }).format(new Date());
  const { data: task, error } = await db.from("tasks").insert({
    user_id: s.user_id, idempotency_key: opts.key, title: `${s.name} · ${stamp}${opts.publish ? "" : " (test)"}`.slice(0, 120),
    instruction: `Scheduled video: ${s.config.prompt}`, mode: "video", plan: steps,
    provider: s.config.provider || null, model: s.config.model || null,
    checkpoint: {
      fileIds: [], schedule_id: s.id, limits: { max_steps: 6, max_minutes: 25, max_llm_calls: 12 },
      ...(yt || ig ? { autopilot: { authorized_at: s.publish_permission!.accepted_at, name: s.name, youtube: yt, instagram: ig, youtube_privacy: privacy } } : {}),
    },
  }).select("id").single();
  if (error || !task) return { ok: false, reason: "Could not create the task." };

  await db.from("schedule_runs").insert({ schedule_id: s.id, user_id: s.user_id, task_id: task.id, status: "queued", trigger: opts.trigger });
  await db.from("task_logs").insert({ task_id: task.id, user_id: s.user_id, level: "info", message: `Started by schedule “${s.name}”${yt || ig ? " with your standing permission to publish." : " (no publishing)."}` });
  await db.from("schedules").update({ last_run_at: new Date().toISOString(), last_task_id: task.id, last_status: "queued" }).eq("id", s.id);

  const res = await dispatchWorker(task.id, false, true);
  if (!res.ok) {
    await db.from("tasks").update({ status: "failed", error: `Could not start the worker. ${res.error}` }).eq("id", task.id);
    await db.from("schedule_runs").update({ status: "failed", error: res.error }).eq("task_id", task.id);
    return { ok: false, reason: res.error ?? "Could not start the worker." };
  }
  return { ok: true, taskId: task.id };
}
