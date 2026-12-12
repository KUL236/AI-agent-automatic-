import type { Config } from "@netlify/functions";
import { handle, json, readJson, rateLimit, HttpError } from "./_lib/http.js";
import { requireUser } from "./_lib/supabase.js";
import { computeNextRun, startScheduledRun, validTimezone, type ScheduleRow } from "./_lib/schedule.js";

interface Body {
  action?: string; id?: string; name?: string; prompt?: string; language?: string; seconds?: number; time?: string; timezone?: string;
  days?: number[]; youtube?: boolean; youtubePrivacy?: string; instagram?: boolean; authorize?: boolean;
  provider?: string; model?: string; enabled?: boolean; publish?: boolean;
}

const MAX_SCHEDULES = 5;

export default handle(async (req) => {
  const { user, db } = await requireUser(req);
  rateLimit(`sched:${user.id}`, 30, 60_000);
  const b = await readJson<Body>(req, 10_000);
  const uid = user.id;

  const mine = async (id?: string) => {
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, "Invalid schedule.");
    const { data } = await db.from("schedules").select("*").eq("id", id).eq("user_id", uid).maybeSingle();
    if (!data) throw new HttpError(404, "Schedule not found.");
    return data as ScheduleRow;
  };

  switch (b.action) {
    case "save": {
      const name = (b.name ?? "").trim(), prompt = (b.prompt ?? "").trim();
      if (name.length < 2 || name.length > 60) throw new HttpError(400, "Name must be 2 to 60 characters.");
      if (prompt.length < 10 || prompt.length > 1500) throw new HttpError(400, "Describe the video idea in 10 to 1,500 characters.");
      const language = b.language === "hi" ? "hi" : "en";
      const seconds = Math.max(20, Math.min(Math.round(Number(b.seconds) || 45), 90));
      if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(b.time ?? "")) throw new HttpError(400, "Time must look like 18:30.");
      const timezone = b.timezone ?? "UTC";
      if (!validTimezone(timezone)) throw new HttpError(400, "Unknown time zone.");
      const days = Array.from(new Set((b.days ?? []).map(Number))).filter((d) => d >= 0 && d <= 6);
      if (!days.length) throw new HttpError(400, "Pick at least one day.");
      const privacy = ["private", "unlisted", "public"].includes(b.youtubePrivacy ?? "") ? b.youtubePrivacy! : "private";
      const publishing = !!b.youtube || !!b.instagram;

      for (const [flag, svc] of [[b.youtube, "youtube"], [b.instagram, "instagram"]] as const) {
        if (!flag) continue;
        const { data: c } = await db.from("connected_accounts").select("status,allow_write").eq("user_id", uid).eq("service", svc).maybeSingle();
        if (!c || c.status !== "active") throw new HttpError(400, `Connect ${svc} first (Connected Accounts).`);
        if (!c.allow_write) throw new HttpError(400, `Switch on "Allow the agent to propose writes" for ${svc} first (Connected Accounts).`);
      }
      let existing: ScheduleRow | null = null;
      if (b.id) existing = await mine(b.id);
      else {
        const { count } = await db.from("schedules").select("id", { count: "exact", head: true }).eq("user_id", uid);
        if ((count ?? 0) >= MAX_SCHEDULES) throw new HttpError(400, `You can have up to ${MAX_SCHEDULES} schedules.`);
      }
      // Standing permission: must be given explicitly, is stored with the time you gave it, and is re-asked when publishing options change.
      let authorization = existing?.publish_permission ?? null;
      const prevOut = existing?.outputs ?? {};
      const widened = publishing && (!!b.youtube && (!prevOut.youtube?.enabled || privacy !== (prevOut.youtube?.privacy ?? "private")) || !!b.instagram && !prevOut.instagram?.enabled);
      if (publishing && (!authorization || widened)) {
        if (!b.authorize) throw new HttpError(400, "Tick the box to confirm you allow automatic publishing for this schedule.");
        authorization = { accepted_at: new Date().toISOString() };
      }
      if (!publishing) authorization = null;

      const row = {
        user_id: uid, name, kind: "video", enabled: b.enabled ?? existing?.enabled ?? true,
        config: { prompt, language, seconds, provider: b.provider || undefined, model: b.model || undefined, keep_videos: 14, disclose_ai: true },
        time_of_day: b.time!, timezone, days,
        outputs: { youtube: { enabled: !!b.youtube, privacy }, instagram: { enabled: !!b.instagram } },
        publish_permission: authorization, paused_reason: null, consecutive_failures: 0,
        next_run_at: computeNextRun(b.time!, timezone, days, new Date()).toISOString(),
      };
      const res = existing ? await db.from("schedules").update(row).eq("id", existing.id).select("*").single() : await db.from("schedules").insert(row).select("*").single();
      if (res.error) throw new HttpError(500, "Could not save the schedule.");
      return json(200, { schedule: res.data });
    }

    case "toggle": {
      const s = await mine(b.id);
      const enable = !!b.enabled;
      const patch: Record<string, unknown> = { enabled: enable };
      if (enable) Object.assign(patch, { paused_reason: null, consecutive_failures: 0, next_run_at: computeNextRun(s.time_of_day, s.timezone, s.days, new Date()).toISOString() });
      await db.from("schedules").update(patch).eq("id", s.id);
      return json(200, { ok: true });
    }

    case "delete": {
      const s = await mine(b.id);
      await db.from("schedules").delete().eq("id", s.id);
      return json(200, { ok: true });
    }

    case "run": {
      const s = await mine(b.id);
      const res = await startScheduledRun(db, s, { key: `sched-manual:${s.id}:${Date.now()}`, publish: !!b.publish, trigger: "manual" });
      if (!res.ok) throw new HttpError(400, res.reason);
      return json(200, { taskId: res.taskId });
    }

    case "pauseAll": {
      const { data: prof } = await db.from("profiles").select("settings").eq("id", uid).maybeSingle();
      await db.from("profiles").update({ settings: { ...(prof?.settings ?? {}), autopilot_paused: !!b.enabled } }).eq("id", uid);
      return json(200, { ok: true });
    }

    default:
      throw new HttpError(400, "Unknown action.");
  }
});

export const config: Config = { path: "/api/schedules" };
