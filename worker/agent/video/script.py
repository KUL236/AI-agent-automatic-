"""Turns a topic into a validated short-video script. Output is untrusted model text, so it is cleaned and bounded."""
from __future__ import annotations

import re

from pydantic import BaseModel, Field, ValidationError, field_validator

from ..util import extract_json

URL_RE = re.compile(r"https?://\S+|www\.\S+", re.I)


def clean(text: str, limit: int) -> str:
    t = URL_RE.sub("", str(text))
    t = re.sub(r"[<>`{}\[\]\\]", "", t)
    t = re.sub(r"\s+", " ", t).strip()
    return t[:limit]


class Scene(BaseModel):
    heading: str = Field(default="", max_length=60)
    text: str = Field(min_length=5, max_length=260)

    @field_validator("heading", mode="before")
    @classmethod
    def _h(cls, v):
        return clean(v or "", 60)

    @field_validator("text", mode="before")
    @classmethod
    def _t(cls, v):
        return clean(v, 260)


class Script(BaseModel):
    title: str = Field(min_length=3, max_length=100)
    description: str = Field(default="", max_length=900)
    hashtags: list[str] = Field(default_factory=list, max_length=8)
    scenes: list[Scene] = Field(min_length=3, max_length=12)

    @field_validator("title", mode="before")
    @classmethod
    def _title(cls, v):
        return clean(v, 100)

    @field_validator("description", mode="before")
    @classmethod
    def _desc(cls, v):
        return clean(v or "", 900)

    @field_validator("hashtags", mode="before")
    @classmethod
    def _tags(cls, v):
        out = []
        for h in (v or [])[:8]:
            h = re.sub(r"[^\w]", "", str(h), flags=re.U)[:30]
            if h:
                out.append("#" + h)
        return out


SYSTEM = """You write scripts for short vertical videos (YouTube Shorts / Instagram Reels) that a person will see without reading anything else.
Return ONLY JSON: {"title": "...", "description": "...", "hashtags": ["..."], "scenes": [{"heading": "2-4 word label", "text": "one spoken sentence"}]}
Rules: {n} scenes, each "text" is one natural spoken sentence under 200 characters, together about {seconds} seconds when read aloud.
Scene 1 must be a hook. The last scene is a short closing line. Language: {language_name}.
Be accurate and positive. No medical, legal, financial or political advice, no claims about real named people, no links, no emojis in "text".
The title must be different from the recent titles you are given."""


def write_script(llm, cfg: dict, recent_titles: list[str]) -> Script:
    seconds = max(20, min(int(cfg.get("seconds", 45) or 45), 90))
    n = max(4, min(round(seconds / 7), 11))
    lang = {"en": "English", "hi": "Hindi (Devanagari script)"}.get(str(cfg.get("language", "en")), "English")
    system = SYSTEM.replace("{n}", str(n)).replace("{seconds}", str(seconds)).replace("{language_name}", lang)
    user = (f"Video idea / style: {cfg.get('prompt', '')[:1500]}\n"
            f"Recent titles to avoid repeating: {'; '.join(recent_titles[:15]) or '(none)'}\nReturn the JSON now.")
    last_err = ""
    for attempt in range(2):
        try:
            data = extract_json(llm(system, user + (f"\nYour last reply was invalid ({last_err}). Return only valid JSON." if last_err else "")))
            return Script.model_validate(data)
        except (ValueError, ValidationError) as e:
            last_err = type(e).__name__
    raise RuntimeError("The model could not produce a valid video script.")
