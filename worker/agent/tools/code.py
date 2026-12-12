"""Generate-and-test helper. Runs user/LLM code in a temp dir with a scrubbed environment and hard timeout."""
from __future__ import annotations

import html.parser
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path, PurePosixPath

FILE_RE = re.compile(r"=== FILE: (?P<name>[^\n=]+?) ===\n(?P<body>.*?)\n=== END FILE ===", re.S)
SAFE_NAME = re.compile(r"^[A-Za-z0-9._\-/]{1,100}$")


def parse_files(text: str) -> dict[str, str]:
    files: dict[str, str] = {}
    for m in FILE_RE.finditer(text):
        name = m.group("name").strip()
        p = PurePosixPath(name)
        if p.is_absolute() or ".." in p.parts or not SAFE_NAME.match(name):
            continue
        files[name] = m.group("body")
        if len(files) >= 25:
            break
    return files


def scrubbed_env() -> dict[str, str]:
    keep = {k: v for k, v in os.environ.items() if k in ("PATH", "LANG", "LC_ALL", "SYSTEMROOT", "TEMP", "TMP")}
    keep["PYTHONDONTWRITEBYTECODE"] = "1"
    return keep


def run_tests(files: dict[str, str], timeout: int = 30) -> tuple[bool, str]:
    """Runs unittest discovery (or main.py) for Python projects, parses HTML for web projects."""
    py = [n for n in files if n.endswith(".py")]
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        for name, body in files.items():
            target = root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(body, encoding="utf-8")
        if py:
            has_tests = any(Path(n).name.startswith("test_") or Path(n).name.endswith("_test.py") for n in py)
            cmd = [sys.executable, "-m", "unittest", "discover", "-v"] if has_tests else [sys.executable, "-m", "py_compile", *py]
            try:
                r = subprocess.run(cmd, cwd=tmp, env=scrubbed_env(), capture_output=True, text=True, timeout=timeout)
            except subprocess.TimeoutExpired:
                return False, f"Timed out after {timeout}s"
            out = (r.stdout + "\n" + r.stderr).strip()
            return r.returncode == 0, out[-3000:]
        html_files = [n for n in files if n.endswith((".html", ".htm"))]
        if html_files:
            class P(html.parser.HTMLParser):
                pass

            for n in html_files:
                P().feed(files[n])
            return True, f"Parsed {len(html_files)} HTML file(s) without errors."
    return True, "No automated checks available for these files."
