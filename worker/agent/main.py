"""Entry point used by GitHub Actions:  python -m agent.main --task-id <uuid>"""
from __future__ import annotations

import argparse
import os
import sys
import time

from .accounts.manager import AccountManager
from .db import Supabase, TaskLog
from .graph import build_graph, load_attached, load_memory
from .prompts import load_prompts
from .providers import ModelRouter
from .runtime import Run
from .util import now_iso, redact, register_secret


def clamp(v, lo, hi, default):
    try:
        return max(lo, min(hi, int(v)))
    except (TypeError, ValueError):
        return default


def _run_task(task_id: str) -> int:
    db = Supabase()
    register_secret(db.key)
    # Keys are tried in order, like the Netlify functions: ENCRYPTION_KEY, then the service role key
    # (which encrypted keys saved before ENCRYPTION_KEY was set).
    master = [k for k in (os.environ.get("ENCRYPTION_KEY", "").strip(), db.key) if k]
    for k in master:
        register_secret(k)

    task = db.one("tasks", id=f"eq.{task_id}")
    if not task:
        print("Task not found.")
        return 1
    log = TaskLog(db, task_id, task["user_id"])
    if task["status"] in ("completed", "cancelled"):
        log.log(f"Task is already {task['status']}; nothing to do.")
        return 0
    cp = task.get("checkpoint") or {}
    if task["status"] == "waiting_for_approval" and not cp.get("approval"):
        log.log("Still waiting for your approval; exiting.")
        return 0

    attempt = task["attempt"] + 1
    if attempt > task["max_attempts"]:
        log.patch(status="failed", error="Maximum number of attempts reached. Use Resume to try again.", completed_at=now_iso())
        return 1
    log.patch(status="running" if task.get("plan") else "planning", attempt=attempt, error=None,
              started_at=task.get("started_at") or now_iso(), completed_at=None)
    log.log(f"Worker started (attempt {attempt}/{task['max_attempts']}).")

    limits = cp.get("limits") or {}
    max_steps = clamp(limits.get("max_steps"), 3, 15, 10)
    minutes = clamp(limits.get("max_minutes"), 3, 28, 22)
    router = ModelRouter(db, task["user_id"], task_id, master, max_calls=clamp(limits.get("max_llm_calls"), 5, 80, 40),
                         pinned=(task.get("provider"), task.get("model")))
    run = Run(db=db, log=log, router=router, task=task, user_id=task["user_id"], prompts=load_prompts(db, task["user_id"]),
              deadline=time.time() + minutes * 60, max_steps=max_steps, checkpoint=cp)
    run.accounts = AccountManager(db, task["user_id"], master, task_id)
    run.sources = cp.get("sources", [])
    run.generated = cp.get("generated", [])
    run.report_md = cp.get("report_md", "")

    try:
        load_attached(run)
        load_memory(run)
        graph = build_graph(run)
        init = {"plan": task.get("plan") or [], "idx": cp.get("idx", 0), "results": cp.get("results", {})}
        final = graph.invoke(init, config={"recursion_limit": max_steps * 2 + 20})
        if final.get("paused"):
            return 0
        if final.get("stop") == "cancelled":
            log.patch(status="cancelled", completed_at=now_iso())
            log.log("Task cancelled.", "warn")
        elif final.get("stop") == "timeout":
            log.patch(status="failed", completed_at=now_iso(),
                      error="Time limit for one run reached. Progress is saved. Press Resume to continue from the last checkpoint.")
            log.log("Time limit reached. Checkpoint saved.", "warn")
            return 1
        return 0
    except Exception as e:  # never leave a task stuck in 'running'
        msg = redact(f"{type(e).__name__}: {e}", 600)
        log.log(f"Task failed: {msg}", "error")
        log.patch(status="failed", error=msg, completed_at=now_iso())
        return 1


def after_run(task_id: str) -> None:
    """If a schedule started this task: record the result, auto-pause after repeated failures, trim old videos."""
    try:
        db = Supabase()
        task = db.one("tasks", id=f"eq.{task_id}")
        sid = ((task or {}).get("checkpoint") or {}).get("schedule_id")
        if not task or not sid or task["status"] not in ("completed", "failed", "cancelled"):
            return
        ok = task["status"] == "completed"
        db.update("schedule_runs", {"task_id": task_id}, {"status": task["status"], "error": None if ok else (task.get("error") or "")[:300]})
        sch = db.one("schedules", id=f"eq.{sid}")
        if not sch:
            return
        fails = 0 if ok else sch.get("consecutive_failures", 0) + 1
        patch = {"consecutive_failures": fails, "last_status": task["status"]}
        if fails >= 2:
            patch.update(enabled=False, paused_reason="Paused automatically after 2 failed runs in a row. Check the last task, then turn the schedule back on.")
        db.update("schedules", {"id": sid}, patch)
        keep = int((sch.get("config") or {}).get("keep_videos", 14))
        runs = [r for r in db.select("schedule_runs", schedule_id=f"eq.{sid}", order="created_at.desc", limit=200) if r.get("task_id")]
        for r in runs[keep:]:
            old = [f for f in db.select("files", task_id=f"eq.{r['task_id']}", kind="eq.generated") if str(f["name"]).endswith(".mp4")]
            db.remove_files([f["storage_path"] for f in old])
            for f in old:
                db.delete("files", {"id": f["id"]})
    except Exception as e:  # bookkeeping must never mask the task result
        print(f"schedule bookkeeping skipped: {type(e).__name__}")


def run_task(task_id: str) -> int:
    code = _run_task(task_id)
    after_run(task_id)
    return code


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--task-id", required=True)
    args = ap.parse_args()
    for var in ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"):
        if not os.environ.get(var):
            print(f"Missing environment variable {var}")
            sys.exit(2)
    sys.exit(run_task(args.task_id))


if __name__ == "__main__":
    main()
