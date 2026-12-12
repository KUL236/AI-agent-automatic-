from __future__ import annotations

import base64
import re
from email.message import EmailMessage

from bs4 import BeautifulSoup

from .base import AccountError, call

API = "https://gmail.googleapis.com/gmail/v1/users/me"
EMAIL_RE = re.compile(r"^[^@\s<>\",;]+@[^@\s<>\",;]+\.[A-Za-z]{2,}$")


def _h(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _header(msg: dict, name: str) -> str:
    for h in msg.get("payload", {}).get("headers", []):
        if h["name"].lower() == name.lower():
            return h["value"]
    return ""


def search(token: str, query: str = "", max_results: int = 10) -> list[dict]:
    max_results = max(1, min(int(max_results or 10), 20))
    data = call("GET", f"{API}/messages", "Gmail search", headers=_h(token), params={"q": query[:300], "maxResults": max_results})
    out = []
    for m in data.get("messages", []):
        msg = call("GET", f"{API}/messages/{m['id']}", "Gmail read", headers=_h(token),
                   params=[("format", "metadata"), ("metadataHeaders", "From"), ("metadataHeaders", "Subject"), ("metadataHeaders", "Date")])
        out.append({"id": msg["id"], "thread_id": msg.get("threadId"), "from": _header(msg, "From"), "subject": _header(msg, "Subject"),
                    "date": _header(msg, "Date"), "snippet": msg.get("snippet", "")[:200], "unread": "UNREAD" in msg.get("labelIds", [])})
    return out


def _decode(data: str) -> str:
    return base64.urlsafe_b64decode(data + "=" * (-len(data) % 4)).decode("utf-8", errors="replace")


def _body(payload: dict) -> str:
    plain, html = [], []

    def walk(p: dict):
        mt = p.get("mimeType", "")
        data = p.get("body", {}).get("data")
        if data and mt == "text/plain":
            plain.append(_decode(data))
        elif data and mt == "text/html":
            html.append(_decode(data))
        for sub in p.get("parts", []) or []:
            walk(sub)

    walk(payload)
    if plain:
        return "\n".join(plain)
    if html:
        return BeautifulSoup("\n".join(html), "html.parser").get_text("\n")
    return ""


def read(token: str, message_id: str) -> dict:
    if not re.fullmatch(r"[A-Za-z0-9_-]{6,64}", message_id or ""):
        raise AccountError("Invalid Gmail message id.")
    msg = call("GET", f"{API}/messages/{message_id}", "Gmail read", headers=_h(token), params={"format": "full"})
    body = re.sub(r"\n{3,}", "\n\n", _body(msg.get("payload", {})).strip())
    return {"id": msg["id"], "thread_id": msg.get("threadId"), "from": _header(msg, "From"), "to": _header(msg, "To"),
            "subject": _header(msg, "Subject"), "date": _header(msg, "Date"), "message_id": _header(msg, "Message-ID"), "body": body[:8000]}


def _clean_header(v: str, what: str) -> str:
    if "\r" in v or "\n" in v:
        raise AccountError(f"{what} contains a line break, which is not allowed.")
    return v.strip()


def validate_message(params: dict) -> dict:
    recipients = [x.strip() for x in str(params.get("to", "")).replace(";", ",").split(",") if x.strip()]
    if not recipients or len(recipients) > 5:
        raise AccountError("An email needs 1 to 5 recipients.")
    for r in recipients:
        if not EMAIL_RE.match(r):
            raise AccountError(f"'{r[:60]}' is not a valid email address.")
    subject = _clean_header(str(params.get("subject", "")), "Subject")
    body = str(params.get("body", "")).strip()
    if not subject or len(subject) > 200:
        raise AccountError("The subject must be 1 to 200 characters.")
    if not body or len(body) > 20000:
        raise AccountError("The email body must be 1 to 20,000 characters.")
    out = {"to": ", ".join(recipients), "subject": subject, "body": body}
    if params.get("reply_to_id"):
        if not re.fullmatch(r"[A-Za-z0-9_-]{6,64}", str(params["reply_to_id"])):
            raise AccountError("Invalid reply_to_id.")
        out["reply_to_id"] = str(params["reply_to_id"])
    return out


def _raw(token: str, p: dict) -> tuple[str, str | None]:
    msg = EmailMessage()
    msg["To"], msg["Subject"] = p["to"], p["subject"]
    thread = None
    if p.get("reply_to_id"):
        orig = call("GET", f"{API}/messages/{p['reply_to_id']}", "Gmail read", headers=_h(token),
                    params=[("format", "metadata"), ("metadataHeaders", "Message-ID"), ("metadataHeaders", "References")])
        thread = orig.get("threadId")
        mid, refs = _header(orig, "Message-ID"), _header(orig, "References")
        if mid and "\n" not in mid and "\r" not in mid:
            msg["In-Reply-To"] = mid
            msg["References"] = (refs + " " + mid).strip() if "\n" not in refs and "\r" not in refs else mid
    msg.set_content(p["body"])
    return base64.urlsafe_b64encode(msg.as_bytes()).decode(), thread


def draft(token: str, params: dict) -> dict:
    p = validate_message(params)
    raw, thread = _raw(token, p)
    message = {"raw": raw, **({"threadId": thread} if thread else {})}
    res = call("POST", f"{API}/drafts", "Gmail draft", headers=_h(token), json={"message": message})
    return {"draft_id": res.get("id"), "to": p["to"], "subject": p["subject"]}


def send(token: str, params: dict) -> dict:
    p = validate_message(params)
    raw, thread = _raw(token, p)
    body = {"raw": raw, **({"threadId": thread} if thread else {})}
    res = call("POST", f"{API}/messages/send", "Gmail send", headers=_h(token), json=body)
    return {"message_id": res.get("id"), "to": p["to"], "subject": p["subject"]}
