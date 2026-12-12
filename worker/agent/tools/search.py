"""Web search with pluggable backends: Tavily, Brave, or a DuckDuckGo HTML fallback."""
from __future__ import annotations

import os
from urllib.parse import parse_qs, unquote, urlparse

import httpx
from bs4 import BeautifulSoup

from .net import UA


def web_search(query: str, n: int = 6) -> list[dict]:
    query = query.strip()[:300]
    if not query:
        return []
    errors = []
    for fn in (_tavily, _brave, _ddg):
        try:
            res = fn(query, n)
            if res:
                return res[:n]
        except Exception as e:  # try the next backend
            errors.append(f"{fn.__name__}: {type(e).__name__}")
    raise RuntimeError("Web search failed (" + ", ".join(errors) + "). Set TAVILY_API_KEY or BRAVE_API_KEY for reliable search.")


def _tavily(q: str, n: int) -> list[dict]:
    key = os.environ.get("TAVILY_API_KEY")
    if not key:
        return []
    r = httpx.post("https://api.tavily.com/search", headers={"Authorization": f"Bearer {key}"},
                   json={"query": q, "max_results": n}, timeout=25)
    r.raise_for_status()
    return [{"title": x.get("title", ""), "url": x.get("url", ""), "snippet": (x.get("content") or "")[:300]}
            for x in r.json().get("results", [])]


def _brave(q: str, n: int) -> list[dict]:
    key = os.environ.get("BRAVE_API_KEY")
    if not key:
        return []
    r = httpx.get("https://api.search.brave.com/res/v1/web/search", params={"q": q, "count": n},
                  headers={"X-Subscription-Token": key, "Accept": "application/json"}, timeout=25)
    r.raise_for_status()
    return [{"title": x.get("title", ""), "url": x.get("url", ""), "snippet": (x.get("description") or "")[:300]}
            for x in r.json().get("web", {}).get("results", [])]


def _ddg(q: str, n: int) -> list[dict]:
    r = httpx.post("https://html.duckduckgo.com/html/", data={"q": q}, headers={"User-Agent": UA}, timeout=25)
    r.raise_for_status()
    soup = BeautifulSoup(r.text, "html.parser")
    out = []
    for a in soup.select("a.result__a"):
        href = a.get("href", "")
        if "uddg=" in href:
            href = unquote(parse_qs(urlparse(href).query).get("uddg", [""])[0])
        if href.startswith("http"):
            snip = a.find_parent(class_="result")
            snippet = snip.select_one(".result__snippet").get_text(" ", strip=True) if snip and snip.select_one(".result__snippet") else ""
            out.append({"title": a.get_text(" ", strip=True), "url": href, "snippet": snippet[:300]})
        if len(out) >= n:
            break
    return out
