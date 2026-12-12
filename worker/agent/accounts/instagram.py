from __future__ import annotations

import os
import re
import time

from .base import AccountError, call

VERSION = os.environ.get("IG_API_VERSION", "v23.0")
BASE = f"https://graph.instagram.com/{VERSION}"
IMG_EXT, VID_EXT = {"jpg", "jpeg", "png"}, {"mp4", "mov"}
POLL_SECONDS = 5


def _h(t: str) -> dict:
    return {"Authorization": f"Bearer {t}"}


def profile(token: str) -> dict:
    return call("GET", f"{BASE}/me", "Instagram profile", headers=_h(token),
                params={"fields": "user_id,username,account_type,media_count,followers_count,follows_count"})


def media(token: str, limit: int = 12) -> list[dict]:
    d = call("GET", f"{BASE}/me/media", "Instagram media", headers=_h(token),
             params={"fields": "id,caption,media_type,permalink,timestamp,like_count,comments_count", "limit": max(1, min(int(limit or 12), 30))})
    return [{**m, "caption": (m.get("caption") or "")[:200]} for m in d.get("data", [])]


def _id(v: str, what: str) -> str:
    if not re.fullmatch(r"[0-9_]{5,40}", str(v or "")):
        raise AccountError(f"Invalid {what}.")
    return str(v)


def insights(token: str, media_id: str) -> dict:
    mid = _id(media_id, "media id")
    try:
        d = call("GET", f"{BASE}/{mid}/insights", "Instagram insights", headers=_h(token), params={"metric": "reach,saved,shares,likes,comments"})
        return {m["name"]: (m.get("values") or [{}])[0].get("value") for m in d.get("data", [])}
    except AccountError as e:
        return {"unavailable": str(e)[:200]}


def comments(token: str, media_id: str, limit: int = 20) -> list[dict]:
    d = call("GET", f"{BASE}/{_id(media_id, 'media id')}/comments", "Instagram comments", headers=_h(token),
             params={"fields": "id,text,username,timestamp", "limit": max(1, min(int(limit or 20), 50))})
    return [{"comment_id": c["id"], "username": c.get("username"), "text": (c.get("text") or "")[:500], "timestamp": c.get("timestamp")} for c in d.get("data", [])]


def validate_reply(p: dict) -> dict:
    text = str(p.get("text", "")).strip()
    if not text or len(text) > 2200:
        raise AccountError("A reply must be 1 to 2,200 characters.")
    return {"comment_id": _id(p.get("comment_id"), "comment id"), "text": text}


def reply_comment(token: str, p: dict) -> dict:
    p = validate_reply(p)
    d = call("POST", f"{BASE}/{p['comment_id']}/replies", "Instagram reply", headers=_h(token), data={"message": p["text"]})
    return {"reply_id": d.get("id")}


def validate_publish(p: dict, filename: str) -> dict:
    caption = str(p.get("caption", "")).strip()
    if len(caption) > 2200:
        raise AccountError("Instagram captions are limited to 2,200 characters.")
    if caption.count("#") > 30:
        raise AccountError("Instagram allows at most 30 hashtags.")
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    kind = "image" if ext in IMG_EXT else "reel" if ext in VID_EXT else ""
    if not kind:
        raise AccountError(f"'{filename}' must be a JPG/PNG image or an MP4/MOV video.")
    return {"caption": caption, "kind": kind}


def publish(token: str, user_id: str, media_url: str, p: dict) -> dict:
    data = {"caption": p["caption"]}
    if p["kind"] == "image":
        data["image_url"] = media_url
    else:
        data.update(media_type="REELS", video_url=media_url)
    uid = _id(user_id, "account id") if user_id != "me" else "me"
    c = call("POST", f"{BASE}/{uid}/media", "Instagram create post", headers=_h(token), data=data)
    cid = c.get("id")
    if not cid:
        raise AccountError("Instagram did not create the post container.")
    for _ in range(30):
        s = call("GET", f"{BASE}/{cid}", "Instagram processing", headers=_h(token), params={"fields": "status_code"})
        code = s.get("status_code")
        if code == "FINISHED":
            break
        if code in ("ERROR", "EXPIRED"):
            raise AccountError(f"Instagram could not process the media ({code}).")
        time.sleep(POLL_SECONDS)
    else:
        raise AccountError("Instagram is still processing the media. It was not published; try again later.")
    pub = call("POST", f"{BASE}/{uid}/media_publish", "Instagram publish", headers=_h(token), data={"creation_id": cid})
    link = ""
    try:
        link = call("GET", f"{BASE}/{pub['id']}", "Instagram post", headers=_h(token), params={"fields": "permalink"}).get("permalink", "")
    except AccountError:
        pass
    return {"media_id": pub.get("id"), "permalink": link}
