import type { SupabaseClient } from "@supabase/supabase-js";
import { dispatchWorker } from "./github.js";

export const MAX_AUTO_RETRIES = 3;
const STALL_MS = 12 * 60_000;       // a "running" task silent for 12 minutes was interrupted (GitHub stopped the job, etc.)
const QUEUED_STUCK_MS = 15 * 60_000;

/** Needs the user (or a fix), so retrying would only repeat the same failure. Checked first. */
const NEEDS_HUMAN = /not connected|reconnect|switched off|permission|approval|UNCERTAIN_WRITE|No usable provider|api key|invalid|limit of|daily limit|expired or was revoked|captcha|not supported|too large|not found|refus|blocked|does not match|unauthori[sz]ed|forbidden|401|403|Maximum number of attempts/i;
/** Temporary trouble that often disappears by itself. */
const TRANSIENT = /timed out|timeout|time limit|all providers failed|rate limit|429|\b5\d\d\b|network|interrupted|connection|unavailable|overloaded|temporar|try again|ffmpeg|stalled|did not finish/i;

export function isTransient(error: string | null | undefined): boolean {
  const e = error ?? "";
  if (NEEDS_HUMAN.test(e)) return false;
  return TRANSIENT.test(e);
}
/** 3, 6, 12 minutes after the failure. */
export const retryDelayMs = (n: number) => 3 * 60_000 * 2 ** Math.min(n, 4);

interface TaskRow {
  id: string; user_id: string; mode: string; status: string; error: string | null; auto_retries: number; attempt: number; max_attempts: number;
  updated_at: string; cancel_requested: boolean; checkpoint: { inflight_write?: unknown } | null;
}

export async function recoverTasks(db: SupabaseClient): Promise<number> {
  const now = Date.now();
  const { data } = await db.from("tasks").select("id,user_id,mode,status,error,auto_retries,attempt,max_attempts,updated_at,cancel_requested,checkpoint")
    .in("status", ["failed", "running", "planning", "queued"]).eq("cancel_requested", false).lt("auto_retries", MAX_AUTO_RETRIES)
    .gte("updated_at", new Date(now - 6 * 3600_000).toISOString()).limit(30);
  let n = 0;
  const optOut = new Map<string, boolean>();
  for (const t of (data ?? []) as TaskRow[]) {
    const idle = now - new Date(t.updated_at).getTime();
    let reason = "";
    if (t.status === "failed") {
      if (!isTransient(t.error) || idle < retryDelayMs(t.auto_retries)) continue;
      reason = (t.error ?? "").slice(0, 120);
    } else if (t.status === "queued") {
      if (idle < QUEUED_STUCK_MS) continue;
      reason = "the worker never started";
    } else {
      if (idle < STALL_MS) continue;
      reason = "the run was interrupted";
    }
    if (t.checkpoint?.inflight_write) continue; // an upload/post may or may not have happened: only a human decides
    if (!optOut.has(t.user_id)) {
      const { data: p } = await db.from("profiles").select("settings").eq("id", t.user_id).maybeSingle();
      optOut.set(t.user_id, (p?.settings as { auto_retry?: boolean } | null)?.auto_retry === false);
    }
    if (optOut.get(t.user_id)) continue;

    // Claim it: only one invocation may retry a given attempt.
    const { data: claimed } = await db.from("tasks").update({
      status: "queued", error: null, completed_at: null, auto_retries: t.auto_retries + 1, last_auto_retry_at: new Date().toISOString(),
      max_attempts: Math.max(t.max_attempts, t.attempt + 1),
    }).eq("id", t.id).eq("updated_at", t.updated_at).select("id");
    if (!claimed?.length) continue;
    await db.from("task_logs").insert({ task_id: t.id, user_id: t.user_id, level: "warn",
      message: `Automatic retry ${t.auto_retries + 1} of ${MAX_AUTO_RETRIES}: ${reason}. Continuing from the last saved step.` });
    const res = await dispatchWorker(t.id, t.mode === "browser" || t.mode === "auto", t.mode === "video" || t.mode === "auto");
    if (!res.ok) await db.from("tasks").update({ status: "failed", error: `Could not restart the worker. ${res.error}` }).eq("id", t.id);
    n++;
  }
  return n;
}
