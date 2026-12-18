"""Provider adapters + intelligent router with retry, timeout and automatic fallback."""
from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

from .crypto import decrypt
from .db import Supabase
from .tools.net import UnsafeURL, check_url
from .util import redact, register_secret

REGISTRY = json.loads((Path(__file__).resolve().parents[2] / "shared" / "providers.json").read_text())
TASK_TYPES = REGISTRY["taskTypes"]
DEFS = {p["id"]: p for p in REGISTRY["providers"]}


class ProviderError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status

    @property
    def retryable(self) -> bool:
        return self.status in (0, 429) or self.status >= 500


@dataclass
class LLMResult:
    text: str
    provider: str
    model: str
    tokens_in: int | None = None
    tokens_out: int | None = None
    latency_ms: int = 0


class ProviderAdapter:
    """OpenAI-compatible chat adapter. Subclasses override only what is different per provider."""

    id = ""

    def __init__(self, definition: dict, key: str, settings: dict):
        self.d, self.key, self.settings = definition, key, settings or {}
        register_secret(key)

    def base_url(self) -> str:
        return self.d["baseUrl"]

    def headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.key}", "Content-Type": "application/json", **self.d.get("extraHeaders", {})}

    def payload(self, model: str, messages: list[dict], max_tokens: int, temperature: float) -> dict:
        return {"model": model, "messages": messages, "max_tokens": max_tokens, "temperature": temperature, "stream": False}

    def chat(self, model: str, messages: list[dict], max_tokens=2048, temperature=0.3, timeout=60.0) -> LLMResult:
        started = time.time()
        try:
            r = httpx.post(
                f"{self.base_url()}/chat/completions",
                headers=self.headers(),
                json=self.payload(model, messages, max_tokens, temperature),
                timeout=timeout,
            )
        except httpx.TimeoutException:
            raise ProviderError(0, "Timed out")
        except httpx.HTTPError:
            raise ProviderError(0, "Network error")
        if r.status_code >= 400:
            raise ProviderError(r.status_code, _error_text(r.text))
        try:
            data = r.json()
            text = data["choices"][0]["message"]["content"] or ""
        except Exception:
            raise ProviderError(502, "Unexpected response format")
        usage = data.get("usage") or {}
        # Some reasoning models wrap thoughts in <think> tags; remove them from the answer.
        text = re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()
        return LLMResult(text, self.d["id"], model, usage.get("prompt_tokens"), usage.get("completion_tokens"),
                         int((time.time() - started) * 1000))


class GeminiAdapter(ProviderAdapter):
    id = "gemini"


class GroqAdapter(ProviderAdapter):
    id = "groq"


class OpenRouterAdapter(ProviderAdapter):
    id = "openrouter"


class CohereAdapter(ProviderAdapter):
    id = "cohere"


class CloudflareAdapter(ProviderAdapter):
    id = "cloudflare"

    def base_url(self) -> str:
        acc = self.settings.get("accountId", "")
        if not re.fullmatch(r"[a-fA-F0-9]{32}", acc or ""):
            raise ProviderError(400, "Cloudflare Account ID is missing or invalid")
        return self.d["baseUrl"].replace("{accountId}", acc)


class MistralAdapter(ProviderAdapter):
    id = "mistral"


class HuggingFaceAdapter(ProviderAdapter):
    id = "huggingface"


class ZAIAdapter(ProviderAdapter):
    id = "zai"


class SambaNovaAdapter(ProviderAdapter):
    id = "sambanova"


class AnthropicAdapter(ProviderAdapter):
    id = "anthropic"


CUSTOM_ID = re.compile(r"custom_[a-z0-9]{3,24}")
_ALL = ["general", "planning", "coding", "research", "summarization"]


def custom_def(pid: str, settings: dict | None) -> dict | None:
    """Definition of a provider the user added in the website (any OpenAI-compatible endpoint)."""
    c = (settings or {}).get("custom")
    if not CUSTOM_ID.fullmatch(pid or "") or not isinstance(c, dict) or not c.get("baseUrl") or not c.get("models"):
        return None
    return {"id": pid, "name": str(c.get("name") or pid)[:40], "baseUrl": str(c["baseUrl"]).rstrip("/"), "supportsModelList": True,
            "speed": 3, "quality": 3, "models": [{"id": str(m), "label": str(m), "strengths": _ALL} for m in c["models"]]}


class CustomAdapter(ProviderAdapter):
    """User-defined endpoint. The address is checked again here (public https only) because the worker runs in the cloud."""

    id = "custom"

    def base_url(self) -> str:
        try:
            check_url(self.d["baseUrl"])
        except UnsafeURL as e:
            raise ProviderError(400, f"The custom provider address is not allowed: {e}")
        if not self.d["baseUrl"].lower().startswith("https://"):
            raise ProviderError(400, "The custom provider address must start with https://")
        return self.d["baseUrl"]


ADAPTERS: dict[str, type[ProviderAdapter]] = {
    c.id: c
    for c in (GeminiAdapter, GroqAdapter, OpenRouterAdapter, CohereAdapter, CloudflareAdapter,
              MistralAdapter, HuggingFaceAdapter, ZAIAdapter, SambaNovaAdapter, AnthropicAdapter)
}


def _error_text(body: str) -> str:
    try:
        j = json.loads(body)
        m = (j.get("error", {}).get("message") if isinstance(j.get("error"), dict) else j.get("error")) or j.get("message") or j.get("detail")
        if isinstance(m, str):
            return redact(m, 300)
    except Exception:
        pass
    return redact(body, 200)


def pick_model(definition: dict, settings: dict, task_type: str) -> str:
    models = (settings or {}).get("models", {})
    chosen = models.get(task_type) or models.get("general")
    if chosen:
        return chosen
    for m in definition["models"]:
        if task_type in m["strengths"]:
            return m["id"]
    return definition["models"][0]["id"]


@dataclass
class Candidate:
    adapter: ProviderAdapter
    model: str
    score: float


@dataclass
class ModelRouter:
    db: Supabase
    user_id: str
    task_id: str | None
    master_key: str | list[str]
    max_calls: int = 40
    calls: int = 0
    pinned: tuple[str | None, str | None] = (None, None)
    cooldown: dict[str, float] = field(default_factory=dict)
    disabled: set[str] = field(default_factory=set)
    last_used: tuple[str, str] | None = None

    def _load(self) -> tuple[list[dict], dict[str, str], dict[str, list[int]]]:
        rows = self.db.select("model_providers", user_id=f"eq.{self.user_id}", enabled="eq.true")
        creds = {c["provider"]: c["ciphertext"] for c in self.db.select("provider_credentials", user_id=f"eq.{self.user_id}")}
        usage: dict[str, list[int]] = {}
        for u in self.db.select("usage_records", user_id=f"eq.{self.user_id}", order="created_at.desc", limit=60,
                                select="provider,latency_ms,success"):
            if u.get("success") and u.get("latency_ms"):
                usage.setdefault(u["provider"], []).append(u["latency_ms"])
        return rows, creds, usage

    def candidates(self, task_type: str) -> list[Candidate]:
        rows, creds, usage = self._load()
        out: list[Candidate] = []
        pin_provider, pin_model = self.pinned
        for row in rows:
            pid = row["provider"]
            settings = row.get("settings") or {}
            d = DEFS.get(pid) or custom_def(pid, settings)
            if d is None or pid in self.disabled or pid not in creds:
                continue
            if self.cooldown.get(pid, 0) > time.time():
                continue
            try:
                key = decrypt(creds[pid], self.master_key)
            except Exception:
                continue
            model = pin_model if (pin_provider == pid and pin_model) else pick_model(d, settings, task_type)
            score = -row.get("priority", 100) / 10
            score += {"connected": 5, "failed": -4}.get(row.get("status"), 0)
            m = next((x for x in d["models"] if x["id"] == model), None)
            if m and task_type in m["strengths"]:
                score += 2
            score += (d["quality"] if task_type in ("coding", "planning") else d["speed"]) * 0.5
            lat = usage.get(pid)
            if lat:
                score -= (sum(lat) / len(lat) / 1000) * 0.3
            if pin_provider == pid:
                score += 1000
            out.append(Candidate(ADAPTERS.get(pid, CustomAdapter)(d, key, settings), model, score))
        return sorted(out, key=lambda c: c.score, reverse=True)

    def complete(self, messages: list[dict], task_type: str = "general", max_tokens: int = 2048,
                 temperature: float = 0.3, only: set[str] | None = None) -> LLMResult:
        if self.calls >= self.max_calls:
            raise RuntimeError(f"Model call limit reached ({self.max_calls}). Raise it in Settings → Agent limits.")
        cands = self.candidates(task_type)
        if only is not None:            # e.g. photos: only providers whose models can see images
            cands = [c for c in cands if c.adapter.d["id"] in only]
            if not cands:
                raise RuntimeError("No provider that can look at images is connected (add a free Gemini or OpenRouter key in Models & Providers).")
        if not cands:
            raise RuntimeError("No usable provider. Add an API key and run Test Connection in Models & Providers.")
        errors: list[str] = []
        for c in cands:
            pid = c.adapter.d["id"]
            for attempt in range(2):
                if self.calls >= self.max_calls:
                    break
                self.calls += 1
                try:
                    res = c.adapter.chat(c.model, messages, max_tokens, temperature)
                    self._record(pid, c.model, True, res.latency_ms, res)
                    self._mark(pid, None)
                    self.last_used = (pid, c.model)
                    return res
                except ProviderError as e:
                    self._record(pid, c.model, False, 0, None)
                    errors.append(f"{c.adapter.d['name']}: {e}")
                    if e.status in (401, 403):
                        self.disabled.add(pid)
                        self._mark(pid, e)
                        break
                    if e.status == 429:
                        self.cooldown[pid] = time.time() + 60
                        self._mark(pid, e)
                        break
                    if e.status in (400, 404, 422):
                        self._mark(pid, e)
                        break
                    if attempt == 0 and e.retryable:
                        time.sleep(1.5)
                        continue
                    self._mark(pid, e)
                    break
        raise RuntimeError("All providers failed. " + " | ".join(errors)[:600])

    def _record(self, pid: str, model: str, ok: bool, latency: int, res: LLMResult | None) -> None:
        try:
            self.db.insert("usage_records", {
                "user_id": self.user_id, "task_id": self.task_id, "provider": pid, "model": model,
                "success": ok, "latency_ms": latency or None,
                "tokens_in": res.tokens_in if res else None, "tokens_out": res.tokens_out if res else None,
            })
        except Exception:
            pass

    def _mark(self, pid: str, err: ProviderError | None) -> None:
        patch: dict[str, Any] = {"last_tested_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
        if err is None:
            patch.update(status="connected", last_error=None)
        else:
            patch.update(status="rate_limited" if err.status == 429 else "failed", last_error=redact(str(err), 300))
        try:
            self.db.update("model_providers", {"user_id": self.user_id, "provider": pid}, patch)
        except Exception:
            pass
