"""Shared run context for one task: logging, limits, file saving, sources, checkpointing."""
from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any

from .db import Supabase, TaskLog
from .providers import ModelRouter
from .tools import files_write
from .tools.files_read import ext_of, limit_for
from .util import truncate

MIME = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "zip": "application/zip", "mp4": "video/mp4", "png": "image/png", "md": "text/markdown", "txt": "text/plain",
    "csv": "text/csv", "json": "application/json", "html": "text/html",
    "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp", "gif": "image/gif", "mp3": "audio/mpeg", "wav": "audio/wav", "ogg": "audio/ogg",
    "webm": "video/webm", "mov": "video/quicktime", "glb": "model/gltf-binary", "stl": "model/stl", "obj": "model/obj",
}
MODE_TO_TYPE = {"research": "research", "coding": "coding", "documents": "summarization", "browser": "general", "auto": "general", "accounts": "general", "video": "general"}


@dataclass
class Run:
    db: Supabase
    log: TaskLog
    router: ModelRouter
    task: dict
    user_id: str
    prompts: dict[str, str]
    deadline: float
    max_steps: int
    checkpoint: dict[str, Any] = field(default_factory=dict)
    attached: str = ""
    memory_text: str = "(none)"
    sources: list[dict] = field(default_factory=list)
    generated: list[dict] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)
    code_passed: bool | None = None
    report_md: str = ""
    step_failures: int = 0
    accounts: Any = None
    writes_done: int = 0
    last_video_id: str | None = None
    video_meta: dict | None = None
    attached_rows: list[dict] = field(default_factory=list)   # every file the user attached (rows of the files table)
    media: list[dict] = field(default_factory=list)   # attached photos / clips / audio: {"id","name","storage_path","kind","size"}

    @property
    def task_id(self) -> str:
        return self.task["id"]

    @property
    def mode(self) -> str:
        return self.task.get("mode", "auto")

    def task_type(self, override: str | None = None) -> str:
        return override or MODE_TO_TYPE.get(self.mode, "general")

    def cancelled(self) -> bool:
        row = self.db.one("tasks", id=f"eq.{self.task_id}", select="cancel_requested,status")
        return bool(row and (row["cancel_requested"] or row["status"] == "cancelled"))

    def add_source(self, url: str, title: str = "", snippet: str = "") -> int:
        for s in self.sources:
            if s["url"] == url:
                return s["n"]
        n = len(self.sources) + 1
        self.sources.append({"n": n, "url": url, "title": title or url, "snippet": snippet[:200]})
        return n

    def sources_block(self) -> str:
        return "\n".join(f"[{s['n']}] {s['title']} — {s['url']}" for s in self.sources) or "(no web sources)"

    def save_file(self, name: str, data: bytes) -> str | None:
        ext = ext_of(name)
        if len(data) > limit_for(name):
            self.log.log(f"Skipped {name}: larger than {limit_for(name) // 1048576} MB.", "warn")
            return None
        problem = files_write.verify(name, data)
        if problem:
            self.problems.append(f"{name}: {problem}")
            self.log.log(f"Check failed for {name}: {problem}", "warn")
        path = f"{self.user_id}/generated/{self.task_id}/{name}"
        self.db.upload(path, data, MIME.get(ext, "application/octet-stream"))
        row = self.db.insert("files", {
            "user_id": self.user_id, "task_id": self.task_id, "name": name, "storage_path": path,
            "mime_type": MIME.get(ext, "application/octet-stream"), "size_bytes": len(data), "kind": "generated",
        })[0]
        self.generated.append({"id": row["id"], "name": name})
        self.log.log(f"Saved file: {name}")
        return row["id"]

    def save_checkpoint(self, **extra) -> None:
        self.checkpoint.update(extra)
        self.checkpoint.update(sources=self.sources, generated=self.generated, report_md=truncate(self.report_md, 60000))
        self.log.patch(checkpoint=self.checkpoint)

    def time_left(self) -> float:
        return self.deadline - time.time()
