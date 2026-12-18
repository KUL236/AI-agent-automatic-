import pytest

from agent.crypto import encrypt
from agent.providers import ADAPTERS, ModelRouter, ProviderError
from conftest import MASTER, FakeDB


def setup_db(statuses):
    db = FakeDB()
    for i, pid in enumerate(statuses):
        db.insert("model_providers", {"user_id": "u1", "provider": pid, "enabled": True, "priority": 10 * (i + 1), "status": "connected", "settings": {}})
        db.insert("provider_credentials", {"user_id": "u1", "provider": pid, "ciphertext": encrypt("key-" + pid + "-abcdef", MASTER)})
    return db


def test_fallback_to_second_provider(monkeypatch):
    db = setup_db(["groq", "mistral"])
    calls = []

    def fake_chat(self, model, messages, *a, **k):
        calls.append(self.d["id"])
        if self.d["id"] == "groq":
            raise ProviderError(503, "overloaded")
        from agent.providers import LLMResult
        return LLMResult("hello", self.d["id"], model, 5, 2, 100)

    monkeypatch.setattr(ADAPTERS["groq"], "chat", fake_chat)
    monkeypatch.setattr(ADAPTERS["mistral"], "chat", fake_chat)
    monkeypatch.setattr("time.sleep", lambda s: None)
    r = ModelRouter(db, "u1", None, MASTER)
    res = r.complete([{"role": "user", "content": "hi"}])
    assert res.provider == "mistral" and res.text == "hello"
    assert db.t["usage_records"][-1]["success"] is True
    assert any(not u["success"] for u in db.t["usage_records"])


def test_fallback_reaches_provider_after_first_five_fail(monkeypatch):
    db = setup_db(["groq", "mistral", "cohere", "gemini", "openrouter", "zai"])
    calls = []

    def fake_chat(self, model, messages, *a, **k):
        provider = self.d["id"]
        calls.append(provider)
        if provider != "zai":
            raise ProviderError(503, "overloaded")
        from agent.providers import LLMResult
        return LLMResult("hello", provider, model, 5, 2, 100)

    for pid in ("groq", "mistral", "cohere", "gemini", "openrouter", "zai"):
        monkeypatch.setattr(ADAPTERS[pid], "chat", fake_chat)
    monkeypatch.setattr("time.sleep", lambda s: None)
    result = ModelRouter(db, "u1", None, MASTER).complete([{"role": "user", "content": "hi"}])

    assert result.provider == "zai"
    assert calls[-1] == "zai"
    assert calls.count("zai") == 1


def test_auth_error_disables_provider_and_pinned_goes_first(monkeypatch):
    db = setup_db(["groq", "mistral"])
    seen = []

    def fake_chat(self, model, messages, *a, **k):
        seen.append((self.d["id"], model))
        if self.d["id"] == "mistral":
            raise ProviderError(401, "bad key")
        from agent.providers import LLMResult
        return LLMResult("ok", self.d["id"], model)

    for p in ("groq", "mistral"):
        monkeypatch.setattr(ADAPTERS[p], "chat", fake_chat)
    r = ModelRouter(db, "u1", None, MASTER, pinned=("mistral", "mistral-small-latest"))
    assert r.complete([{"role": "user", "content": "x"}]).provider == "groq"
    assert seen[0] == ("mistral", "mistral-small-latest")
    assert "mistral" in r.disabled
    assert db.t["model_providers"][1]["status"] == "failed"


def test_no_provider_gives_helpful_error():
    r = ModelRouter(FakeDB(), "u1", None, MASTER)
    with pytest.raises(RuntimeError, match="No usable provider"):
        r.complete([{"role": "user", "content": "x"}])


def test_call_budget_is_enforced(monkeypatch):
    db = setup_db(["groq"])
    from agent.providers import LLMResult
    monkeypatch.setattr(ADAPTERS["groq"], "chat", lambda self, m, *a, **k: LLMResult("x", "groq", m))
    r = ModelRouter(db, "u1", None, MASTER, max_calls=2)
    r.complete([{"role": "user", "content": "1"}])
    r.complete([{"role": "user", "content": "2"}])
    with pytest.raises(RuntimeError, match="call limit"):
        r.complete([{"role": "user", "content": "3"}])
