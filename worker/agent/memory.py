from __future__ import annotations

import re

from .db import Supabase
from .util import looks_secret

CATEGORIES = {"preference", "project", "previous_task", "decision", "fact", "workflow_preference"}


def relevant_memories(db: Supabase, user_id: str, text: str, limit: int = 8) -> list[dict]:
    rows = db.select("memories", user_id=f"eq.{user_id}", order="created_at.desc", limit=200)
    words = {w for w in re.findall(r"[a-z0-9]{4,}", text.lower())}
    scored = []
    for r in rows:
        if looks_secret(r["content"]):
            continue
        overlap = len(words & set(re.findall(r"[a-z0-9]{4,}", r["content"].lower())))
        base = 1 if r["category"] in ("preference", "workflow_preference") else 0
        if overlap or base:
            scored.append((overlap + base + (0.5 if r.get("verified") else 0), r))
    scored.sort(key=lambda x: x[0], reverse=True)
    return [r for _, r in scored[:limit]]


def format_memories(rows: list[dict]) -> str:
    if not rows:
        return "(none)"
    return "\n".join(f"- [{r['category']}{'' if r.get('verified') else ', unverified'}] {r['content']}" for r in rows)


def save_memories(db: Supabase, user_id: str, task_id: str, items: list[dict]) -> int:
    saved = 0
    for it in items[:3]:
        content = str(it.get("content", "")).strip()[:500]
        cat = it.get("category")
        if len(content) < 8 or cat not in CATEGORIES or looks_secret(content):
            continue
        db.insert("memories", {"user_id": user_id, "category": cat, "content": content,
                               "source": f"task:{task_id}", "verified": False})
        saved += 1
    return saved
