"""The make_video tool: script (LLM) -> voice + frames + ffmpeg -> mp4 saved as a generated file of this task."""
from __future__ import annotations

import re
import tempfile
from datetime import datetime, timezone

from . import render, tts as tts_mod
from .script import write_script


def make_video(run, args: dict, llm, tts_fn=None) -> str:
    cfg = {"prompt": str(args.get("prompt") or run.task["instruction"])[:1500], "language": args.get("language", "en"),
           "seconds": args.get("seconds", 45)}
    sched_id = (run.checkpoint or {}).get("schedule_id")
    recent: list[str] = []
    if sched_id:
        recent = [r["title"] for r in run.db.select("schedule_runs", schedule_id=f"eq.{sched_id}", order="created_at.desc", limit=15) if r.get("title")]
    script = write_script(llm, cfg, recent)
    run.log.private(f"Script ready: {script.title} ({len(script.scenes)} scenes)")

    with tempfile.TemporaryDirectory() as tmp:
        out = f"{tmp}/video.mp4"
        info = render.render_video([s.model_dump() for s in script.scenes], out, cfg["language"],
                                   tts=tts_fn if tts_fn is not None else tts_mod.synthesize, voice=args.get("voice"), log=run.log.private)
        if info["duration"] < 3 or info["codec"] != "h264" or (info["width"], info["height"]) != (render.W, render.H):
            raise RuntimeError("The rendered video failed the quality check.")
        data = open(out, "rb").read()
    slug = re.sub(r"[^a-z0-9]+", "-", script.title.lower()).strip("-")[:50] or "video"
    name = f"{datetime.now(timezone.utc):%Y-%m-%d}-{slug}.mp4"
    fid = run.save_file(name, data)
    if not fid:
        raise RuntimeError("The video could not be saved.")
    tags = " ".join(script.hashtags[:5])
    disclose = "\n\nAI-assisted video." if args.get("disclose_ai", True) else ""
    run.last_video_id = fid
    run.video_meta = {
        "title": script.title,
        "description": f"{script.description}\n\n{tags}{' #Shorts' if info['duration'] <= 60 else ''}{disclose}".strip()[:4900],
        "caption": f"{script.title}\n\n{tags}{disclose}"[:2200],
    }
    if sched_id:
        run.db.update("schedule_runs", {"task_id": run.task_id}, {"title": script.title})
    return (f"Video created: “{script.title}” ({info['duration']:.0f}s, {info['size'] // 1024} KB, "
            f"{'with voice-over' if info['voiced'] else 'silent, text on screen'}).\nScript:\n" + "\n".join(f"- {s.text}" for s in script.scenes))
