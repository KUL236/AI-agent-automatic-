"""2D motion-graphics renderer.

Scenes (text cards, bullet lists, quotes, big numbers, photos, video clips) are drawn with Pillow into transparent layers.
ffmpeg then animates the layers (slide + fade in, growing accent line, drifting light orbs, slow zoom on photos) and
mixes voice-over and background music. No browser is needed, so it is fast and deterministic. Output: H.264 + AAC mp4.
"""
from __future__ import annotations

import os
import re
import subprocess
import tempfile
from pathlib import Path
from typing import Callable

from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

ASPECTS = {"vertical": (1080, 1920), "landscape": (1920, 1080), "square": (1080, 1080)}
W, H = ASPECTS["vertical"]          # default (YouTube Shorts / Reels)
FPS = 30
MAX_BYTES = 45_000_000              # the storage bucket allows 50 MB after the newest SQL file
Image.MAX_IMAGE_PIXELS = 80_000_000
PALETTES = [((14, 14, 17), (28, 70, 66)), ((17, 15, 14), (96, 62, 40)), ((15, 15, 20), (62, 54, 104)),
            ((13, 18, 15), (44, 94, 62)), ((20, 14, 16), (108, 48, 62))]
ACCENTS = [(45, 212, 191), (240, 183, 101), (167, 139, 250), (125, 220, 154), (242, 139, 139)]
LATIN_FONTS = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf"]
DEVA_FONTS = ["/usr/share/fonts/truetype/noto/NotoSansDevanagari-Bold.ttf", "/usr/share/fonts/opentype/noto/NotoSansDevanagari-Bold.ttf"]
IMAGE_EXT = {"png", "jpg", "jpeg", "webp", "gif"}
VIDEO_EXT = {"mp4", "mov", "webm", "mkv", "m4v"}
AUDIO_EXT = {"mp3", "wav", "m4a", "ogg", "aac", "flac"}


class VideoError(RuntimeError):
    pass


# ------------------------------------------------------------------ drawing helpers
def _font(text: str, size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    paths = DEVA_FONTS if re.search(r"[ऀ-ॿ]", text) else LATIN_FONTS
    for p in paths:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def _wrap(draw: ImageDraw.ImageDraw, text: str, font, max_w: int) -> list[str]:
    lines, cur = [], ""
    for word in text.split():
        trial = f"{cur} {word}".strip()
        if draw.textlength(trial, font=font) <= max_w or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = word
    if cur:
        lines.append(cur)
    return lines


def gradient_png(path: str, size: tuple[int, int], palette: int) -> None:
    top, bottom = PALETTES[palette % len(PALETTES)]
    col = Image.new("RGB", (1, 256))
    for y in range(256):
        t = y / 255
        col.putpixel((0, y), tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    col.resize(size, Image.BILINEAR).save(path, "PNG")


def orbs_png(path: str, size: tuple[int, int], accent: tuple[int, int, int]) -> tuple[int, int]:
    """Soft glowing circles on a transparent canvas twice as wide as the frame; ffmpeg drifts it slowly."""
    w, h = int(size[0] * 1.6), int(size[1] * 1.3)
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = min(size) // 2
    for cx, cy, rad, a in ((w * 0.25, h * 0.22, r * 0.9, 70), (w * 0.78, h * 0.7, r * 1.1, 55), (w * 0.5, h * 0.48, r * 0.5, 40)):
        d.ellipse((cx - rad, cy - rad, cx + rad, cy + rad), fill=(*accent, a))
    img.filter(ImageFilter.GaussianBlur(r * 0.35)).save(path, "PNG")
    return w, h


def scrim_png(path: str, size: tuple[int, int]) -> None:
    """Dark gradient (strong at the bottom) so text stays readable on top of photos and clips."""
    col = Image.new("RGBA", (1, 256))
    for y in range(256):
        t = y / 255
        col.putpixel((0, y), (0, 0, 0, int(70 + 150 * t * t)))
    col.resize(size, Image.BILINEAR).save(path, "PNG")


def text_png(path: str, text: str, size: int, max_w: int, color=(255, 255, 255), align: str = "center", pill: tuple[int, int, int] | None = None,
             marker: tuple[int, int, int] | None = None, line_gap: float = 1.28) -> tuple[int, int]:
    """Renders wrapped text to a tightly cropped transparent PNG. Returns (width, height)."""
    font = _font(text, size)
    probe = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
    pad_x = int(size * 0.6) if pill else 0
    pad_y = int(size * 0.35) if pill else 0
    indent = int(size * 0.9) if marker else 0
    lines = _wrap(probe, text, font, max_w - indent - 2 * pad_x) or [""]
    lh = int(size * line_gap)
    widths = [probe.textlength(line, font=font) for line in lines]
    w = int(max(widths)) + indent + 2 * pad_x + 12
    h = lh * len(lines) + 2 * pad_y + 12
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if pill:
        d.rounded_rectangle((0, 0, w - 1, h - 1), radius=h // 2, fill=(*pill, 255))
    y = pad_y + 4
    for line, lw in zip(lines, widths):
        x = pad_x + indent + ((w - 2 * pad_x - indent - lw) / 2 if align == "center" else 0)
        d.text((x + 2, y + 3), line, font=font, fill=(0, 0, 0, 120))      # soft shadow
        d.text((x, y), line, font=font, fill=(*color, 255))
        y += lh
    if marker:
        r = int(size * 0.2)
        cy = pad_y + 4 + int(size * 0.62)
        d.ellipse((pad_x, cy - r, pad_x + 2 * r, cy + r), fill=(*marker, 255))
    img.save(path, "PNG")
    return w, h


def prepare_image(src: str, dst: str, size: tuple[int, int]) -> None:
    """Re-encodes any user photo to a bounded JPEG (EXIF-rotated, no metadata)."""
    try:
        img = Image.open(src)
        img = ImageOps.exif_transpose(img)
        if getattr(img, "is_animated", False):
            img.seek(0)
        img = img.convert("RGB")
        limit = int(max(size) * 1.25)
        img.thumbnail((limit, limit))
        img.save(dst, "JPEG", quality=90)
    except Exception as e:
        raise VideoError(f"The image could not be read ({type(e).__name__}).")


# ------------------------------------------------------------------ ffmpeg
def _run(cmd: list[str], timeout: int = 300) -> str:
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except FileNotFoundError:
        raise VideoError("ffmpeg is not installed on this machine.")
    except subprocess.TimeoutExpired:
        raise VideoError("ffmpeg took too long.")
    if r.returncode != 0:
        tail = r.stderr.strip().splitlines()
        raise VideoError("ffmpeg failed: " + (tail[-1][:200] if tail else "unknown error"))
    return r.stdout


def probe(path: str) -> dict:
    out = _run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height:format=duration,size",
                "-of", "default=nw=1", path], 30)
    info: dict = {}
    for line in out.splitlines():
        k, _, v = line.partition("=")
        info.setdefault(k, v)
    streams = re.findall(r"codec_type=(\w+)", out)
    return {"duration": float(info.get("duration", 0) or 0), "size": int(info.get("size", 0) or 0), "width": int(info.get("width", 0) or 0),
            "height": int(info.get("height", 0) or 0), "codec": info.get("codec_name", ""), "has_audio": "audio" in streams,
            "has_video": "video" in streams}


def _ease(t0: float, d: float = 0.6) -> str:
    """ffmpeg expression: 1 -> 0 with ease-out-cubic, starting at t0."""
    return f"pow(1-clip((t-{t0:.2f})/{d:.2f},0,1),3)"


class _Scene:
    """Collects ffmpeg inputs and the filter graph of one scene."""

    def __init__(self, tmp: str, idx: int, size: tuple[int, int], dur: float):
        self.tmp, self.idx, self.size, self.dur = tmp, idx, size, dur
        self.inputs: list[str] = []
        self.filters: list[str] = []
        self.n = 0
        self.cur = ""

    def add_input(self, args: list[str]) -> int:
        self.inputs += args
        self.n += 1
        return self.n - 1

    def layer(self, path: str, x: str, y: str, t0: float, slide: int = 0, fade: float = 0.5) -> None:
        """Overlay a PNG that fades in at t0 and slides up by `slide` pixels."""
        i = self.add_input(["-loop", "1", "-framerate", str(FPS), "-t", f"{self.dur:.2f}", "-i", path])
        self.filters.append(f"[{i}:v]format=rgba,fade=t=in:st={t0:.2f}:d={fade:.2f}:alpha=1[l{i}]")
        yy = f"({y})+{slide}*{_ease(t0)}" if slide else y
        nxt = f"v{i}"
        self.filters.append(f"[{self.cur}][l{i}]overlay=x='{x}':y='{yy}':eval=frame:format=auto[{nxt}]")
        self.cur = nxt

    def growing_bar(self, x: int, y: int, w: int, h: int, color: tuple[int, int, int], t0: float) -> None:
        i = self.add_input(["-f", "lavfi", "-t", f"{self.dur:.2f}", "-i", f"color=c=0x{color[0]:02x}{color[1]:02x}{color[2]:02x}:s={w}x{h}:r={FPS}"])
        self.filters.append(f"[{i}:v]format=rgba,scale=w='max(2,trunc({w}*(1-{_ease(t0, 0.7)})/2)*2)':h={h}:eval=frame[b{i}]")
        nxt = f"v{i}"
        self.filters.append(f"[{self.cur}][b{i}]overlay=x={x}:y={y}:eval=frame:format=auto[{nxt}]")
        self.cur = nxt


def render_scene(sc: dict, idx: int, total: int, tmp: str, size: tuple[int, int], dur: float, audio: str | None, crf: int, out: str) -> None:
    Wd, Hd = size
    portrait = Hd >= Wd
    accent = ACCENTS[(idx // 2) % len(ACCENTS)]
    kind = sc.get("kind", "text")
    media = sc.get("media_path")
    media_kind = sc.get("media_kind")
    s = _Scene(tmp, idx, size, dur)
    margin = int(Wd * 0.09)
    max_w = min(Wd - 2 * margin, int(Hd * 1.25)) if not portrait else Wd - 2 * margin

    # ---- background
    if media and media_kind == "image":
        jpg = f"{tmp}/bg{idx}.jpg"
        prepare_image(media, jpg, size)
        s.add_input(["-loop", "1", "-framerate", str(FPS), "-t", f"{dur:.2f}", "-i", jpg])
        frames = max(1, int(dur * FPS))
        s.filters.append(f"[0:v]scale={int(Wd*1.25)}:{int(Hd*1.25)}:force_original_aspect_ratio=increase,crop={int(Wd*1.25)}:{int(Hd*1.25)},"
                         f"zoompan=z='1+0.14*on/{frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={Wd}x{Hd}:fps={FPS},setsar=1[bg]")
    elif media and media_kind == "video":
        s.add_input(["-stream_loop", "-1", "-t", f"{dur:.2f}", "-i", media])
        s.filters.append(f"[0:v]scale={Wd}:{Hd}:force_original_aspect_ratio=increase,crop={Wd}:{Hd},fps={FPS},setsar=1[bg]")
    else:
        g = f"{tmp}/bg{idx}.png"
        gradient_png(g, size, idx // 2)
        s.add_input(["-loop", "1", "-framerate", str(FPS), "-t", f"{dur:.2f}", "-i", g])
        s.filters.append(f"[0:v]scale={Wd}:{Hd},setsar=1[bg]")
    s.cur = "bg"
    if media:
        sp = f"{tmp}/scrim{idx}.png"
        scrim_png(sp, size)
        s.layer(sp, "0", "0", 0.0, fade=0.01)
    else:
        op = f"{tmp}/orbs{idx}.png"
        ow, oh = orbs_png(op, size, accent)
        i = s.add_input(["-loop", "1", "-framerate", str(FPS), "-t", f"{dur:.2f}", "-i", op])
        s.filters.append(f"[{s.cur}][{i}:v]overlay=x='-{int(ow*0.18)}-{int(ow*0.12)}*t/{dur:.2f}':y='-{int(oh*0.1)}+{int(oh*0.08)}*t/{dur:.2f}':format=auto[orb]")
        s.cur = "orb"

    # ---- content: build a vertical stack of animated blocks, then centre it (or anchor it low over photos / clips)
    heading = (sc.get("heading") or "").strip()
    text = (sc.get("text") or "").strip()
    bullets = [b for b in (sc.get("bullets") or []) if b][:4]
    stat = (sc.get("stat") or "").strip()
    base = int(min(Wd, Hd) * 0.074)
    t_size = base if len(text) < 90 else int(base * 0.86) if len(text) < 150 else int(base * 0.74)
    lower = bool(media)
    items: list[dict] = []          # {"path","w","h","x","t0","slide","gap"} or {"bar": True, "gap": ...}

    def add(name: str, txt: str, size: int, t0: float, slide: int, gap: int, **kw) -> dict:
        path = f"{tmp}/{name}{idx}.png"
        w, h = text_png(path, txt, size, max_w, **kw)
        it = {"path": path, "w": w, "h": h, "x": None, "t0": t0, "slide": slide, "gap": gap}
        items.append(it)
        return it

    if heading:
        dark = sum(accent) > 380
        add("h", heading.upper() if heading.isascii() else heading, int(base * 0.5), 0.15, 40, int(base * 0.55), color=(8, 20, 18) if dark else (255, 255, 255), pill=accent)
    if kind == "stat" and stat:
        add("s", stat, int(base * 2.3), 0.3, 70, int(base * 0.25), color=accent)
    elif kind == "quote":
        add("q", "\u201c", int(base * 2.2), 0.1, 30, -int(base * 0.5), color=accent)
    if kind == "bullets" and bullets:
        if text:
            add("t", text, int(t_size * 0.8), 0.35, 40, int(base * 0.55), color=(215, 215, 222))
        step = max(0.55, (dur - 1.4) / max(1, len(bullets)))
        group = []
        for k, b in enumerate(bullets):
            group.append(add(f"b{k}_", b, int(base * 0.68), 0.6 + k * step, 50, int(base * 0.24), align="left", marker=accent))
        left = (Wd - max(g["w"] for g in group)) // 2
        for g in group:
            g["x"] = left
    elif text:
        add("t", text, t_size if kind != "stat" else int(t_size * 0.8), 0.35, 60, int(base * 0.5), color=(255, 255, 255))
        if kind in ("title", "text", "quote") and not lower:
            items.append({"bar": True, "gap": 0, "h": 10, "t0": 0.8})

    total_h = sum((it["h"] + it["gap"]) for it in items) - (items[-1]["gap"] if items else 0)
    y = int(Hd * 0.86) - total_h if lower else int((Hd - total_h) * 0.46)
    y = max(int(Hd * 0.05), y)
    text_w = max([it["w"] for it in items if "path" in it] or [Wd // 2])
    for it in items:
        if it.get("bar"):
            bw = min(Wd - 2 * margin, text_w)
            s.growing_bar((Wd - bw) // 2, y + 8, bw, it["h"], accent, it["t0"])
            y += it["h"] + 8
            continue
        s.layer(it["path"], str(it["x"]) if it["x"] is not None else f"({Wd}-w)/2", str(y), it["t0"], slide=it["slide"])
        y += it["h"] + it["gap"]

    # ---- progress segments (static)
    pg = f"{tmp}/p{idx}.png"
    seg_w = max(8, (Wd - 2 * margin - (total - 1) * 8) // total)
    prog = Image.new("RGBA", (Wd, 24), (0, 0, 0, 0))
    pd = ImageDraw.Draw(prog)
    for k in range(total):
        x0 = margin + k * (seg_w + 8)
        pd.rounded_rectangle((x0, 4, x0 + seg_w, 14), radius=5, fill=(*accent, 255) if k <= idx else (255, 255, 255, 70))
    prog.save(pg, "PNG")
    s.layer(pg, "0", str(Hd - int(Hd * 0.07)), 0.0, fade=0.01)

    # ---- fade in/out of the whole scene, then encode
    s.filters.append(f"[{s.cur}]fade=t=in:st=0:d=0.18,fade=t=out:st={max(0.0, dur - 0.18):.2f}:d=0.18,format=yuv420p[vout]")
    a_idx = s.add_input(["-i", audio] if audio else ["-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono"])
    script = Path(tmp, f"fg{idx}.txt")
    script.write_text(";\n".join(s.filters))
    cmd = ["ffmpeg", "-y", *s.inputs, "-filter_complex_script", str(script), "-map", "[vout]", "-map", f"{a_idx}:a",
           "-t", f"{dur:.2f}", "-c:v", "libx264", "-preset", "veryfast", "-crf", str(crf), "-pix_fmt", "yuv420p", "-r", str(FPS),
           "-c:a", "aac", "-b:a", "96k", "-ar", "44100", "-ac", "1", "-movflags", "+faststart", out]
    _run(cmd, 420)


def _mix_audio(video: str, out: str, duration: float, voiceover: str | None, music: str | None, tmp: str) -> None:
    if not voiceover and not music:
        os.replace(video, out)
        return
    inputs = ["-i", video]
    chain, labels = [], []
    if voiceover:
        inputs += ["-i", voiceover]
        chain.append(f"[{len(labels) + 1}:a]aresample=44100,volume=1.0,apad[vo]")
        labels.append("vo")
    else:
        chain.append("[0:a]aresample=44100[vo]")
        labels.append("vo")
    if music:
        inputs += ["-stream_loop", "-1", "-i", music]
        idx = 2 if voiceover else 1
        vol = 0.22 if (voiceover or probe(video)["has_audio"]) else 0.6
        chain.append(f"[{idx}:a]aresample=44100,volume={vol},afade=t=out:st={max(0.0, duration - 1.5):.2f}:d=1.5[mu]")
        labels.append("mu")
    mix = f"[{']['.join(labels)}]amix=inputs={len(labels)}:duration=first:dropout_transition=0:normalize=0[aout]" if len(labels) > 1 else "[vo]anull[aout]"
    chain.append(mix)
    _run(["ffmpeg", "-y", *inputs, "-filter_complex", ";".join(chain), "-map", "0:v", "-map", "[aout]", "-t", f"{duration:.2f}",
          "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", out], 300)


def render_video(scenes: list[dict], out_path: str, language: str = "en", tts: Callable[..., bool] | None = None,
                 voice: str | None = None, log: Callable[[str], None] = lambda m: None, aspect: str = "vertical",
                 music: str | None = None, voiceover: str | None = None) -> dict:
    """scenes: [{"heading","text","kind","bullets","stat","media_path","media_kind"}]. Returns probe info + {"voiced"}.

    music: path of an audio file played quietly under everything. voiceover: path of the user's own narration; it replaces the
    generated voice and the scene lengths are spread over its duration in proportion to the amount of text."""
    if not scenes:
        raise VideoError("No scenes to render.")
    size = ASPECTS.get(aspect, ASPECTS["vertical"])
    vo_dur = probe(voiceover)["duration"] if voiceover else 0.0
    if voiceover and vo_dur < 1:
        raise VideoError("The voice-over file has no audio.")
    with tempfile.TemporaryDirectory() as tmp:
        for crf in (28, 33, 38):
            clips, voiced, durs = [], 0, []
            weights = [max(3, len(sc["text"].split())) for sc in scenes]
            vo_durs: list[float] = []
            if voiceover:                       # spread the narration over the scenes; never longer than the narration itself
                raw = [max(1.8, vo_dur * w / sum(weights)) for w in weights]
                k = min(1.0, vo_dur / sum(raw))
                vo_durs = [r * k for r in raw]
            for i, sc in enumerate(scenes):
                audio = None
                if voiceover:
                    dur = vo_durs[i]
                elif tts:
                    mp3 = f"{tmp}/a{i}.mp3"
                    if tts(sc["text"], language, mp3, voice) and os.path.exists(mp3) and os.path.getsize(mp3) > 500:
                        audio = mp3
                        voiced += 1
                    dur = (probe(audio)["duration"] + 0.6) if audio else max(3.5, len(sc["text"].split()) / 2.5 + 1.0)
                else:
                    dur = max(3.5, len(sc["text"].split()) / 2.5 + 1.0)
                if sc.get("media_kind") == "video" and not audio and not voiceover:
                    dur = max(dur, 4.0)
                clip = f"{tmp}/c{i}.mp4"
                render_scene(sc, i, len(scenes), tmp, size, dur, audio, crf, clip)
                clips.append(clip)
                durs.append(dur)
            listing = Path(tmp, "list.txt")
            listing.write_text("".join(f"file '{c}'\n" for c in clips))
            joined = f"{tmp}/joined.mp4"
            _run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(listing), "-c", "copy", "-movflags", "+faststart", joined], 300)
            total = sum(durs)
            _mix_audio(joined, out_path, total, voiceover, music, tmp)
            info = probe(out_path)
            if info["size"] <= MAX_BYTES:
                break
            log("Video was large; re-encoding smaller.")
        if info["size"] > MAX_BYTES:
            raise VideoError("The video is larger than 45 MB even after compression. Use fewer or shorter clips.")
        if voiced == 0 and tts and not voiceover:
            log("Voice-over was unavailable, so the video has on-screen text only.")
        return {**info, "voiced": voiced + (len(scenes) if voiceover else 0), "music": bool(music), "size_px": size}
