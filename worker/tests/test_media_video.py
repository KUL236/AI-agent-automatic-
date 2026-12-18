"""Attached photos / mp4 clips / mp3 audio are accepted and used by the animated 2D video renderer."""
import json
import shutil
import subprocess

import pytest
from PIL import Image

from agent.main import run_task
from agent.providers import ADAPTERS, LLMResult
from agent.video import render
from conftest import MASTER, FakeDB, make_task
from agent.crypto import encrypt

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


@pytest.fixture(autouse=True)
def fast(monkeypatch):
    monkeypatch.setattr(render, "FPS", 8)
    monkeypatch.setattr("agent.video.tts.synthesize", lambda *a, **k: False)


def ff(*args):
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", *args], check=True)


@pytest.fixture
def media(tmp_path):
    Image.new("RGB", (900, 600), (20, 120, 200)).save(tmp_path / "photo.jpg")
    ff("-f", "lavfi", "-i", "testsrc2=s=320x240:r=10:d=2", "-f", "lavfi", "-i", "sine=f=440:d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(tmp_path / "clip.mp4"))
    ff("-f", "lavfi", "-i", "sine=f=220:d=4", "-c:a", "libmp3lame", str(tmp_path / "music.mp3"))
    ff("-f", "lavfi", "-i", "sine=f=330:d=9", "-c:a", "libmp3lame", str(tmp_path / "voice.mp3"))
    return tmp_path


SCENES = [
    {"kind": "title", "heading": "Hook", "text": "A short hook sentence for the video."},
    {"kind": "bullets", "heading": "Why", "text": "Three quick reasons.", "bullets": ["One", "Two", "Three"]},
    {"kind": "stat", "heading": "Number", "stat": "10x", "text": "Ten times faster than before."},
    {"kind": "quote", "heading": "Quote", "text": "A closing line worth remembering."},
]


def test_all_scene_kinds_aspects_music_and_voiceover(media):
    for aspect, size in (("vertical", (1080, 1920)), ("landscape", (1920, 1080)), ("square", (1080, 1080))):
        out = str(media / f"{aspect}.mp4")
        info = render.render_video(SCENES, out, aspect=aspect, music=str(media / "music.mp3"))
        assert (info["width"], info["height"]) == size and info["codec"] == "h264" and info["has_audio"] and info["duration"] > 8
    out = str(media / "vo.mp4")
    info = render.render_video(SCENES, out, voiceover=str(media / "voice.mp3"))
    assert abs(info["duration"] - 9) < 1.5 and info["has_audio"]        # the narration decides the length


def test_photo_and_clip_scenes(media):
    scenes = [{**SCENES[0], "media_path": str(media / "photo.jpg"), "media_kind": "image"},
              {**SCENES[1], "media_path": str(media / "clip.mp4"), "media_kind": "video"}, SCENES[3]]
    info = render.render_video(scenes, str(media / "mix.mp4"))
    assert info["codec"] == "h264" and info["duration"] > 8


def test_corrupt_image_is_a_clear_error(media):
    (media / "bad.jpg").write_bytes(b"not an image")
    with pytest.raises(render.VideoError, match="could not be read"):
        render.render_video([{**SCENES[0], "media_path": str(media / "bad.jpg"), "media_kind": "image"}], str(media / "x.mp4"))


def test_agent_task_uses_attached_photo_clip_and_music(monkeypatch, media):
    script = {"title": "My trip", "description": "d", "hashtags": ["trip"],
              "scenes": [{"kind": "title", "heading": "Hi", "text": "Welcome to my trip video.", "media": "photo.jpg"},
                         {"kind": "bullets", "heading": "Why", "text": "Three highlights today.", "bullets": ["Sea", "Food"]},
                         {"kind": "text", "heading": "Clip", "text": "Here is a short moment I filmed."},
                         {"kind": "text", "heading": "End", "text": "Thanks for watching this video."}]}
    plan = [{"title": "Make the video", "tool": "make_video", "args": {"prompt": "trip video", "language": "en", "seconds": 20}, "needs_approval": False}]
    db = FakeDB()
    db.insert("model_providers", {"user_id": "u1", "provider": "groq", "enabled": True, "priority": 10, "status": "connected", "settings": {}})
    db.insert("provider_credentials", {"user_id": "u1", "provider": "groq", "ciphertext": encrypt("gsk_test_key_123456", MASTER)})
    db.insert("profiles", {"id": "u1", "settings": {}})
    ids = []
    for n in ["photo.jpg", "clip.mp4", "music.mp3"]:
        path = f"u1/uploads/{n}"
        db.files[path] = (media / n).read_bytes()
        ids.append(db.insert("files", {"user_id": "u1", "name": n, "storage_path": path, "size_bytes": len(db.files[path]), "kind": "upload"})[0]["id"])
    task = make_task(db, mode="video", instruction="make a video from my photo and clip with my music", checkpoint={"fileIds": ids, "limits": {}})
    seen = {}

    def fake_chat(self, model, messages, *a, **k):
        system, user = messages[0]["content"], messages[-1]["content"]
        if "scripts for short vertical videos" in system:
            seen["script_prompt"] = user
            return LLMResult(json.dumps(script), "groq", model)
        if "ATTACHED FILES" in user and "plan" in system.lower():
            seen["planner_saw"] = user
            return LLMResult(json.dumps({"steps": plan}), "groq", model)
        return LLMResult('{"score":9,"completed":true,"issues":[],"suggestions":[]}', "groq", model)

    monkeypatch.setattr(ADAPTERS["groq"], "chat", fake_chat)
    monkeypatch.setattr("agent.main.Supabase", lambda: db)
    monkeypatch.setenv("SUPABASE_URL", "http://x")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "k")
    monkeypatch.setenv("ENCRYPTION_KEY", MASTER)
    run_task(task["id"])
    t = db.t["tasks"][0]
    assert t["status"] == "completed", t.get("error")
    assert "photo.jpg" in seen["script_prompt"] and "clip.mp4" in seen["script_prompt"]      # the script writer knows what was attached
    assert "music.mp3" not in seen["script_prompt"]                                             # audio is not offered as a scene background
    generated = [f for f in db.t["files"] if f["kind"] == "generated" and f["name"].endswith(".mp4")]
    assert generated, "the video was not saved"
    data = db.files[generated[0]["storage_path"]]
    open(media / "result.mp4", "wb").write(data)
    info = render.probe(str(media / "result.mp4"))
    assert info["codec"] == "h264" and info["has_audio"]
