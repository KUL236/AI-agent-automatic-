from __future__ import annotations

import re

from .base import AccountError, call, request

API = "https://www.googleapis.com/youtube/v3"
UPLOAD = "https://www.googleapis.com/upload/youtube/v3/videos"
VIDEO_EXT = {"mp4", "mov", "webm", "mkv", "avi", "m4v"}


def _h(t: str) -> dict:
    return {"Authorization": f"Bearer {t}"}


def channel(token: str) -> dict:
    d = call("GET", f"{API}/channels", "YouTube channel", headers=_h(token), params={"part": "snippet,statistics", "mine": "true"})
    it = (d.get("items") or [None])[0]
    if not it:
        raise AccountError("No YouTube channel found for this account.")
    st = it.get("statistics", {})
    return {"id": it["id"], "title": it["snippet"]["title"], "subscribers": st.get("subscriberCount"), "views": st.get("viewCount"), "videos": st.get("videoCount")}


def videos(token: str, max_results: int = 10) -> list[dict]:
    max_results = max(1, min(int(max_results or 10), 25))
    ch = call("GET", f"{API}/channels", "YouTube channel", headers=_h(token), params={"part": "contentDetails", "mine": "true"})
    items = ch.get("items") or []
    if not items:
        raise AccountError("No YouTube channel found for this account.")
    uploads = items[0]["contentDetails"]["relatedPlaylists"]["uploads"]
    pl = call("GET", f"{API}/playlistItems", "YouTube videos", headers=_h(token), params={"part": "contentDetails", "playlistId": uploads, "maxResults": max_results})
    ids = [i["contentDetails"]["videoId"] for i in pl.get("items", [])]
    if not ids:
        return []
    d = call("GET", f"{API}/videos", "YouTube videos", headers=_h(token), params={"part": "snippet,statistics,status", "id": ",".join(ids)})
    return [{"id": v["id"], "title": v["snippet"]["title"], "published": v["snippet"]["publishedAt"], "privacy": v.get("status", {}).get("privacyStatus"),
             "views": v.get("statistics", {}).get("viewCount"), "likes": v.get("statistics", {}).get("likeCount"), "comments": v.get("statistics", {}).get("commentCount")}
            for v in d.get("items", [])]


def comments(token: str, video_id: str, max_results: int = 20) -> list[dict]:
    if not re.fullmatch(r"[A-Za-z0-9_-]{6,20}", video_id or ""):
        raise AccountError("Invalid video id.")
    d = call("GET", f"{API}/commentThreads", "YouTube comments", headers=_h(token),
             params={"part": "snippet", "videoId": video_id, "maxResults": max(1, min(int(max_results or 20), 50)), "order": "time", "textFormat": "plainText"})
    out = []
    for t in d.get("items", []):
        c = t["snippet"]["topLevelComment"]
        out.append({"comment_id": c["id"], "author": c["snippet"].get("authorDisplayName"), "text": c["snippet"].get("textDisplay", "")[:500], "published": c["snippet"].get("publishedAt")})
    return out


def validate_reply(p: dict) -> dict:
    cid, text = str(p.get("comment_id", "")), str(p.get("text", "")).strip()
    if not re.fullmatch(r"[A-Za-z0-9_.-]{10,100}", cid):
        raise AccountError("Invalid comment id.")
    if not text or len(text) > 1000:
        raise AccountError("A reply must be 1 to 1,000 characters.")
    return {"comment_id": cid, "text": text}


def reply_comment(token: str, p: dict) -> dict:
    p = validate_reply(p)
    d = call("POST", f"{API}/comments", "YouTube reply", headers=_h(token), params={"part": "snippet"},
             json={"snippet": {"parentId": p["comment_id"], "textOriginal": p["text"]}})
    return {"reply_id": d.get("id")}


def validate_upload(p: dict, filename: str) -> dict:
    title, desc = str(p.get("title", "")).strip(), str(p.get("description", "")).strip()
    privacy = str(p.get("privacy", "private")).lower()
    if not title or len(title) > 100 or "<" in title or ">" in title:
        raise AccountError("The video title must be 1 to 100 characters without < or >.")
    if len(desc) > 5000:
        raise AccountError("The description is limited to 5,000 characters.")
    if privacy not in ("private", "unlisted", "public"):
        raise AccountError("Privacy must be private, unlisted or public.")
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext not in VIDEO_EXT:
        raise AccountError(f"'{filename}' is not a supported video file ({', '.join(sorted(VIDEO_EXT))}).")
    tags = [str(t)[:30] for t in (p.get("tags") or [])][:10]
    return {"title": title, "description": desc, "privacy": privacy, "tags": tags}


def upload(token: str, data: bytes, p: dict) -> dict:
    meta = {"snippet": {"title": p["title"], "description": p["description"], "tags": p.get("tags", [])}, "status": {"privacyStatus": p["privacy"]}}
    r = request("POST", UPLOAD, params={"uploadType": "resumable", "part": "snippet,status"},
                headers={**_h(token), "X-Upload-Content-Length": str(len(data)), "X-Upload-Content-Type": "video/*", "Content-Type": "application/json; charset=UTF-8"}, json=meta)
    if r.status_code != 200 or not r.headers.get("location"):
        raise AccountError(f"YouTube refused the upload ({r.status_code}). Check the account's upload permission and daily quota.")
    up = request("PUT", r.headers["location"], content=data, headers={"Content-Type": "video/*"}, timeout=600)
    if up.status_code not in (200, 201):
        raise AccountError(f"The video upload failed ({up.status_code}).")
    vid = up.json().get("id")
    return {"video_id": vid, "url": f"https://youtu.be/{vid}", "requested_privacy": p["privacy"],
            "note": "Videos uploaded through an unaudited API project are forced to private by YouTube until the project passes an API audit."}
