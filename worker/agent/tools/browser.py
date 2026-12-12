"""Playwright browser automation with SSRF guard, CAPTCHA stop, and approval-gated form actions."""
from __future__ import annotations

import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlparse

from .net import UnsafeURL, check_url, html_to_text

SENSITIVE_ACTIONS = {"fill", "submit", "click"}  # click can submit; planner/executor force approval for forms
APPROVAL_ACTIONS = {"fill", "submit"}
CAPTCHA_MARKERS = ("captcha", "recaptcha", "hcaptcha", "cf-challenge", "turnstile")


class CaptchaDetected(RuntimeError):
    pass


def needs_approval(actions: list[dict]) -> bool:
    return any(str(a.get("type", "")).lower() in APPROVAL_ACTIONS for a in actions or [])


def _launch(p):
    try:
        return p.chromium.launch(headless=True)
    except Exception:
        subprocess.run([sys.executable, "-m", "playwright", "install", "chromium"], check=False, timeout=240)
        return p.chromium.launch(headless=True)


def browse(url: str, actions: list[dict] | None = None, screenshot: bool = True, log=print) -> dict:
    from playwright.sync_api import sync_playwright

    url = check_url(url)
    actions = (actions or [])[:15]
    shots: list[tuple[str, bytes]] = []
    downloads: list[tuple[str, bytes]] = []
    extracted: list[str] = []
    host_ok: dict[str, bool] = {}

    def guard(route):
        host = urlparse(route.request.url).hostname or ""
        if route.request.url.startswith(("data:", "blob:")):
            return route.continue_()
        if host not in host_ok:
            try:
                check_url(route.request.url)
                host_ok[host] = True
            except UnsafeURL:
                host_ok[host] = False
        return route.continue_() if host_ok[host] else route.abort()

    with sync_playwright() as p:
        browser = _launch(p)
        ctx = browser.new_context(accept_downloads=True, viewport={"width": 1280, "height": 800},
                                  user_agent="Mozilla/5.0 (compatible; PersonalAgentOS/1.0)")
        ctx.route("**/*", guard)
        page = ctx.new_page()
        page.set_default_timeout(15000)
        page.goto(url, wait_until="domcontentloaded")
        page.wait_for_timeout(800)

        def check_captcha():
            content = page.content().lower()
            if any(m in content for m in CAPTCHA_MARKERS):
                raise CaptchaDetected("A CAPTCHA or bot check appeared. The agent will not bypass it. Please complete this step yourself.")

        check_captcha()
        for i, a in enumerate(actions):
            t = str(a.get("type", "")).lower()
            sel = str(a.get("selector", ""))[:200]
            val = str(a.get("value", ""))[:500]
            log(f"browser action {i + 1}: {t} {sel}")
            if t == "click":
                page.click(sel)
            elif t == "fill":
                page.fill(sel, val)
            elif t == "press":
                page.press(sel or "body", val or "Enter")
            elif t == "wait":
                page.wait_for_timeout(min(int(val or 1000), 5000))
            elif t == "extract":
                el = page.query_selector(sel) if sel else None
                extracted.append((el.inner_text() if el else page.inner_text("body"))[:6000])
            elif t == "download":
                with page.expect_download(timeout=20000) as dl:
                    page.click(sel)
                d = dl.value
                path = Path(tempfile.mkdtemp()) / (d.suggested_filename or "download.bin")
                d.save_as(path)
                data = path.read_bytes()
                if len(data) <= 10 * 1024 * 1024:
                    downloads.append((d.suggested_filename or "download.bin", data))
            page.wait_for_timeout(500)
            check_captcha()
        if screenshot:
            shots.append(("screenshot.png", page.screenshot(full_page=False)))
        title, text = html_to_text(page.content())
        final_url = page.url
        browser.close()
    return {"url": final_url, "title": title, "text": text[:12000], "extracted": extracted,
            "screenshots": shots, "downloads": downloads}
