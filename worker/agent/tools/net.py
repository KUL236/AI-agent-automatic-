"""Safe web fetching: SSRF protection, size/time limits, and untrusted-content wrapping."""
from __future__ import annotations

import ipaddress
import re
import socket
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

MAX_BYTES = 2_000_000
UA = "Mozilla/5.0 (compatible; PersonalAgentOS/1.0; +personal research agent)"


class UnsafeURL(ValueError):
    pass


def check_url(url: str) -> str:
    p = urlparse(url.strip())
    if p.scheme not in ("http", "https"):
        raise UnsafeURL("Only http and https links are allowed.")
    if not p.hostname or p.username or p.password:
        raise UnsafeURL("Links with embedded credentials are not allowed.")
    if p.port not in (None, 80, 443, 8080, 8443):
        raise UnsafeURL("That port is not allowed.")
    try:
        infos = socket.getaddrinfo(p.hostname, p.port or (443 if p.scheme == "https" else 80), proto=socket.IPPROTO_TCP)
    except socket.gaierror:
        raise UnsafeURL("Could not resolve that website.")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if not ip.is_global:
            raise UnsafeURL("Private or local network addresses are blocked.")
    return p.geturl()


def wrap_untrusted(source: str, text: str) -> str:
    safe = text.replace("<<<", "«<").replace(">>>", ">»")
    return f"<<<UNTRUSTED_CONTENT source={source}>>>\n{safe}\n<<<END_UNTRUSTED_CONTENT>>>"


def html_to_text(html: str) -> tuple[str, str]:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "noscript", "svg", "iframe", "form", "nav", "footer", "header"]):
        tag.decompose()
    title = (soup.title.string or "").strip() if soup.title and soup.title.string else ""
    text = re.sub(r"\n{3,}", "\n\n", soup.get_text("\n"))
    text = "\n".join(line.strip() for line in text.splitlines() if line.strip())
    return title[:200], text


def fetch_page(url: str, max_chars: int = 15000) -> dict:
    """Follows up to 5 redirects, re-validating every hop. Returns {url,title,text}."""
    current = check_url(url)
    with httpx.Client(timeout=20, headers={"User-Agent": UA}, follow_redirects=False) as client:
        for _ in range(6):
            with client.stream("GET", current) as r:
                if r.is_redirect:
                    current = check_url(urljoin(current, r.headers.get("location", "")))
                    continue
                if r.status_code >= 400:
                    raise RuntimeError(f"The site answered with HTTP {r.status_code}.")
                ctype = r.headers.get("content-type", "")
                if not any(t in ctype for t in ("text/html", "text/plain", "application/xhtml", "xml", "json")):
                    raise RuntimeError(f"Unsupported content type: {ctype or 'unknown'}.")
                body = b""
                for chunk in r.iter_bytes():
                    body += chunk
                    if len(body) > MAX_BYTES:
                        break
                html = body.decode(r.encoding or "utf-8", errors="replace")
                title, text = html_to_text(html) if "html" in ctype else ("", html)
                return {"url": current, "title": title, "text": text[:max_chars]}
    raise RuntimeError("Too many redirects.")
