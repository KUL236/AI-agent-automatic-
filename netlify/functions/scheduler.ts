import type { Config } from "@netlify/functions";
import { adminClient } from "./_lib/supabase.js";
import { recoverTasks } from "./_lib/recover.js";
import { CATCH_UP_MS, computeNextRun, startScheduledRun, type ScheduleRow } from "./_lib/schedule.js";

/** Runs every 10 minutes (UTC cron): (1) restarts failed/interrupted tasks, (2) starts schedules that are due. */
export default async (): Promise<void> => {
  const db = adminClient();
  const now = new Date();
  try { const n = await recoverTasks(db); if (n) console.log(`auto-retried ${n} task(s)`); } catch (e) { console.error("recovery failed:", e instanceof Error ? e.message.slice(0, 160) : "unknown"); }
  const { data } = await db.from("schedules").select("*").eq("enabled", true).lte("next_run_at", now.toISOString()).limit(20);
  for (const s of (data ?? []) as ScheduleRow[]) {
    try {
      const dueAt = new Date(s.next_run_at as string);
      const next = computeNextRun(s.time_of_day, s.timezone, s.days, now);
      // Claim this run: only one invocation can move next_run_at forward, so a run never fires twice.
      const { data: claimed } = await db.from("schedules").update({ next_run_at: next.toISOString() }).eq("id", s.id).eq("next_run_at", s.next_run_at as string).select("id");
      if (!claimed?.length) continue;

      if (now.getTime() - dueAt.getTime() > CATCH_UP_MS) {
        await db.from("schedule_runs").insert({ schedule_id: s.id, user_id: s.user_id, status: "skipped", error: "Missed by more than 3 hours, so it was skipped." });
        continue;
      }
      const res = await startScheduledRun(db, s, { key: `sched:${s.id}:${dueAt.toISOString()}`, publish: true, trigger: "schedule" });
      if (!res.ok) {
        console.error(`schedule ${s.id} not started: ${res.reason}`);
        const pausing = !!res.pause;
        await db.from("schedule_runs").insert({ schedule_id: s.id, user_id: s.user_id, status: "skipped", error: res.reason.slice(0, 300) });
        if (pausing) await db.from("schedules").update({ enabled: false, paused_reason: res.reason.slice(0, 300) }).eq("id", s.id);
      }
    } catch (e) {
      console.error(`schedule ${s.id} failed:`, e instanceof Error ? e.message.slice(0, 200) : "unknown");
    }
  }
};

export const config: Config = { schedule: "*/10 * * * *" };
