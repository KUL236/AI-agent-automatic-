"""Regression tests for the bugs seen in production: invented file ids, invalid URLs in plans,
Google keys missing in GitHub, and user-defined (custom) AI providers."""
import json
import shutil

import httpx
import pytest

from agent.accounts import base
from agent.accounts.manager import AccountManager
from agent.crypto import encrypt
from agent.graph import sanitize_plan
from agent.main import run_task
from agent.providers import ADAPTERS, CustomAdapter, LLMResult, ModelRouter, ProviderError, custom_def
from conftest import MASTER, FakeDB
from test_video_autopilot import PLAN, setup, yt  # noqa: F401  (yt is a fixture)

needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


def upload_plan(file_id):
    return [PLAN[0], {**PLAN[1], "args": {**PLAN[1]["args"], "params": {"file_id": file_id, "privacy": "private"}}}]


@needs_ffmpeg
@pytest.mark.parametrize("placeholder", ["@video_file_id", "last_video", "video.mp4", "@last_video"])
def test_invented_file_placeholders_resolve_to_the_real_video(monkeypatch, yt, placeholder):   # noqa: F811
    db, task = setup(monkeypatch, plan=upload_plan(placeholder))
    assert run_task(task["id"]) == 0
    assert db.t["tasks"][0]["status"] == "completed"
    assert yt.uploads and yt.uploads[0] > 10_000


@needs_ffmpeg
def test_upload_without_any_video_gives_a_clear_error_not_a_database_400(monkeypatch, yt):   # noqa: F811
    plan = [{**PLAN[1], "args": {**PLAN[1]["args"], "params": {"file_id": "@video_file_id", "title": "T", "description": "d", "privacy": "private"}}}]
    db, task = setup(monkeypatch, plan=plan)
    run_task(task["id"])
    t = db.t["tasks"][0]
    assert t["status"] == "failed" and yt.uploads == []
    err = (t.get("error") or "").lower()
    assert "no video" in err and "database" not in err and "uuid" not in err


def test_plan_steps_without_a_real_link_become_a_web_search():
    steps = [
        {"title": "Download the selected image", "tool": "browser", "args": {"url": "image of Narendra Modi", "actions": []}, "needs_approval": False},
        {"title": "Read docs", "tool": "read_url", "args": {"url": "https://example.com/a"}, "needs_approval": False},
        {"title": "Open file", "tool": "browser", "args": {"url": "file:///etc/passwd"}, "needs_approval": False},
    ]
    out = sanitize_plan(steps, "do it")
    assert out[0]["tool"] == "research" and out[2]["tool"] == "research"
    assert out[1]["tool"] == "read_url" and out[1]["args"]["url"] == "https://example.com/a"


def test_google_login_uses_the_client_key_saved_with_it_without_github_secrets(monkeypatch):
    monkeypatch.delenv("GOOGLE_CLIENT_ID", raising=False)
    monkeypatch.delenv("GOOGLE_CLIENT_SECRET", raising=False)
    seen = {}

    def handler(req: httpx.Request):
        seen.update(dict(x.split("=", 1) for x in req.content.decode().split("&")))
        return httpx.Response(200, json={"access_token": "AT"})

    monkeypatch.setattr(base, "_factory", lambda: httpx.Client(transport=httpx.MockTransport(handler)))
    db = FakeDB()
    db.insert("connected_accounts", {"user_id": "u1", "service": "youtube", "status": "active", "allow_write": True})
    db.insert("account_credentials", {"user_id": "u1", "service": "youtube",
                                      "ciphertext": encrypt(json.dumps({"refresh_token": "RT", "client_id": "stored-id", "client_secret": "stored-secret"}), MASTER)})
    assert AccountManager(db, "u1", MASTER).google_token("youtube") == "AT"
    assert seen["client_id"] == "stored-id" and seen["refresh_token"] == "RT"


def test_old_login_without_stored_key_and_without_secrets_says_reconnect(monkeypatch):
    monkeypatch.delenv("GOOGLE_CLIENT_ID", raising=False)
    monkeypatch.delenv("GOOGLE_CLIENT_SECRET", raising=False)
    db = FakeDB()
    db.insert("connected_accounts", {"user_id": "u1", "service": "youtube", "status": "active", "allow_write": True})
    db.insert("account_credentials", {"user_id": "u1", "service": "youtube", "ciphertext": encrypt(json.dumps({"refresh_token": "RT"}), MASTER)})
    with pytest.raises(base.AccountError, match="Reconnect"):
        AccountManager(db, "u1", MASTER).google_token("youtube")


# ---------------------------------------------------------------- custom providers
CUSTOM = {"name": "My Together", "baseUrl": "https://api.together.xyz/v1/", "models": ["meta-llama/Llama-3.3-70B-Instruct-Turbo", "Qwen/Qwen3-235B"]}


def custom_db(extra_builtin=()):
    db = FakeDB()
    db.insert("model_providers", {"user_id": "u1", "provider": "custom_mytogether1a2b", "enabled": True, "priority": 10, "status": "untested",
                                  "settings": {"custom": CUSTOM, "models": {"general": "Qwen/Qwen3-235B"}}})
    db.insert("provider_credentials", {"user_id": "u1", "provider": "custom_mytogether1a2b", "ciphertext": encrypt("sk-custom-123456", MASTER)})
    for pid in extra_builtin:
        db.insert("model_providers", {"user_id": "u1", "provider": pid, "enabled": True, "priority": 50, "status": "connected", "settings": {}})
        db.insert("provider_credentials", {"user_id": "u1", "provider": pid, "ciphertext": encrypt("key-" + pid + "-abcdef", MASTER)})
    return db


def test_custom_def_validation():
    d = custom_def("custom_mytogether1a2b", {"custom": CUSTOM})
    assert d["baseUrl"] == "https://api.together.xyz/v1" and [m["id"] for m in d["models"]] == CUSTOM["models"]
    assert custom_def("groq", {"custom": CUSTOM}) is None                    # only custom_* ids may carry a custom definition
    assert custom_def("custom_x", {"custom": CUSTOM}) is None                # id too short
    assert custom_def("custom_mytogether1a2b", {"custom": {"name": "x", "baseUrl": "", "models": []}}) is None


def test_custom_provider_is_routed_with_its_own_model_and_endpoint(monkeypatch):
    monkeypatch.setattr("agent.providers.check_url", lambda u: u)
    calls = []

    def fake_post(url, headers=None, json=None, timeout=None):
        calls.append((url, headers["Authorization"], json["model"]))
        return httpx.Response(200, json={"choices": [{"message": {"content": "hi from custom"}}], "usage": {"prompt_tokens": 3, "completion_tokens": 2}},
                              request=httpx.Request("POST", url))

    monkeypatch.setattr("agent.providers.httpx.post", fake_post)
    res = ModelRouter(custom_db(), "u1", None, MASTER).complete([{"role": "user", "content": "hi"}])
    assert res.text == "hi from custom" and res.provider == "custom_mytogether1a2b"
    assert calls == [("https://api.together.xyz/v1/chat/completions", "Bearer sk-custom-123456", "Qwen/Qwen3-235B")]


def test_custom_provider_falls_back_to_a_builtin_one(monkeypatch):
    monkeypatch.setattr("agent.providers.check_url", lambda u: u)
    monkeypatch.setattr("time.sleep", lambda s: None)
    monkeypatch.setattr(CustomAdapter, "chat", lambda self, *a, **k: (_ for _ in ()).throw(ProviderError(503, "down")))
    monkeypatch.setattr(ADAPTERS["groq"], "chat", lambda self, model, *a, **k: LLMResult("from groq", "groq", model))
    res = ModelRouter(custom_db(["groq"]), "u1", None, MASTER).complete([{"role": "user", "content": "hi"}])
    assert res.provider == "groq"


@pytest.mark.parametrize("url", ["http://api.example.com/v1", "https://127.0.0.1/v1", "https://localhost/v1", "https://192.168.1.5/v1"])
def test_custom_provider_refuses_unsafe_addresses(url):
    d = custom_def("custom_mytogether1a2b", {"custom": {**CUSTOM, "baseUrl": url}})
    with pytest.raises(ProviderError):
        CustomAdapter(d, "k", {}).base_url()


def test_a_failed_upload_is_never_hidden_behind_an_earlier_text_answer(monkeypatch, yt):   # noqa: F811
    plan = [{"title": "Explain how to upload", "tool": "analyze", "args": {"prompt": "explain manual upload"}, "needs_approval": False},
            {**PLAN[1], "args": {**PLAN[1]["args"], "params": {"file_id": "@video_file_id", "title": "T", "description": "d", "privacy": "private"}}}]
    db, task = setup(monkeypatch, plan=plan)
    run_task(task["id"])
    t = db.t["tasks"][0]
    assert yt.uploads == []
    text = (t.get("result") or "") + (t.get("error") or "")
    if t["status"] == "completed":
        assert "Not everything worked" in text and "Step 2" in text
    else:
        assert "no video" in text.lower()


def test_attached_video_placeholder_picks_the_users_own_file_and_big_media_is_allowed():
    from types import SimpleNamespace
    from agent.accounts.registry import resolve_file_id
    from agent.tools.files_read import limit_for
    gen = {"id": "11111111-1111-4111-8111-111111111111", "name": "made.mp4", "created_at": "2"}
    mine = {"id": "22222222-2222-4222-8222-222222222222", "name": "VID_20261213_124909_459.mp4"}
    run = SimpleNamespace(user_id="u", task_id="t", last_video_id=gen["id"], media=[mine],
                          db=SimpleNamespace(select=lambda *a, **k: [gen]))
    assert resolve_file_id(run, "@attached_video") == mine["id"]
    assert resolve_file_id(run, "@last_video") == gen["id"]
    assert limit_for("clip.mp4") == 50 * 1024 * 1024 and limit_for("notes.pdf") == 10 * 1024 * 1024
