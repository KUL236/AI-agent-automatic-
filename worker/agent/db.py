from __future__ import annotations

import os
from typing import Any

import httpx

from .util import now_iso, redact

BUCKET = "user-files"


class Supabase:
    """Tiny PostgREST/Storage client using the service-role key (worker only, never the browser)."""

    def __init__(self, url: str | None = None, key: str | None = None):
        self.url = "".join((url or os.environ["SUPABASE_URL"]).split()).rstrip("/")
        self.key = (key or os.environ["SUPABASE_SERVICE_ROLE_KEY"]).strip()
        self.http = httpx.Client(
            timeout=30,
            headers={"apikey": self.key, "Authorization": f"Bearer {self.key}"},
        )

    def _rest(self, method: str, table: str, params=None, json=None, prefer: str | None = None):
        headers = {"Content-Type": "application/json"}
        if prefer:
            headers["Prefer"] = prefer
        r = self.http.request(method, f"{self.url}/rest/v1/{table}", params=params, json=json, headers=headers)
        if r.status_code >= 400:
            raise RuntimeError(f"Database error {r.status_code} on {table}: {redact(r.text, 200)}")
        return r.json() if r.content else None

    def select(self, table: str, **filters) -> list[dict[str, Any]]:
        params = {k: v for k, v in filters.items() if k not in ("order", "limit", "select")}
        params["select"] = filters.get("select", "*")
        if "order" in filters:
            params["order"] = filters["order"]
        if "limit" in filters:
            params["limit"] = str(filters["limit"])
        return self._rest("GET", table, params=params) or []

    def one(self, table: str, **filters) -> dict[str, Any] | None:
        rows = self.select(table, limit=1, **filters)
        return rows[0] if rows else None

    def insert(self, table: str, rows: dict | list[dict]) -> list[dict[str, Any]]:
        return self._rest("POST", table, json=rows, prefer="return=representation") or []

    def update(self, table: str, match: dict[str, str], patch: dict) -> None:
        self._rest("PATCH", table, params={k: f"eq.{v}" for k, v in match.items()}, json=patch)

    def delete(self, table: str, match: dict[str, str]) -> None:
        self._rest("DELETE", table, params={k: f"eq.{v}" for k, v in match.items()})

    def remove_files(self, paths: list[str]) -> None:
        if paths:
            self.http.request("DELETE", f"{self.url}/storage/v1/object/{BUCKET}", json={"prefixes": paths})

    def upload(self, path: str, data: bytes, mime: str) -> None:
        r = self.http.post(
            f"{self.url}/storage/v1/object/{BUCKET}/{path}",
            content=data,
            headers={"Content-Type": mime, "x-upsert": "true"},
        )
        if r.status_code >= 400:
            raise RuntimeError(f"Upload failed ({r.status_code}): {redact(r.text, 200)}")

    def sign(self, path: str, seconds: int = 900) -> str:
        """Short-lived public download link (used so Instagram can fetch a file you chose to publish)."""
        r = self.http.post(f"{self.url}/storage/v1/object/sign/{BUCKET}/{path}", json={"expiresIn": seconds})
        if r.status_code >= 400:
            raise RuntimeError(f"Could not create a link ({r.status_code})")
        return f"{self.url}/storage/v1{r.json()['signedURL']}"

    def download(self, path: str) -> bytes:
        r = self.http.get(f"{self.url}/storage/v1/object/{BUCKET}/{path}")
        if r.status_code >= 400:
            raise RuntimeError(f"Download failed ({r.status_code})")
        return r.content


class TaskLog:
    """Writes progress, steps and logs for one task. Every write refreshes updated_at (heartbeat)."""

    def __init__(self, db: Supabase, task_id: str, user_id: str):
        self.db, self.task_id, self.user_id = db, task_id, user_id

    def log(self, message: str, level: str = "info") -> None:
        clean = redact(message, 2000)
        # On a public repository the Actions log is public too, so by default only errors reach it.
        if os.environ.get("AGENT_LOG_STDOUT", "full") != "minimal":
            print(f"[{level}] {clean}", flush=True)
        elif level == "error":
            print(f"[error] {clean[:200]}", flush=True)
        try:
            self.db.insert("task_logs", {"task_id": self.task_id, "user_id": self.user_id, "level": level, "message": clean})
        except Exception as e:  # logging must never crash the run
            print(f"[warn] could not write log: {redact(str(e), 200)}", flush=True)

    def private(self, message: str, level: str = "info") -> None:
        """Log to the database only (never to the public GitHub Actions log). Used for account content."""
        try:
            self.db.insert("task_logs", {"task_id": self.task_id, "user_id": self.user_id, "level": level, "message": redact(message, 1500)})
        except Exception:
            pass

    def patch(self, **fields) -> None:
        fields["updated_at"] = now_iso()
        self.db.update("tasks", {"id": self.task_id}, fields)
