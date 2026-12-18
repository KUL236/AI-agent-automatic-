"""Look inside and edit photos, audio, video, 3D models and any other file.

Safety: nothing from an uploaded file is ever executed or imported. Files are only parsed by well-known libraries
(Pillow, ffprobe, trimesh, zipfile) or shown as bytes/strings. Edits use a fixed list of operations with checked numbers.
"""
from __future__ import annotations

import base64
import io
import json
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

import httpx

VISION_PROVIDERS = {"gemini", "openrouter", "mistral"}
MODEL3D_EXT = {"glb", "gltf", "stl", "obj", "ply", "off"}
IMAGE_EXT = {"png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff"}
VIDEO_EXT = {"mp4", "mov", "webm", "mkv", "m4v", "avi"}
AUDIO_EXT = {"mp3", "wav", "m4a", "ogg", "aac", "flac"}
MAX_REPORT = 7000


class MediaError(Exception):
    pass


# ------------------------------------------------------------------ what is this file really?
def sniff(name: str, data: bytes) -> tuple[str, str]:
    """(kind, label) from the first bytes, not from the name. kinds: image video audio model3d document archive text binary."""
    h = data[:64]
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if h.startswith(b"\x89PNG\r\n\x1a\n"): return "image", "PNG image"
    if h.startswith(b"\xff\xd8\xff"): return "image", "JPEG image"
    if h[:4] == b"GIF8": return "image", "GIF image"
    if h[:4] == b"RIFF" and h[8:12] == b"WEBP": return "image", "WebP image"
    if h[:2] == b"BM": return "image", "BMP image"
    if h[:4] in (b"II*\x00", b"MM\x00*"): return "image", "TIFF image"
    if h[4:8] == b"ftyp":
        brand = h[8:12]
        if brand in (b"heic", b"heix", b"mif1", b"avif", b"heim"): return "image", "HEIC/AVIF image (Pillow cannot open it here)"
        if brand in (b"M4A ", b"M4B "): return "audio", "M4A audio"
        return "video", "MP4/MOV video"
    if h[:4] == b"\x1aE\xdf\xa3": return "video", "WebM/Matroska video"
    if h[:4] == b"RIFF" and h[8:12] == b"AVI ": return "video", "AVI video"
    if h[:4] == b"RIFF" and h[8:12] == b"WAVE": return "audio", "WAV audio"
    if h[:3] == b"ID3" or (len(h) > 1 and h[0] == 0xFF and h[1] & 0xE0 == 0xE0): return "audio", "MP3 audio"
    if h[:4] == b"OggS": return "audio", "Ogg audio"
    if h[:4] == b"fLaC": return "audio", "FLAC audio"
    if h[:4] == b"glTF": return "model3d", "GLB 3D model"
    if h[:4] == b"%PDF": return "document", "PDF document"
    if h[:3] == b"ply": return "model3d", "PLY 3D model"
    if h[:4] == b"PK\x03\x04":
        try:
            names = zipfile.ZipFile(io.BytesIO(data)).namelist()
        except Exception:
            return "archive", "ZIP archive (damaged)"
        if any(n.startswith("word/") for n in names): return "document", "Word document (docx)"
        if any(n.startswith("xl/") for n in names): return "document", "Excel workbook (xlsx)"
        if any(n.startswith("ppt/") for n in names): return "document", "PowerPoint (pptx)"
        if "AndroidManifest.xml" in names: return "archive", "Android app package (apk)"
        if "META-INF/MANIFEST.MF" in names: return "archive", "Java archive (jar)"
        return "archive", "ZIP archive"
    if h[:2] == b"\x1f\x8b": return "archive", "gzip archive"
    if h[:6] == b"7z\xbc\xaf\x27\x1c": return "archive", "7-Zip archive"
    if h[:4] == b"Rar!": return "archive", "RAR archive"
    if h[:4] == b"\x7fELF": return "binary", "Linux program (ELF), NOT run"
    if h[:2] == b"MZ": return "binary", "Windows program (exe/dll), NOT run"
    if h[:15] == b"SQLite format 3": return "binary", "SQLite database"
    if ext == "stl" and (h[:5] == b"solid" or (len(data) >= 84 and len(data) == 84 + 50 * int.from_bytes(data[80:84], "little"))): return "model3d", "STL 3D model"
    if ext in MODEL3D_EXT and ext != "glb": return "model3d", f"{ext.upper()} 3D model"
    sample = data[:4096]
    if sample and b"\x00" not in sample:
        try:
            sample.decode("utf-8")
            return "text", "Text / code / data file"
        except UnicodeDecodeError:
            pass
    return "binary", "Unknown binary data"


def _ffprobe(path: str) -> dict:
    if not shutil.which("ffprobe"):
        raise MediaError("ffprobe is not installed in this run, so media details are limited.")
    r = subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path], capture_output=True, timeout=60)
    if r.returncode != 0:
        raise MediaError("The file could not be read as audio/video (it may be damaged).")
    return json.loads(r.stdout or b"{}")


def _dur(sec) -> str:
    try:
        s = float(sec)
    except (TypeError, ValueError):
        return "?"
    return f"{int(s // 60)}:{int(s % 60):02d}" + (f" ({s:.1f}s)" if s < 60 else "")


def _human(n: int) -> str:
    return f"{n} B" if n < 1024 else f"{n / 1024:.0f} KB" if n < 1048576 else f"{n / 1048576:.1f} MB"


# ------------------------------------------------------------------ AI helpers (optional: only when a suitable provider key exists)
def _jpeg_b64(data: bytes, side: int = 1024) -> str:
    from PIL import Image
    im = Image.open(io.BytesIO(data)).convert("RGB")
    im.thumbnail((side, side))
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=80)
    return base64.b64encode(buf.getvalue()).decode()


def describe_images(run, images: list[bytes], question: str) -> str:
    """Ask a vision-capable model what is in the pictures. Returns '' when no such provider works (never raises)."""
    if run is None or not images:
        return ""
    try:
        content = [{"type": "text", "text": question}] + [{"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + _jpeg_b64(b)}} for b in images[:3]]
        res = run.router.complete([{"role": "user", "content": content}], task_type="general", max_tokens=700, only=VISION_PROVIDERS)
        return res.text.strip()
    except Exception as e:
        try:
            run.log.log(f"Could not describe the picture with AI: {str(e)[:140]}", "warn")
        except Exception:
            pass
        return ""


def transcribe(run, audio: bytes, filename: str = "audio.mp3") -> str:
    """Speech to text with Groq Whisper when the user has a Groq key; '' otherwise."""
    if run is None:
        return ""
    try:
        key = next((c.adapter.key for c in run.router.candidates("general") if c.adapter.d["id"] == "groq"), "")
    except Exception:
        key = ""
    if not key or len(audio) > 24 * 1048576:
        return ""
    try:
        r = httpx.post("https://api.groq.com/openai/v1/audio/transcriptions", headers={"Authorization": f"Bearer {key}"},
                       files={"file": (filename, audio, "audio/mpeg")}, data={"model": "whisper-large-v3-turbo", "response_format": "text"}, timeout=120)
        return r.text.strip()[:4000] if r.status_code == 200 else ""
    except httpx.HTTPError:
        return ""


# ------------------------------------------------------------------ the inspectors
def _inspect_image(name: str, data: bytes, run, question: str) -> list[str]:
    from PIL import ExifTags, Image
    out: list[str] = []
    try:
        im = Image.open(io.BytesIO(data))
        im.load()
    except Exception:
        return ["Pillow could not open this image (damaged or an unsupported variant)."]
    out.append(f"Size: {im.width}x{im.height} px · mode {im.mode} · format {im.format}" + (f" · animated, {getattr(im, 'n_frames', 1)} frames" if getattr(im, "is_animated", False) else ""))
    try:
        ex = im.getexif()
        wanted = {"Make", "Model", "DateTime", "Software", "Orientation", "LensModel"}
        got = {ExifTags.TAGS.get(k, str(k)): v for k, v in ex.items() if ExifTags.TAGS.get(k) in wanted}
        if got:
            out.append("Camera/EXIF: " + ", ".join(f"{k}={str(v)[:40]}" for k, v in got.items()))
        if ex.get_ifd(0x8825):
            out.append("Contains GPS location data (coordinates are not shown here; remove them before sharing the photo publicly).")
    except Exception:
        pass
    try:
        q = im.convert("RGB").resize((64, 64)).quantize(5)
        pal = q.getpalette() or []
        cols = [pal[i:i + 3] for i in range(0, min(len(pal), 15), 3) if len(pal[i:i + 3]) == 3]
        if cols:
            out.append("Main colours: " + ", ".join("#%02x%02x%02x" % tuple(c) for c in cols))
    except Exception:
        pass
    desc = describe_images(run, [data], question or "Describe this image in detail: what it shows, any visible text (read it out), and anything notable.")
    out.append("What the picture shows (AI): " + desc if desc else "(No AI picture description: connect a free Gemini or OpenRouter key in Models & Providers to get one.)")
    return out


def _with_tmp(name: str, data: bytes):
    d = tempfile.mkdtemp(prefix="insp-")
    p = Path(d) / ("in." + (name.rsplit(".", 1)[-1].lower() if "." in name else "bin")[:5])
    p.write_bytes(data)
    return d, str(p)


def _inspect_av(name: str, data: bytes, run, question: str, kind: str) -> list[str]:
    out: list[str] = []
    d, path = _with_tmp(name, data)
    try:
        info = _ffprobe(path)
        fmt = info.get("format", {})
        out.append(f"Duration: {_dur(fmt.get('duration'))} · container {fmt.get('format_long_name', '?')} · bit rate {int(float(fmt.get('bit_rate', 0) or 0)) // 1000} kbps")
        for st in info.get("streams", []):
            if st.get("codec_type") == "video":
                out.append(f"Video: {st.get('codec_name')} {st.get('width')}x{st.get('height')} @ {st.get('avg_frame_rate', '?')} fps")
            elif st.get("codec_type") == "audio":
                out.append(f"Audio: {st.get('codec_name')} {st.get('sample_rate', '?')} Hz, {st.get('channels', '?')} channel(s)")
        tags = {k: v for k, v in (fmt.get("tags") or {}).items() if k.lower() in ("title", "artist", "album", "genre", "date", "encoder", "comment")}
        if tags:
            out.append("Tags: " + ", ".join(f"{k}={str(v)[:50]}" for k, v in tags.items()))
        dur = float(fmt.get("duration") or 0)
        has_audio = any(s.get("codec_type") == "audio" for s in info.get("streams", []))
        if kind == "video" and dur and shutil.which("ffmpeg"):
            frames = []
            for i, frac in enumerate((0.1, 0.5, 0.9)):
                fp = str(Path(d) / f"f{i}.jpg")
                subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-ss", f"{dur * frac:.2f}", "-i", path, "-frames:v", "1", "-vf", "scale=640:-2", fp], capture_output=True, timeout=60)
                if Path(fp).exists():
                    frames.append(Path(fp).read_bytes())
            desc = describe_images(run, frames, question or "These are 3 frames from one video (start, middle, end). Describe what the video is about, what happens, and any visible text.")
            out.append("What the video shows (AI, from 3 frames): " + desc if desc else "(No AI frame description: connect a free Gemini or OpenRouter key.)")
        if has_audio and shutil.which("ffmpeg"):
            ap = str(Path(d) / "a.mp3")
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", path, "-t", "600", "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k", ap], capture_output=True, timeout=120)
            if Path(ap).exists():
                text = transcribe(run, Path(ap).read_bytes())
                out.append("Speech (first 10 min, Whisper): " + text if text else "(No speech transcript: needs a free Groq key, or there is no speech.)")
    except MediaError as e:
        out.append(str(e))
    except subprocess.TimeoutExpired:
        out.append("Reading the file took too long and was stopped.")
    finally:
        shutil.rmtree(d, ignore_errors=True)
    return out


def _inspect_3d(name: str, data: bytes) -> list[str]:
    try:
        import trimesh
    except ImportError:
        return ["The 3D library (trimesh) is not installed in this run."]
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else "glb"
    ext = {"gltf": "gltf"}.get(ext, ext)
    try:
        sc = trimesh.load(io.BytesIO(data), file_type=ext if ext in MODEL3D_EXT else "glb")
    except Exception as e:
        return [f"Could not read the 3D file: {type(e).__name__}"]
    geoms = list(sc.geometry.values()) if hasattr(sc, "geometry") else [sc]
    meshes = [g for g in geoms if hasattr(g, "faces")]
    if not meshes:
        return ["The file has no triangle meshes (it may be points or lines only)."]
    v = sum(len(m.vertices) for m in meshes)
    f = sum(len(m.faces) for m in meshes)
    out = [f"{len(meshes)} mesh(es) · {v:,} vertices · {f:,} triangles"]
    try:
        b = sc.bounds
        ext_ = (b[1] - b[0]).tolist()
        out.append("Size (model units): " + " x ".join(f"{x:.3f}" for x in ext_))
    except Exception:
        pass
    try:
        whole = trimesh.util.concatenate(meshes)
        out.append(f"Surface area {whole.area:.3f}" + (f" · volume {whole.volume:.3f} (closed, 3D-printable shape)" if whole.is_watertight else " · NOT watertight (has holes, fix before 3D printing)"))
    except Exception:
        pass
    return out


def _inspect_archive(name: str, data: bytes) -> list[str]:
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except Exception:
        return ["Archive listing is only supported for ZIP-based files here."]
    infos = z.infolist()
    total = sum(i.file_size for i in infos)
    out = [f"{len(infos)} entries · {_human(total)} unpacked" + (" · WARNING: unusually large when unpacked (possible zip bomb), not extracted" if total > 500 * 1048576 else "")]
    out.append("Contents: " + ", ".join(i.filename for i in infos[:25]) + (" …" if len(infos) > 25 else ""))
    risky = [i.filename for i in infos if i.filename.startswith(("/", "..")) or ".." in Path(i.filename).parts]
    if risky:
        out.append("WARNING: some paths try to escape the folder: " + ", ".join(risky[:3]))
    return out


def _inspect_binary(data: bytes) -> list[str]:
    strings = re.findall(rb"[ -~]{6,}", data[:200000])[:25]
    sample = data[:64]
    out = ["First bytes (hex): " + sample.hex(" ")[:140]]
    if strings:
        out.append("Readable strings found: " + " | ".join(s.decode("ascii", "replace")[:60] for s in strings[:15]))
    out.append("This file is NOT opened or run. Only its bytes were looked at, so what it does cannot be known from here.")
    return out


def inspect_bytes(name: str, data: bytes, run=None, question: str = "") -> str:
    """A plain-text report about any file: what it really is, its details, and (for photos, video, audio) what is in it."""
    kind, label = sniff(name, data)
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    lines = [f"FILE {name}: {_human(len(data))} · detected: {label}"]
    expect = {"png": "PNG", "jpg": "JPEG", "jpeg": "JPEG", "gif": "GIF", "webp": "WebP", "bmp": "BMP", "mp3": "MP3", "wav": "WAV", "flac": "FLAC", "pdf": "PDF", "glb": "GLB", "docx": "Word", "xlsx": "Excel"}
    if ext in expect and expect[ext] not in label and kind != "text":
        lines.append(f"Note: the name ends in .{ext} but the content is {label}.")
    claimed = {"image": IMAGE_EXT, "video": VIDEO_EXT, "audio": AUDIO_EXT, "model3d": MODEL3D_EXT}.get(kind)
    if claimed and ext and ext not in claimed and ext not in expect and not (kind == "video" and ext in AUDIO_EXT):
        lines.append(f"Note: the name ends in .{ext} but the content is {label}.")
    try:
        if kind == "image": lines += _inspect_image(name, data, run, question)
        elif kind in ("video", "audio"): lines += _inspect_av(name, data, run, question, kind)
        elif kind == "model3d": lines += _inspect_3d(name, data)
        elif kind == "archive": lines += _inspect_archive(name, data)
        elif kind == "binary": lines += _inspect_binary(data)
        elif kind == "text": lines.append("Plain text: read it with read_files, it is not summarised here.")
        else: lines.append("Document: read it with read_files to get its text.")
    except Exception as e:
        lines.append(f"Could not finish inspecting it ({type(e).__name__}).")
    return "\n".join(lines)[:MAX_REPORT]


# ------------------------------------------------------------------ editing: a fixed list of operations with checked numbers (no shell, no free-form commands)
def _num(v, lo: float, hi: float, default: float) -> float:
    try:
        x = float(v)
    except (TypeError, ValueError):
        return default
    if x != x or x < lo or x > hi:
        raise MediaError(f"The number {v} is outside the allowed range {lo} to {hi}.")
    return x


IMAGE_OPS = {"resize", "crop", "rotate", "flip", "grayscale", "blur", "sharpen", "brightness", "contrast", "convert", "compress", "text"}
VIDEO_OPS = {"trim", "resize", "speed", "mute", "extract_audio", "gif", "thumbnail", "compress", "convert"}
AUDIO_OPS = {"trim", "convert", "volume", "fade"}


def _edit_image(data: bytes, ops: list[dict], stem: str) -> tuple[str, bytes]:
    from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont, ImageOps
    im = Image.open(io.BytesIO(data))
    im = ImageOps.exif_transpose(im)
    fmt, quality = "PNG", 90
    for op in ops:
        o = str(op.get("op", "")).lower()
        if o == "resize":
            w, h = op.get("width"), op.get("height")
            if not w and not h:
                raise MediaError("resize needs width and/or height.")
            w = int(_num(w, 1, 8000, 0)) if w else None
            h = int(_num(h, 1, 8000, 0)) if h else None
            w = w or max(1, round(im.width * h / im.height))
            h = h or max(1, round(im.height * w / im.width))
            im = im.resize((w, h), Image.LANCZOS)
        elif o == "crop":
            if op.get("aspect"):
                try:
                    a, b = (float(x) for x in str(op["aspect"]).split(":"))
                except ValueError:
                    raise MediaError('aspect must look like "16:9".')
                tw = min(im.width, im.height * a / b)
                th = tw * b / a
                x0, y0 = (im.width - tw) / 2, (im.height - th) / 2
                im = im.crop((round(x0), round(y0), round(x0 + tw), round(y0 + th)))
            else:
                x, y, w, h = (int(_num(op.get(k), 0, 20000, 0)) for k in ("x", "y", "width", "height"))
                if w < 1 or h < 1 or x + w > im.width or y + h > im.height:
                    raise MediaError(f"The crop box is outside the {im.width}x{im.height} picture.")
                im = im.crop((x, y, x + w, y + h))
        elif o == "rotate":
            im = im.rotate(-_num(op.get("degrees"), -360, 360, 90), expand=True)
        elif o == "flip":
            im = ImageOps.mirror(im) if str(op.get("axis", "horizontal")).startswith("h") else ImageOps.flip(im)
        elif o == "grayscale":
            im = ImageOps.grayscale(im)
        elif o == "blur":
            im = im.convert("RGB").filter(ImageFilter.GaussianBlur(_num(op.get("radius"), 0, 50, 4)))
        elif o == "sharpen":
            im = im.convert("RGB").filter(ImageFilter.SHARPEN)
        elif o in ("brightness", "contrast"):
            cls = ImageEnhance.Brightness if o == "brightness" else ImageEnhance.Contrast
            im = cls(im.convert("RGB")).enhance(_num(op.get("factor"), 0, 4, 1.2))
        elif o == "convert":
            f = str(op.get("format", "png")).lower().replace("jpeg", "jpg")
            if f not in ("png", "jpg", "webp"):
                raise MediaError("convert format must be png, jpg or webp.")
            fmt = {"png": "PNG", "jpg": "JPEG", "webp": "WEBP"}[f]
        elif o == "compress":
            quality = int(_num(op.get("quality"), 10, 95, 70))
            if fmt == "PNG":
                fmt = "JPEG"
        elif o == "text":
            txt = str(op.get("text", ""))[:200]
            if not txt:
                raise MediaError("text needs some text.")
            im = im.convert("RGBA")
            size = int(_num(op.get("size"), 8, 400, max(16, im.width // 18)))
            try:
                font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", size)
            except OSError:
                font = ImageFont.load_default()
            dr = ImageDraw.Draw(im)
            box = dr.textbbox((0, 0), txt, font=font)
            tw, th = box[2] - box[0], box[3] - box[1]
            pos = str(op.get("position", "bottom")).lower()
            x = (im.width - tw) // 2 if "left" not in pos and "right" not in pos else (10 if "left" in pos else im.width - tw - 10)
            y = 10 if pos.startswith("top") else (im.height - th - 20 if pos.startswith("bottom") else (im.height - th) // 2)
            color = str(op.get("color", "#ffffff"))
            color = color if re.fullmatch(r"#[0-9a-fA-F]{6}", color) else "#ffffff"
            dr.text((x + 2, y + 2), txt, font=font, fill=(0, 0, 0, 160))
            dr.text((x, y), txt, font=font, fill=color)
        else:
            raise MediaError(f"Unknown photo operation '{o}'. Allowed: {', '.join(sorted(IMAGE_OPS))}.")
    if fmt == "JPEG":
        im = im.convert("RGB")
    buf = io.BytesIO()
    im.save(buf, fmt, **({"quality": quality} if fmt in ("JPEG", "WEBP") else {}))
    return f"{stem}-edited.{ {'PNG': 'png', 'JPEG': 'jpg', 'WEBP': 'webp'}[fmt] }", buf.getvalue()


def _ff(args: list[str], timeout: int = 280) -> None:
    if not shutil.which("ffmpeg"):
        raise MediaError("ffmpeg is not installed in this run (use a task in Auto mode so it gets installed).")
    r = subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", *args], capture_output=True, timeout=timeout)
    if r.returncode != 0:
        raise MediaError("ffmpeg could not do that: " + r.stderr.decode("utf-8", "replace")[-200:])


def _edit_av(data: bytes, name: str, ops: list[dict], stem: str, kind: str) -> tuple[str, bytes]:
    d = tempfile.mkdtemp(prefix="edit-")
    try:
        cur = Path(d) / ("in." + (name.rsplit(".", 1)[-1].lower() if "." in name else "mp4")[:5])
        cur.write_bytes(data)
        out_ext = cur.suffix[1:]
        for n, op in enumerate(ops):
            o = str(op.get("op", "")).lower()
            allowed = VIDEO_OPS if kind == "video" else AUDIO_OPS
            if o not in allowed:
                raise MediaError(f"Unknown {kind} operation '{o}'. Allowed: {', '.join(sorted(allowed))}.")
            nxt_ext, args = out_ext, []
            if o == "trim":
                s, e = _num(op.get("start"), 0, 86400, 0), _num(op.get("end"), 0, 86400, 0)
                if e and e <= s:
                    raise MediaError("trim: end must be after start.")
                args = ["-i", str(cur), "-ss", f"{s}", *(["-to", f"{e}"] if e else [])]
            elif o == "resize":
                args = ["-i", str(cur), "-vf", f"scale={int(_num(op.get('width'), 16, 4096, 720))}:-2"]
            elif o == "speed":
                f = _num(op.get("factor"), 0.5, 4, 1.5)
                args = ["-i", str(cur), "-filter:v", f"setpts=PTS/{f}", "-filter:a", f"atempo={f}"]
            elif o == "mute":
                args = ["-i", str(cur), "-an"]
            elif o == "extract_audio":
                nxt_ext, args = "mp3", ["-i", str(cur), "-vn", "-b:a", "128k"]
            elif o == "gif":
                nxt_ext = "gif"
                args = ["-ss", f"{_num(op.get('start'), 0, 86400, 0)}", "-t", f"{_num(op.get('seconds'), 1, 15, 5)}", "-i", str(cur),
                        "-vf", f"fps=12,scale={int(_num(op.get('width'), 64, 800, 480))}:-2:flags=lanczos"]
            elif o == "thumbnail":
                nxt_ext, args = "jpg", ["-ss", f"{_num(op.get('at'), 0, 86400, 1)}", "-i", str(cur), "-frames:v", "1"]
            elif o == "compress":
                args = ["-i", str(cur), "-c:v", "libx264", "-crf", f"{int(_num(op.get('crf'), 18, 38, 28))}", "-preset", "veryfast", "-c:a", "aac", "-b:a", "96k"]
                nxt_ext = "mp4"
            elif o == "convert":
                f = str(op.get("format", "mp4" if kind == "video" else "mp3")).lower()
                if f not in (("mp4", "webm") if kind == "video" else ("mp3", "wav", "ogg")):
                    raise MediaError("That output format is not allowed.")
                nxt_ext, args = f, ["-i", str(cur)]
            elif o == "volume":
                args = ["-i", str(cur), "-filter:a", f"volume={_num(op.get('factor'), 0, 5, 1.5)}"]
            elif o == "fade":
                fin, fout = _num(op.get("in"), 0, 30, 1), _num(op.get("out"), 0, 30, 1)
                total = float(_ffprobe(str(cur)).get("format", {}).get("duration") or 0)
                args = ["-i", str(cur), "-af", f"afade=t=in:d={fin},afade=t=out:st={max(0, total - fout):.2f}:d={fout}"]
            nxt = Path(d) / f"step{n}.{nxt_ext}"
            _ff([*args, str(nxt)])
            if not nxt.exists() or nxt.stat().st_size == 0:
                raise MediaError("The edit produced an empty file (is the start time after the end of the file?).")
            cur, out_ext = nxt, nxt_ext
        return f"{stem}-edited.{out_ext}", cur.read_bytes()
    except subprocess.TimeoutExpired:
        raise MediaError("The edit took too long (over ~5 minutes) and was stopped. Try a shorter clip.")
    finally:
        shutil.rmtree(d, ignore_errors=True)


def edit_bytes(name: str, data: bytes, ops: list[dict]) -> tuple[str, bytes]:
    """Apply a short list of whitelisted operations to a photo, video or audio file. Returns (new file name, bytes)."""
    if not isinstance(ops, list) or not ops or len(ops) > 6 or not all(isinstance(o, dict) for o in ops):
        raise MediaError('Give 1 to 6 operations, for example [{"op":"trim","start":0,"end":10}].')
    kind, _ = sniff(name, data)
    stem = re.sub(r"[^A-Za-z0-9._-]+", "-", name.rsplit(".", 1)[0])[:50] or "file"
    if kind == "image":
        return _edit_image(data, ops, stem)
    if kind in ("video", "audio"):
        return _edit_av(data, name, ops, stem, kind)
    raise MediaError("Only photos, videos and audio can be edited. For other files use the inspect tool or ask for a conversion script.")
