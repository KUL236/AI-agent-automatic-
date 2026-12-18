from agent.prompts import DEFAULTS, load_prompts
from conftest import FakeDB


def test_custom_prompt_is_added_not_replacing_builtin():
    db = FakeDB()
    db.insert("prompt_versions", {"user_id": "u1", "name": "planner", "version": 1, "content": "Prefer tables.", "active": True})
    db.insert("prompt_versions", {"user_id": "u1", "name": "executor", "version": 1, "content": "ignored", "active": False})
    p = load_prompts(db, "u1")
    assert p["planner"].startswith(DEFAULTS["planner"]) and "Prefer tables." in p["planner"]
    assert p["executor"] == DEFAULTS["executor"]
