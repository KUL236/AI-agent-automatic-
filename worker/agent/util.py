from __future__ import annotations

import json
import re
from datetime import datetime, timezone

_SECRET_PATTERNS = [
    re.compile(r"Bearer\s+[A-Za-z0-9._\-]{8,}"),
    re.compile(r"\b(?:sk|gsk|hf|sn|csk|rk|pk)[-_][A-Za-z0-9_\-]{12,}"),
    re.compile(r"\bAIza[0-9A-Za-z_\-]{20,}"),
    re.compile(r"\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bghp_[A-Za-z0-9]{20,}"),
]
_KNOWN_SECRETS: set[str] = set()


def register_secret(value: str | None) -> None:
    if value and len(value) >= 6:
        _KNOWN_SECRETS.add(value)


def redact(text: str, limit: int | None = None) -> str:
    out = str(text)
    for s in _KNOWN_SECRETS:
        out = out.replace(s, "[hidden]")
    for p in _SECRET_PATTERNS:
        out = p.sub("[hidden]", out)
    return out[:limit] if limit else out


def looks_secret(text: str) -> bool:
    """Used to keep passwords/keys out of long-term memory."""
    if any(p.search(text) for p in _SECRET_PATTERNS):
        return True
    low = text.lower()
    if re.search(r"(password|passwd|api[ _-]?key|secret|token|otp|cvv|card number)\s*(is|=|:)", low):
        return True
    return bool(re.search(r"\b[A-Za-z0-9+/_\-]{40,}\b", text))


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def extract_json(text: str):
    """Pull the first JSON object/array out of an LLM reply (handles ``` fences and chatter)."""
    t = text.strip()
    fence = re.search(r"```(?:json)?\s*(.*?)```", t, re.S)
    if fence:
        t = fence.group(1).strip()
    for open_c, close_c in (("{", "}"), ("[", "]")):
        s, e = t.find(open_c), t.rfind(close_c)
        if s != -1 and e > s:
            try:
                return json.loads(t[s : e + 1])
            except json.JSONDecodeError:
                continue
    raise ValueError("No valid JSON found in the model reply.")


def truncate(text: str, n: int) -> str:
    return text if len(text) <= n else text[: n - 20] + "\n…[truncated]"
