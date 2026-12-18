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


_MIME = {".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska", ".m4v": "video/mp4", ".avi": "video/x-msvideo"}


def why(r) -> str:
    """YouTube's own reason for a refusal, turned into something the person can act on (the bare status code hid it before)."""
    reason, msg = "", ""
    try:
        e = (r.json() or {}).get("error", {})
        if isinstance(e, dict):
            msg = str(e.get("message", ""))[:160]
            errs = e.get("errors") or []
            reason = str((errs[0] or {}).get("reason", "")) if errs else str(e.get("status", ""))
    except Exception:
        msg = (r.text or "")[:120]
    hints = {
        "quotaExceeded": "The daily YouTube API quota is used up (one upload costs 1600 of the 10,000 free units, so about 6 uploads a day). Try again tomorrow.",
        "uploadLimitExceeded": "This channel reached its daily upload limit. Try again later.",
        "youtubeSignupRequired": "This Google account has no YouTube channel yet. Open youtube.com once and create a channel.",
        "insufficientPermissions": "The saved login has no upload permission. In Connected Accounts press Reconnect and tick ALL the boxes.",
        "forbidden": "YouTube refused access. In Connected Accounts press Reconnect and tick ALL the boxes.",
        "accessNotConfigured": "The YouTube Data API v3 is not switched on in your Google Cloud project (APIs & Services > Library > YouTube Data API v3 > Enable).",
        "authError": "The Google login expired. Press Reconnect in Connected Accounts.",
        "invalidVideoMetadata": "YouTube did not accept the title or description (too long or invalid characters).",
    }
    hint = hints.get(reason) or ("The Google login is not valid any more. Press Reconnect in Connected Accounts." if r.status_code == 401 else "")
    return f"{hint or 'YouTube refused the request.'} (code {r.status_code}{', ' + reason if reason else ''}{': ' + msg if msg and not hint else ''})"


def upload(token: str, data: bytes, p: dict, filename: str = "video.mp4") -> dict:
    ext = "." + filename.rsplit(".", 1)[-1].lower() if "." in filename else ".mp4"
    mime = _MIME.get(ext, "video/mp4")
    meta = {"snippet": {"title": p["title"], "description": p["description"], "tags": p.get("tags", []), "categoryId": "22"},
            "status": {"privacyStatus": p["privacy"], "selfDeclaredMadeForKids": False}}
    r = request("POST", UPLOAD, params={"uploadType": "resumable", "part": "snippet,status"},
                headers={**_h(token), "X-Upload-Content-Length": str(len(data)), "X-Upload-Content-Type": mime, "Content-Type": "application/json; charset=UTF-8"}, json=meta)
    if r.status_code != 200 or not r.headers.get("location"):
        raise AccountError(f"YouTube did not start the upload. {why(r)}")
    loc = r.headers["location"]
    up, sent, last = None, 0, ""
    for _attempt in range(3):          # a dropped connection or a 5xx resumes from where YouTube stopped, it does not start over
        try:
            hdr = {"Content-Type": mime}
            if sent:
                hdr["Content-Range"] = f"bytes {sent}-{len(data) - 1}/{len(data)}"
            up = request("PUT", loc, content=data[sent:], headers=hdr, timeout=900)
            if up.status_code in (200, 201):
                break
            last = why(up)
            if up.status_code < 500 and up.status_code != 308:
                raise AccountError(f"The video upload was refused. {last}")
        except AccountError as e:
            if "refused" in str(e):
                raise
            last = str(e)
        try:                            # ask YouTube how many bytes it has
            q = request("PUT", loc, headers={"Content-Range": f"bytes */{len(data)}"}, timeout=60)
            if q.status_code in (200, 201):
                up = q
                break
            rng = q.headers.get("range", "")
            sent = int(rng.split("-")[-1]) + 1 if q.status_code == 308 and "-" in rng else 0
        except Exception:
            sent = 0
        up = None
    if up is None or up.status_code not in (200, 201):
        raise AccountError(f"The video upload did not finish after 3 tries. {last}")
    body = up.json()
    vid = body.get("id")
    status = dict(body.get("status") or {})
    actual = status.get("privacyStatus") or p["privacy"]
    want = p["privacy"]
    tried = False
    if want != "private" and actual != want and vid:
        # YouTube often locks API uploads to private. Try once to set what the user asked for, and report what really happened.
        tried = True
        status["privacyStatus"] = want
        try:
            ur = request("PUT", f"{API}/videos", params={"part": "status"}, headers=_h(token), json={"id": vid, "status": status})
            if ur.status_code == 200:
                actual = (ur.json().get("status") or {}).get("privacyStatus") or actual
        except AccountError:
            pass
    return {"video_id": vid, "url": f"https://youtu.be/{vid}", "requested_privacy": want, "actual_privacy": actual,
            "note": privacy_note(want, actual, tried)}


def privacy_note(want: str, actual: str, tried: bool) -> str:
    if want == "private" or actual == want:
        return f"The video is {actual} on YouTube."
    return (f"YouTube kept the video {actual.upper()} although {want} was requested" + (" (a second attempt to change it was also refused)" if tried else "") + ". "
            "This is YouTube's rule for API projects that have not passed the API compliance audit, not an error in the agent. "
            "Open YouTube Studio > Content, tick the video and change Visibility to Public by hand, or apply for the audit (Google's 'YouTube API Services - Audit and Quota Extension Form') so the agent can publish directly.")
