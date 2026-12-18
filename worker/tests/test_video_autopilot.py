"""Scheduled daily video: real ffmpeg render, auto-approved upload limited to this task's own video, bookkeeping."""
import json
import shutil

import httpx
import pytest

from agent.accounts import base
from agent.crypto import encrypt
from agent.main import run_task
from agent.providers import ADAPTERS, LLMResult
from agent.video import render, script as script_mod
from conftest import MASTER, FakeDB, make_task

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

SCRIPT = {"title": "Honey never spoils", "description": "A quick fact. Visit http://spam.example now",
          "hashtags": ["facts", "#science"],
          "scenes": [{"heading": "Hook", "text": "Did you know honey never spoils? Check https://x.example"},
                     {"heading": "Why", "text": "Low water and natural acidity stop bacteria from growing."},
                     {"heading": "Proof", "text": "Edible honey was found in ancient Egyptian tombs."},
                     {"heading": "End", "text": "Follow for one new fact every day."}]}

PLAN = [
    {"title": "Write and render the video", "tool": "make_video", "args": {"prompt": "daily science facts", "language": "en", "seconds": 30}, "needs_approval": False},
    {"title": "Upload to YouTube", "tool": "account", "args": {"service": "youtube", "action": "upload", "params": {"file_id": "@last_video", "privacy": "private"}}, "needs_approval": False},
]


class FakeYouTube:
    def __init__(self):
        self.uploads = []

    def handler(self, req: httpx.Request):
        url = str(req.url)
        if url.startswith("https://oauth2.googleapis.com/token"):
            return httpx.Response(200, json={"access_token": "AT-1"})
        if url.startswith("https://www.googleapis.com/upload/youtube/v3/videos") and req.method == "POST":
            self.meta = json.loads(req.content)
            return httpx.Response(200, headers={"location": "https://up.example/s1"})
        if url.startswith("https://up.example/s1"):
            self.uploads.append(len(req.content))
            return httpx.Response(200, json={"id": "vid42"})
        return httpx.Response(404, json={"error": {"message": url}})


@pytest.fixture
def yt(monkeypatch):
    y = FakeYouTube()
    monkeypatch.setattr(base, "_factory", lambda: httpx.Client(transport=httpx.MockTransport(y.handler)))
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "cid")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "cs")
    monkeypatch.setattr("agent.video.tts.synthesize", lambda *a, **k: False)   # silent: no network in tests
    monkeypatch.setattr(render, "FPS", 8)                                      # same pipeline, 4x faster tests
    return y


def setup(monkeypatch, autopilot=True, privacy="private", good_script=True, plan=None, sched_id="s1", keep=14):
    db = FakeDB()
    db.insert("model_providers", {"user_id": "u1", "provider": "groq", "enabled": True, "priority": 10, "status": "connected", "settings": {}})
    db.insert("provider_credentials", {"user_id": "u1", "provider": "groq", "ciphertext": encrypt("gsk_test_key_123456", MASTER)})
    db.insert("profiles", {"id": "u1", "settings": {}})
    db.insert("connected_accounts", {"user_id": "u1", "service": "youtube", "status": "active", "allow_write": True})
    db.insert("account_credentials", {"user_id": "u1", "service": "youtube", "ciphertext": encrypt(json.dumps({"refresh_token": "RT"}), MASTER)})
    db.insert("schedules", {"id": sched_id, "user_id": "u1", "enabled": True, "consecutive_failures": 0, "config": {"keep_videos": keep}})
    ap = {"authorized_at": "2026-12-11T00:00:00Z", "name": "Daily facts", "youtube": True, "instagram": False, "youtube_privacy": privacy} if autopilot else None
    task = make_task(db, mode="video", instruction="Scheduled video", plan=plan or PLAN,
                     checkpoint={"fileIds": [], "limits": {}, "schedule_id": sched_id, **({"autopilot": ap} if ap else {})})
    db.insert("schedule_runs", {"schedule_id": sched_id, "user_id": "u1", "task_id": task["id"], "status": "queued"})

    def fake_chat(self, model, messages, *a, **k):
        system = messages[0]["content"]
        if "scripts for short vertical videos" in system:
            return LLMResult(json.dumps(SCRIPT) if good_script else "not json at all", "groq", model)
        return LLMResult('{"score":9,"completed":true,"issues":[],"suggestions":[]}', "groq", model)

    monkeypatch.setattr(ADAPTERS["groq"], "chat", fake_chat)
    monkeypatch.setattr("agent.main.Supabase", lambda: db)
    monkeypatch.setenv("SUPABASE_URL", "http://x")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "k")
    monkeypatch.setenv("ENCRYPTION_KEY", MASTER)
    return db, task


def test_script_is_cleaned_and_validated():
    s = script_mod.Script.model_validate(SCRIPT)
    assert "http" not in s.scenes[0].text and "http" not in s.description
    assert s.hashtags == ["#facts", "#science"]
    with pytest.raises(Exception):
        script_mod.Script.model_validate({"title": "x y z", "scenes": SCRIPT["scenes"][:2]})


def test_scheduled_run_makes_and_uploads_without_asking(monkeypatch, yt):
    db, task = setup(monkeypatch)
    assert run_task(task["id"]) == 0
    t = db.t["tasks"][0]
    assert t["status"] == "completed" and "pending_approval" not in (t["checkpoint"] or {})
    vids = [f for f in db.t["files"] if f["name"].endswith(".mp4")]
    assert len(vids) == 1 and vids[0]["kind"] == "generated" and vids[0]["task_id"] == task["id"]
    assert yt.meta["status"]["privacyStatus"] == "private" and yt.meta["snippet"]["title"] == "Honey never spoils"
    assert "#Shorts" in yt.meta["snippet"]["description"] and "AI-assisted" in yt.meta["snippet"]["description"]
    assert yt.uploads and yt.uploads[0] > 10_000                       # a real video file was sent
    assert any("Auto-approved by schedule" in a["summary"] for a in db.t["account_actions"])
    info = render.probe  # sanity: stored bytes are a valid 1080x1920 h264 mp4
    path = "/tmp/_stored.mp4"
    open(path, "wb").write(db.files[vids[0]["storage_path"]])
    p = info(path)
    assert (p["width"], p["height"], p["codec"]) == (1080, 1920, "h264")
    assert db.t["schedule_runs"][0]["status"] == "completed" and db.t["schedule_runs"][0]["title"] == "Honey never spoils"
    assert db.t["schedules"][0]["consecutive_failures"] == 0
    assert db.t["memories"] if "memories" in db.t else True


def test_without_standing_authorisation_it_asks_first(monkeypatch, yt):
    db, task = setup(monkeypatch, autopilot=False)
    assert run_task(task["id"]) == 0
    t = db.t["tasks"][0]
    assert t["status"] == "waiting_for_approval" and yt.uploads == []
    assert t["checkpoint"]["pending_approval"]["payload"]["preview"]["Title"] == "Honey never spoils"


def test_autopilot_cannot_publish_a_foreign_file(monkeypatch, yt):
    plan = [{"title": "Upload other file", "tool": "account", "args": {"service": "youtube", "action": "upload",
             "params": {"file_id": "5d0c1b7e-8f3a-4c1e-9a52-0b6f2f8d1a11", "title": "Mine", "description": "d", "privacy": "private"}}}]
    db, task = setup(monkeypatch, plan=plan)
    db.insert("files", {"id": "5d0c1b7e-8f3a-4c1e-9a52-0b6f2f8d1a11", "user_id": "u1", "task_id": None, "name": "private-holiday.mp4", "storage_path": "u1/uploads/x.mp4", "kind": "upload", "size_bytes": 10})
    db.files["u1/uploads/x.mp4"] = b"0" * 10
    run_task(task["id"])
    assert db.t["tasks"][0]["status"] == "waiting_for_approval" and yt.uploads == []


def test_autopilot_privacy_must_match_authorisation(monkeypatch, yt):
    plan = [PLAN[0], {**PLAN[1], "args": {**PLAN[1]["args"], "params": {"file_id": "@last_video", "privacy": "public"}}}]
    db, task = setup(monkeypatch, plan=plan, privacy="private")
    run_task(task["id"])
    assert db.t["tasks"][0]["status"] == "waiting_for_approval" and yt.uploads == []


def test_two_failures_pause_the_schedule(monkeypatch, yt):
    db, task = setup(monkeypatch, good_script=False)
    assert run_task(task["id"]) == 1
    assert db.t["schedules"][0]["consecutive_failures"] == 1 and db.t["schedules"][0]["enabled"] is True
    t2 = make_task(db, mode="video", instruction="again", plan=PLAN, checkpoint={"fileIds": [], "limits": {}, "schedule_id": "s1"})
    db.insert("schedule_runs", {"schedule_id": "s1", "user_id": "u1", "task_id": t2["id"], "status": "queued"})
    run_task(t2["id"])
    s = db.t["schedules"][0]
    assert s["enabled"] is False and "2 failed runs" in s["paused_reason"]


def test_old_videos_are_deleted_to_save_storage(monkeypatch, yt):
    db, task = setup(monkeypatch, keep=1)
    for i in range(3):   # three older finished runs, each with a stored video
        t = make_task(db, status="completed", checkpoint={"schedule_id": "s1"})
        db.insert("schedule_runs", {"schedule_id": "s1", "user_id": "u1", "task_id": t["id"], "status": "completed", "title": f"old{i}"})
        db.insert("files", {"id": f"f{i}", "user_id": "u1", "task_id": t["id"], "name": f"old{i}.mp4", "storage_path": f"u1/generated/{t['id']}/old{i}.mp4", "kind": "generated"})
        db.files[f"u1/generated/{t['id']}/old{i}.mp4"] = b"x"
    run_task(task["id"])
    names = [f["name"] for f in db.t["files"] if f["name"].endswith(".mp4")]
    assert len(names) == 1                       # only the newest video is kept (keep_videos=1)
