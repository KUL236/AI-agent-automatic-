"""Read user files safely: strict allow-list, size limits, zip-bomb protection."""
from __future__ import annotations

import csv
import io
import zipfile
from pathlib import PurePosixPath

ALLOWED_TEXT = {"txt", "md", "py", "js", "ts", "tsx", "jsx", "json", "csv", "html", "css", "yml", "yaml", "toml", "sql", "sh"}
ALLOWED_BINARY = {"pdf", "docx", "xlsx", "zip"}
ALLOWED = ALLOWED_TEXT | ALLOWED_BINARY
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_MEDIA_BYTES = 50 * 1024 * 1024
MEDIA_EXT = {"mp4", "mov", "webm", "mkv", "m4v", "avi", "mp3", "wav", "m4a", "ogg", "aac", "flac", "jpg", "jpeg", "png", "webp", "gif", "bmp", "tif", "tiff"}
MODEL3D_EXT = {"glb", "gltf", "stl", "obj", "ply"}
OTHER_EXT = {"pptx", "xml", "log", "ini", "toml", "rtf", "gz", "tar", "7z", "rar", "apk", "bin", "dat", "svg", "epub", "db", "sqlite"}   # opened only to look inside, never run
INSPECT_ONLY = MODEL3D_EXT | OTHER_EXT


def limit_for(name: str) -> int:
    """Documents stay at 10 MB; photos, videos and audio may be up to 50 MB (the Supabase free-plan file limit)."""
    return MAX_MEDIA_BYTES if ext_of(name) in (MEDIA_EXT | INSPECT_ONLY) else MAX_FILE_BYTES


def ext_of(name: str) -> str:
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


def validate(name: str, size: int) -> None:
    if ext_of(name) not in ALLOWED:
        raise ValueError(f"File type .{ext_of(name) or '?'} is not supported.")
    if size > MAX_FILE_BYTES:
        raise ValueError("File is larger than 10 MB.")


def read_file(name: str, data: bytes, max_chars: int = 30000) -> str:
    validate(name, len(data))
    ext = ext_of(name)
    if ext in ALLOWED_TEXT:
        text = data.decode("utf-8", errors="replace")
        if ext == "csv":
            rows = list(csv.reader(io.StringIO(text)))[:200]
            text = "\n".join(" | ".join(r) for r in rows)
    elif ext == "pdf":
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(data))
        text = "\n\n".join((p.extract_text() or "") for p in reader.pages[:60])
    elif ext == "docx":
        from docx import Document

        doc = Document(io.BytesIO(data))
        parts = [p.text for p in doc.paragraphs if p.text.strip()]
        for t in doc.tables[:10]:
            for row in t.rows:
                parts.append(" | ".join(c.text.strip() for c in row.cells))
        text = "\n".join(parts)
    elif ext == "xlsx":
        from openpyxl import load_workbook

        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        parts = []
        for ws in wb.worksheets[:8]:
            parts.append(f"## Sheet: {ws.title}")
            for i, row in enumerate(ws.iter_rows(values_only=True)):
                if i >= 200:
                    parts.append("…")
                    break
                parts.append(" | ".join("" if c is None else str(c) for c in row))
        text = "\n".join(parts)
    else:  # zip
        text = _read_zip(data, max_chars)
    return text[:max_chars]


def _read_zip(data: bytes, max_chars: int) -> str:
    out = []
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        infos = z.infolist()
        if len(infos) > 50 or sum(i.file_size for i in infos) > 20 * 1024 * 1024:
            raise ValueError("Archive is too large or has too many files.")
        for info in infos:
            p = PurePosixPath(info.filename)
            if info.is_dir() or p.is_absolute() or ".." in p.parts:
                continue
            if ext_of(info.filename) in ALLOWED_TEXT:
                out.append(f"### {info.filename}\n" + z.read(info).decode("utf-8", errors="replace")[:6000])
            else:
                out.append(f"### {info.filename} (not read)")
            if sum(len(x) for x in out) > max_chars:
                break
    return "\n\n".join(out)
