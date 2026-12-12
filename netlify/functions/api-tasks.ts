import type { Config } from "@netlify/functions";
import { randomUUID } from "node:crypto";
import { handle, json, readJson, rateLimit, HttpError } from "./_lib/http.js";
import { requireUser } from "./_lib/supabase.js";
import { dispatchWorker } from "./_lib/github.js";

const MODES = ["auto", "research", "coding", "browser", "documents", "accounts", "video"] as const;
const ACTIVE = ["queued", "planning", "running"];

interface Body {
  action?: string;
  taskId?: string;
  title?: string;
  instruction?: string;
  mode?: string;
  provider?: string;
  model?: string;
  fileIds?: string[];
  idempotencyKey?: string;
  workflowId?: string;
  decision?: "approve" | "reject";
  payloadHash?: string;
  acknowledge?: boolean;
  deleteFiles?: boolean;
  confirm?: string;
  options?: Record<string, unknown>;
}

export default handle(async (req) => {
  const { user, db } = await requireUser(req);
  const uid = user.id;
  rateLimit(`tasks:${uid}`, 40, 60_000);
  const body = await readJson<Body>(req, 60_000);

  const getTask = async () => {
    if (!body.taskId || !/^[0-9a-f-]{36}$/i.test(body.taskId)) throw new HttpError(400, "Invalid task id.");
    const { data } = await db.from("tasks").select("*").eq("id", body.taskId).eq("user_id", uid).maybeSingle();
    if (!data) throw new HttpError(404, "Task not found.");
    return data;
  };

  const start = async (task: { id: string; mode: string }) => {
    const res = await dispatchWorker(task.id, task.mode === "browser" || task.mode === "auto", task.mode === "video" || task.mode === "auto");
    if (!res.ok) {
      await db.from("tasks").update({ status: "failed", error: `Could not start the worker. ${res.error}` }).eq("id", task.id);
    }
    return res;
  };

  switch (body.action) {
    case "create": {
      let instruction = (body.instruction ?? "").trim();
      let mode = body.mode ?? "auto";
      let title = (body.title ?? "").trim();
      if (body.workflowId) {
        const { data: wf } = await db.from("workflows").select("*").eq("id", body.workflowId).eq("user_id", uid).maybeSingle();
        if (!wf) throw new HttpError(404, "Workflow not found.");
        const def = (wf.definition ?? {}) as { instruction?: string; mode?: string };
        instruction = instruction || def.instruction || "";
        mode = def.mode ?? mode;
        title = title || wf.name;
      }
      if (instruction.length < 5 || instruction.length > 8000) throw new HttpError(400, "Describe the task in 5 to 8,000 characters.");
      if (!MODES.includes(mode as (typeof MODES)[number])) throw new HttpError(400, "Unknown mode.");
      title = (title || instruction.replace(/\s+/g, " ").slice(0, 70)).slice(0, 120);
      const key = (body.idempotencyKey || randomUUID()).slice(0, 80);

      const { data: dup } = await db.from("tasks").select("*").eq("user_id", uid).eq("idempotency_key", key).maybeSingle();
      if (dup) return json(200, { task: dup, duplicate: true });

      const since = new Date(Date.now() - 60_000).toISOString();
      const [{ count: recent }, { count: active }, { count: creds }] = await Promise.all([
        db.from("tasks").select("id", { count: "exact", head: true }).eq("user_id", uid).gte("created_at", since),
        db.from("tasks").select("id", { count: "exact", head: true }).eq("user_id", uid).in("status", ACTIVE),
        db.from("provider_credentials").select("id", { count: "exact", head: true }).eq("user_id", uid),
      ]);
      if ((recent ?? 0) >= 5) throw new HttpError(429, "You are creating tasks too quickly. Wait a minute.");
      if ((active ?? 0) >= 3) throw new HttpError(429, "You already have 3 tasks running. Wait for one to finish or cancel it.");
      if (!creds) throw new HttpError(400, "Add at least one provider API key in Models & Providers before running tasks.");

      let fileIds: string[] = [];
      if (Array.isArray(body.fileIds) && body.fileIds.length) {
        const ids = body.fileIds.filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 10);
        const { data: owned } = await db.from("files").select("id").eq("user_id", uid).in("id", ids);
        fileIds = (owned ?? []).map((f) => f.id as string);
      }
      const { data: prof } = await db.from("profiles").select("settings").eq("id", uid).maybeSingle();

      const { data: task, error } = await db.from("tasks").insert({
        user_id: uid, idempotency_key: key, title, instruction, mode,
        provider: body.provider || null, model: body.model || null,
        checkpoint: { fileIds, options: body.options ?? {}, limits: (prof?.settings as Record<string, unknown> | null)?.limits ?? {} },
      }).select("*").single();
      if (error || !task) throw new HttpError(500, "Could not create the task.");

      await db.from("task_logs").insert({ task_id: task.id, user_id: uid, level: "info", message: "Task queued. Starting worker on GitHub Actions…" });
      const res = await start(task);
      if (!res.ok) return json(502, { error: `Task saved but the worker could not start. ${res.error}`, taskId: task.id });
      return json(200, { task });
    }

    case "cancel": {
      const t = await getTask();
      if (["completed", "failed", "cancelled"].includes(t.status)) throw new HttpError(400, "This task has already finished.");
      const direct = t.status === "queued" || t.status === "waiting_for_approval";
      await db.from("tasks").update({
        cancel_requested: true, ...(direct ? { status: "cancelled", completed_at: new Date().toISOString() } : {}),
      }).eq("id", t.id);
      await db.from("task_logs").insert({ task_id: t.id, user_id: uid, level: "warn", message: "Cancellation requested by you." });
      return json(200, { ok: true });
    }

    case "approve": {
      const t = await getTask();
      if (t.status !== "waiting_for_approval") throw new HttpError(400, "This task is not waiting for approval.");
      if (body.decision !== "approve" && body.decision !== "reject") throw new HttpError(400, "Choose approve or reject.");
      // What you approve is exactly what runs: if the card carried a content hash, it must match the stored proposal.
      const pendingHash = (t.checkpoint?.pending_approval as { hash?: string } | undefined)?.hash;
      if (pendingHash && body.decision === "approve" && body.payloadHash !== pendingHash) {
        throw new HttpError(409, "The proposed action changed. Refresh the page and review it again.");
      }
      const checkpoint = { ...(t.checkpoint ?? {}), approval: { decision: body.decision, at: new Date().toISOString(), hash: body.payloadHash ?? null } };
      await db.from("tasks").update({ checkpoint, status: "queued", cancel_requested: false }).eq("id", t.id);
      await db.from("task_logs").insert({ task_id: t.id, user_id: uid, level: "info",
        message: body.decision === "approve" ? "You approved the pending action." : "You rejected the pending action." });
      const res = await start(t);
      if (!res.ok) return json(502, { error: res.error });
      return json(200, { ok: true });
    }

    case "retry": {
      const t = await getTask();
      const stalled = t.status === "running" && Date.now() - new Date(t.updated_at).getTime() > 8 * 60_000;
      const inflight = (t.checkpoint as { inflight_write?: unknown } | null)?.inflight_write;
      if (inflight && !body.acknowledge) throw new HttpError(409, "UNCERTAIN_WRITE: an upload, post or send may already have happened. Check the account first, then confirm to run it again.");
      if (inflight) { const cp = { ...(t.checkpoint ?? {}) } as Record<string, unknown>; delete cp.inflight_write; await db.from("tasks").update({ checkpoint: cp }).eq("id", t.id); }
      if (!["failed", "cancelled"].includes(t.status) && !stalled) throw new HttpError(400, "Only failed, cancelled or stalled tasks can be resumed.");
      const { count: active } = await db.from("tasks").select("id", { count: "exact", head: true }).eq("user_id", uid).in("status", ACTIVE);
      if ((active ?? 0) >= 3) throw new HttpError(429, "You already have 3 tasks running.");
      await db.from("tasks").update({
        status: "queued", error: null, cancel_requested: false, max_attempts: Math.max(t.max_attempts, t.attempt + 1), completed_at: null,
      }).eq("id", t.id);
      await db.from("task_logs").insert({ task_id: t.id, user_id: uid, level: "info", message: "Resuming from the last checkpoint." });
      const res = await start(t);
      if (!res.ok) return json(502, { error: res.error });
      return json(200, { ok: true });
    }

    case "delete": {
      const t = await getTask();
      if (ACTIVE.includes(t.status)) throw new HttpError(400, "Cancel the task before deleting it.");
      if (body.deleteFiles) {
        const { data: files } = await db.from("files").select("id,storage_path").eq("task_id", t.id).eq("user_id", uid).eq("kind", "generated");
        if (files?.length) {
          await db.storage.from("user-files").remove(files.map((f) => f.storage_path as string));
          await db.from("files").delete().in("id", files.map((f) => f.id as string));
        }
      }
      await db.from("tasks").delete().eq("id", t.id);
      return json(200, { ok: true });
    }

    case "wipe": {
      if (body.confirm !== "DELETE MY DATA") throw new HttpError(400, "Type DELETE MY DATA to confirm.");
      const { data: files } = await db.from("files").select("storage_path").eq("user_id", uid);
      const paths = (files ?? []).map((f) => f.storage_path as string);
      for (let i = 0; i < paths.length; i += 100) await db.storage.from("user-files").remove(paths.slice(i, i + 100));
      for (const table of ["files", "tasks", "conversations", "memories", "workflows", "usage_records", "proposals", "prompt_versions"]) {
        await db.from(table).delete().eq("user_id", uid);
      }
      return json(200, { ok: true });
    }

    default:
      throw new HttpError(400, "Unknown action.");
  }
});

export const config: Config = { path: "/api/tasks" };
