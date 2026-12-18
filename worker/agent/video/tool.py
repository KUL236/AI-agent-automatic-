"""The make_video tool: script (LLM or the user's own) -> animated scenes + voice + music + attached photos/clips -> mp4 saved as a file of this task."""
from __future__ import annotations

import re
import tempfile
from datetime import datetime, timezone

from . import render, tts as tts_mod
from .script import write_script

MAX_MEDIA_BYTES = 50 * 1024 * 1024
MAX_VOICEOVER_SECONDS = 420


def _ext(name: str) -> str:
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


def _find(media: list[dict], wanted: str, kinds: tuple[str, ...]) -> dict | None:
    wanted = (wanted or "").strip().lower()
    pool = [m for m in media if m["kind"] in kinds]
    for m in pool:
        if m["name"].lower() == wanted:
            return m
    stem = re.sub(r"\.[a-z0-9]+$", "", wanted)
    for m in pool:
        if stem and stem in m["name"].lower():
            return m
    return None


def _download(run, m: dict, tmp: str, n: int) -> str:
    if (m.get("size") or 0) > MAX_MEDIA_BYTES:
        raise RuntimeError(f"{m['name']} is larger than 50 MB.")
    data = run.db.download(m["storage_path"])
    if len(data) > MAX_MEDIA_BYTES:
        raise RuntimeError(f"{m['name']} is larger than 50 MB.")
    path = f"{tmp}/media{n}.{_ext(m['name']) or 'bin'}"      # our own name: the user's file name never reaches a command line
    with open(path, "wb") as f:
        f.write(data)
    info = render.probe(path)
    ok = {"image": True, "video": info["has_video"], "audio": info["has_audio"]}[m["kind"]] if m["kind"] != "image" else True
    if not ok:
        raise RuntimeError(f"{m['name']} is not a valid {m['kind']} file.")
    return path


def make_video(run, args: dict, llm, tts_fn=None) -> str:
    cfg = {"prompt": str(args.get("prompt") or run.task["instruction"])[:1500], "language": args.get("language", "en"),
           "seconds": args.get("seconds", 45), "script": str(args.get("script") or "")[:6000]}
    aspect = args.get("aspect") if args.get("aspect") in render.ASPECTS else "vertical"
    media = list(getattr(run, "media", []) or [])
    visual = [m for m in media if m["kind"] in ("image", "video")]
    audio_files = [m for m in media if m["kind"] == "audio"]
    sched_id = (run.checkpoint or {}).get("schedule_id")
    recent: list[str] = []
    if sched_id:
        recent = [r["title"] for r in run.db.select("schedule_runs", schedule_id=f"eq.{sched_id}", order="created_at.desc", limit=15) if r.get("title")]
    script = write_script(llm, cfg, recent, [m["name"] for m in visual])
    run.log.private(f"Script ready: {script.title} ({len(script.scenes)} scenes)")

    with tempfile.TemporaryDirectory() as tmp:
        scenes = [s.model_dump() for s in script.scenes]
        # ---- photos / clips: honour the model's choice, then spread any unused attachment over the scenes
        used: dict[str, str] = {}
        for sc in scenes:
            m = _find(visual, sc.get("media", ""), ("image", "video")) if sc.get("media") else None
            if m and m["id"] not in used:
                used[m["id"]] = ""
                sc["_media"] = m
        for m in visual:
            if m["id"] in used:
                continue
            free = [i for i, sc in enumerate(scenes) if "_media" not in sc]
            if not free:
                break
            pick = free[min(len(free) - 1, round(len(free) * (len(used) / max(1, len(visual)))))] if len(free) > 1 else free[0]
            scenes[pick]["_media"] = m
            used[m["id"]] = ""
        n = 0
        for sc in scenes:
            m = sc.pop("_media", None)
            sc.pop("media", None)
            if m:
                n += 1
                sc["media_path"] = _download(run, m, tmp, n)
                sc["media_kind"] = m["kind"]
                sc["media_name"] = m["name"]

        # ---- audio: music under the voice, or the user's own narration
        mode = args.get("audio_mode") if args.get("audio_mode") in ("music", "voiceover") else "music"
        chosen = _find(audio_files, str(args.get("audio") or ""), ("audio",)) if args.get("audio") else (audio_files[0] if audio_files else None)
        music = voiceover = None
        if chosen:
            path = _download(run, chosen, tmp, 90)
            if mode == "voiceover":
                if render.probe(path)["duration"] > MAX_VOICEOVER_SECONDS:
                    raise RuntimeError("The voice-over audio is longer than 7 minutes.")
                voiceover = path
            else:
                music = path

        out = f"{tmp}/video.mp4"
        info = render.render_video(scenes, out, cfg["language"], tts=tts_fn if tts_fn is not None else tts_mod.synthesize, voice=args.get("voice"),
                                   log=run.log.private, aspect=aspect, music=music, voiceover=voiceover)
        if info["duration"] < 3 or info["codec"] != "h264" or (info["width"], info["height"]) != tuple(info["size_px"]):
            raise RuntimeError("The rendered video failed the quality check.")
        data = open(out, "rb").read()
    slug = re.sub(r"[^a-z0-9]+", "-", script.title.lower()).strip("-")[:50] or "video"
    name = f"{datetime.now(timezone.utc):%Y-%m-%d}-{slug}.mp4"
    fid = run.save_file(name, data)
    if not fid:
        raise RuntimeError("The video could not be saved.")
    tags = " ".join(script.hashtags[:5])
    disclose = "\n\nAI-assisted video." if args.get("disclose_ai", True) else ""
    shorts = " #Shorts" if (aspect == "vertical" and info["duration"] <= 60) else ""
    run.last_video_id = fid
    run.video_meta = {
        "title": script.title,
        "description": f"{script.description}\n\n{tags}{shorts}{disclose}".strip()[:4900],
        "caption": f"{script.title}\n\n{tags}{disclose}"[:2200],
    }
    if sched_id:
        run.db.update("schedule_runs", {"task_id": run.task_id}, {"title": script.title})
    extras = []
    if n:
        extras.append(f"{n} attached photo/clip scene(s)")
    if voiceover:
        extras.append("your own voice-over")
    elif music:
        extras.append("background music")
    voice = "your voice-over" if voiceover else "with voice-over" if info["voiced"] else "silent, text on screen"
    return (f"Video created: “{script.title}” ({info['duration']:.0f}s, {aspect}, {info['size'] // 1024} KB, {voice}"
            f"{', ' + ', '.join(extras) if extras and not voiceover else (', ' + ', '.join(e for e in extras if e != 'your own voice-over') if len(extras) > 1 else '')}).\n"
            "Script:\n" + "\n".join(f"- {s.text}" for s in script.scenes))
