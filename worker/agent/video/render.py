"""Renders a vertical 1080x1920 H.264 video from scenes: Pillow text cards + (optional) voice-over, assembled with ffmpeg."""
from __future__ import annotations

import os
import re
import subprocess
import tempfile
from pathlib import Path
from typing import Callable

from PIL import Image, ImageDraw, ImageFont

W, H, FPS = 1080, 1920, 30
MAX_BYTES = 9_500_000  # stays under the 10 MB storage limit
PALETTES = [((16, 20, 38), (74, 52, 140)), ((10, 32, 40), (24, 110, 120)), ((38, 18, 30), (140, 52, 90)),
            ((18, 28, 18), (60, 120, 70)), ((30, 24, 14), (150, 100, 40))]
LATIN_FONTS = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf"]
DEVA_FONTS = ["/usr/share/fonts/truetype/noto/NotoSansDevanagari-Bold.ttf", "/usr/share/fonts/opentype/noto/NotoSansDevanagari-Bold.ttf"]


class VideoError(RuntimeError):
    pass


def _font(text: str, size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    paths = DEVA_FONTS if re.search(r"[\u0900-\u097F]", text) else LATIN_FONTS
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


def make_frame(path: str, heading: str, text: str, index: int, total: int, palette: int = 0) -> None:
    top, bottom = PALETTES[palette % len(PALETTES)]
    img = Image.new("RGB", (W, H), top)
    px = img.load()
    for y in range(H):  # vertical gradient
        t = y / (H - 1)
        row = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
        for x in range(W):
            px[x, y] = row
    d = ImageDraw.Draw(img)
    size = 76 if len(text) < 90 else 64 if len(text) < 150 else 54
    font = _font(text, size)
    lines = _wrap(d, text, font, W - 160)
    lh = int(size * 1.35)
    y = (H - lh * len(lines)) // 2
    for line in lines:
        w = d.textlength(line, font=font)
        d.text(((W - w) / 2, y), line, font=font, fill=(255, 255, 255))
        y += lh
    if heading:
        hf = _font(heading, 46)
        hw = d.textlength(heading.upper() if heading.isascii() else heading, font=hf)
        d.text(((W - hw) / 2, 330), heading.upper() if heading.isascii() else heading, font=hf, fill=(210, 215, 255))
    bar_w = int((W - 200) * (index + 1) / total)  # progress bar
    d.rounded_rectangle((100, H - 190, W - 100, H - 174), 8, fill=(255, 255, 255, 40) if False else (90, 90, 120))
    d.rounded_rectangle((100, H - 190, 100 + bar_w, H - 174), 8, fill=(255, 255, 255))
    img.save(path, "PNG")


def _run(cmd: list[str], timeout: int = 180) -> str:
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except FileNotFoundError:
        raise VideoError("ffmpeg is not installed on this machine.")
    except subprocess.TimeoutExpired:
        raise VideoError("ffmpeg took too long.")
    if r.returncode != 0:
        raise VideoError("ffmpeg failed: " + r.stderr.strip().splitlines()[-1][:200] if r.stderr.strip() else "ffmpeg failed")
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
            "height": int(info.get("height", 0) or 0), "codec": info.get("codec_name", ""), "has_audio": "audio" in streams}


def _clip(frame: str, audio: str | None, seconds: float, out: str, crf: int) -> None:
    cmd = ["ffmpeg", "-y", "-loop", "1", "-framerate", str(FPS), "-i", frame]
    cmd += ["-i", audio] if audio else ["-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono"]
    cmd += ["-t", f"{seconds:.2f}", "-c:v", "libx264", "-tune", "stillimage", "-preset", "veryfast", "-crf", str(crf), "-pix_fmt", "yuv420p",
            "-r", str(FPS), "-vf", f"scale={W}:{H},format=yuv420p", "-c:a", "aac", "-b:a", "96k", "-ar", "44100", "-ac", "1", "-movflags", "+faststart", out]
    _run(cmd)


def render_video(scenes: list[dict], out_path: str, language: str = "en", tts: Callable[..., bool] | None = None,
                 voice: str | None = None, log: Callable[[str], None] = lambda m: None) -> dict:
    """scenes: [{"heading","text"}]. Returns {"duration","size","voiced"}."""
    if not scenes:
        raise VideoError("No scenes to render.")
    with tempfile.TemporaryDirectory() as tmp:
        for crf in (30, 36):
            clips, voiced = [], 0
            for i, sc in enumerate(scenes):
                frame = f"{tmp}/f{i}.png"
                make_frame(frame, sc.get("heading", ""), sc["text"], i, len(scenes), palette=i // 2)
                audio = None
                if tts:
                    mp3 = f"{tmp}/a{i}.mp3"
                    if tts(sc["text"], language, mp3, voice) and os.path.exists(mp3) and os.path.getsize(mp3) > 500:
                        audio = mp3
                        voiced += 1
                dur = (probe(audio)["duration"] + 0.5) if audio else max(3.0, len(sc["text"].split()) / 2.5 + 0.8)
                clip = f"{tmp}/c{i}.mp4"
                _clip(frame, audio, dur, clip, crf)
                clips.append(clip)
            listing = Path(tmp, "list.txt")
            listing.write_text("".join(f"file '{c}'\n" for c in clips))
            _run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(listing), "-c", "copy", "-movflags", "+faststart", out_path], 240)
            info = probe(out_path)
            if info["size"] <= MAX_BYTES:
                break
            log("Video was large; re-encoding smaller.")
        if info["size"] > MAX_BYTES:
            raise VideoError("The video is larger than 10 MB even after compression. Use a shorter length.")
        if voiced == 0 and tts:
            log("Voice-over was unavailable, so the video is silent with on-screen text.")
        return {**info, "voiced": voiced}
