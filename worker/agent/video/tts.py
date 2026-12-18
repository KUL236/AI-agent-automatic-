"""Text to speech with edge-tts (free, no key; uses Microsoft's online voices). Failure is not fatal: the video is made silent."""
from __future__ import annotations

import asyncio

VOICES = {"en": "en-US-AriaNeural", "hi": "hi-IN-SwaraNeural"}


async def _save(text: str, voice: str, path: str, rate: str) -> None:
    import edge_tts

    await asyncio.wait_for(edge_tts.Communicate(text, voice, rate=rate).save(path), timeout=45)


def synthesize(text: str, language: str, path: str, voice: str | None = None, rate: str = "+0%") -> bool:
    try:
        asyncio.run(_save(text, voice or VOICES.get(language, VOICES["en"]), path, rate))
        return True
    except Exception:
        return False
