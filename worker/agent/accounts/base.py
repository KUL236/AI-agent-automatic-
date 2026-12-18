"""Shared HTTP helper and error type for the account integrations."""
from __future__ import annotations

import httpx

from ..util import redact


class AccountError(Exception):
    """A problem that is safe to show to the user as-is."""


def _factory() -> httpx.Client:  # tests replace this with a MockTransport client
    return httpx.Client(timeout=30)


def request(method: str, url: str, **kw) -> httpx.Response:
    try:
        with _factory() as c:
            return c.request(method, url, **kw)
    except httpx.TimeoutException:
        raise AccountError("The service took too long to answer.")
    except httpx.HTTPError:
        raise AccountError("Could not reach the service.")


def call(method: str, url: str, what: str, ok=(200, 201, 204), **kw) -> dict:
    r = request(method, url, **kw)
    if r.status_code not in ok:
        detail = ""
        try:
            j = r.json()
            e = j.get("error", j)
            detail = e.get("message") if isinstance(e, dict) else str(e)
            detail = detail or j.get("error_description", "")
        except Exception:
            detail = r.text[:120]
        if r.status_code in (401, 403):
            raise AccountError(f"{what}: access was refused ({r.status_code}). {redact(str(detail), 160)} Reconnect the account or check its permissions.")
        if r.status_code == 429:
            raise AccountError(f"{what}: rate limit or quota reached. Try again later.")
        raise AccountError(f"{what} failed ({r.status_code}): {redact(str(detail), 200)}")
    if not r.content:
        return {}
    try:
        return r.json()
    except ValueError:
        return {}
