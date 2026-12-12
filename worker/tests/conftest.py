import os
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import base64

MASTER = base64.b64encode(os.urandom(32)).decode()
os.environ.setdefault("ENCRYPTION_KEY", MASTER)


class FakeDB:
    """In-memory stand-in for the Supabase client used by the worker."""

    def __init__(self):
        self.t: dict[str, list[dict]] = {}
        self.files: dict[str, bytes] = {}
        self.key = "service-role-key-for-tests"

    def _match(self, row, filters):
        for k, v in filters.items():
            if k in ("order", "limit", "select"):
                continue
            op, _, val = v.partition(".")
            if op == "eq":
                if str(row.get(k)).lower() != val.lower():
                    return False
            elif op == "in":
                if str(row.get(k)) not in val.strip("()").split(","):
                    return False
        return True

    def select(self, table, **f):
        rows = [dict(r) for r in self.t.get(table, []) if self._match(r, f)]
        if f.get("order", "").endswith(".desc"):
            rows.reverse()
        return rows[: int(f.get("limit", 10_000))]

    def one(self, table, **f):
        r = self.select(table, limit=1, **f)
        return r[0] if r else None

    def insert(self, table, rows):
        out = []
        for r in rows if isinstance(rows, list) else [rows]:
            r = dict(r)
            r.setdefault("id", str(uuid.uuid4()))
            self.t.setdefault(table, []).append(r)
            out.append(dict(r))
        return out

    def update(self, table, match, patch):
        for r in self.t.get(table, []):
            if all(str(r.get(k)) == str(v) for k, v in match.items()):
                r.update(patch)

    def upload(self, path, data, mime):
        self.files[path] = data

    def delete(self, table, match):
        self.t[table] = [r for r in self.t.get(table, []) if not all(str(r.get(k)) == str(v) for k, v in match.items())]

    def remove_files(self, paths):
        for p in paths:
            self.files.pop(p, None)

    def sign(self, path, seconds=900):
        return f"https://signed.example/{path}?t=1"

    def download(self, path):
        return self.files[path]


def make_task(db, **over):
    base = {"id": str(uuid.uuid4()), "user_id": "u1", "title": "T", "instruction": "Research the best note taking apps",
            "status": "queued", "mode": "research", "attempt": 0, "max_attempts": 2, "cancel_requested": False,
            "plan": None, "checkpoint": {"fileIds": [], "limits": {}}, "started_at": None, "provider": None, "model": None}
    base.update(over)
    db.t.setdefault("tasks", []).append(base)
    return base
