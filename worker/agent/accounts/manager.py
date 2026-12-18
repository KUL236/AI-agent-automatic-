"""Loads connections, decrypts tokens, refreshes access tokens, enforces permissions, writes the audit log."""
from __future__ import annotations

import json
import os
import time
from datetime import datetime, timedelta, timezone

from ..crypto import decrypt, encrypt
from ..util import now_iso, redact, register_secret
from . import base

DAILY_WRITE_CAP = 25
TASK_WRITE_CAP = 5


class AccountManager:
    def __init__(self, db, user_id: str, master, task_id: str | None = None):
        self.db, self.user_id, self.master, self.task_id = db, user_id, master, task_id
        self._tokens: dict[str, str] = {}

    # ---- connections
    def connection(self, service: str) -> dict | None:
        return self.db.one("connected_accounts", user_id=f"eq.{self.user_id}", service=f"eq.{service}")

    def require(self, service: str) -> dict:
        conn = self.connection(service)
        names = {"gmail": "Gmail", "youtube": "YouTube", "instagram": "Instagram"}
        if not conn:
            raise base.AccountError(f"{names[service]} is not connected. Open Connected Accounts and connect it first.")
        if conn.get("status") != "active":
            raise base.AccountError(f"{names[service]} needs to be reconnected (Connected Accounts). {conn.get('last_error') or ''}".strip())
        return conn

    def require_write(self, service: str) -> dict:
        conn = self.require(service)
        scopes = [str(x) for x in (conn.get("scopes") or [])]
        if service == "youtube" and scopes and not any(x.endswith("youtube.upload") for x in scopes):
            raise base.AccountError("The saved YouTube login has no upload permission (it was connected without that box). "
                                    "Open Connected Accounts, press Reconnect for YouTube and tick ALL the boxes on the Google screen.")
        if not conn.get("allow_write"):
            raise base.AccountError(f"Write actions are switched off for {service}. Turn them on in Connected Accounts if you want the agent to propose sends, posts or replies.")
        return conn

    def _secret(self, service: str) -> dict:
        row = self.db.one("account_credentials", user_id=f"eq.{self.user_id}", service=f"eq.{service}")
        if not row:
            raise base.AccountError("No saved login for this account. Reconnect it in Connected Accounts.")
        try:
            return json.loads(decrypt(row["ciphertext"], self.master))
        except Exception:
            raise base.AccountError("Saved login could not be decrypted (is ENCRYPTION_KEY the same everywhere?). Reconnect the account.")

    def _needs_reauth(self, service: str, why: str) -> None:
        self.db.update("connected_accounts", {"user_id": self.user_id, "service": service}, {"status": "needs_reauth", "last_error": why[:200]})

    # ---- tokens
    def google_token(self, service: str) -> str:
        if service in self._tokens:
            return self._tokens[service]
        self.require(service)
        stored = self._secret(service)
        refresh = stored.get("refresh_token")
        # The website saves the Google client id/secret (encrypted) together with the login when you connect, so the
        # GitHub secrets are optional. They are still used when the stored copy is missing (accounts connected earlier).
        cid = (stored.get("client_id") or os.environ.get("GOOGLE_CLIENT_ID", "")).strip()
        secret = (stored.get("client_secret") or os.environ.get("GOOGLE_CLIENT_SECRET", "")).strip()
        if not refresh:
            raise base.AccountError("The saved Google login is incomplete. Reconnect the account in Connected Accounts.")
        if not cid or not secret:
            raise base.AccountError("This Google login was saved without its client key. Open Connected Accounts and press Reconnect "
                                    "(or add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET as GitHub repository secrets).")
        register_secret(refresh)
        register_secret(secret)
        r = base.request("POST", "https://oauth2.googleapis.com/token", data={
            "client_id": cid, "client_secret": secret, "refresh_token": refresh, "grant_type": "refresh_token"})
        if r.status_code != 200:
            body = {}
            try:
                body = r.json()
            except Exception:
                pass
            if body.get("error") == "invalid_grant":
                self._needs_reauth(service, "Google access expired or was revoked.")
                raise base.AccountError("Google access expired or was revoked (for apps in Testing mode this happens every 7 days). Reconnect in Connected Accounts.")
            raise base.AccountError(f"Could not refresh Google access ({r.status_code}).")
        token = r.json()["access_token"]
        register_secret(token)
        self._tokens[service] = token
        return token

    def instagram_token(self) -> tuple[str, str]:
        conn = self.require("instagram")
        secret = self._secret("instagram")
        token = secret["access_token"]
        register_secret(token)
        exp = conn.get("token_expires_at")
        if exp:
            left = datetime.fromisoformat(exp.replace("Z", "+00:00")) - datetime.now(timezone.utc)
            if left.total_seconds() <= 0:
                self._needs_reauth("instagram", "Instagram login expired.")
                raise base.AccountError("The Instagram login expired. Reconnect it in Connected Accounts.")
            if left < timedelta(days=7):
                token = self.refresh_instagram(token) or token
        return token, conn.get("external_id") or "me"

    def refresh_instagram(self, token: str) -> str | None:
        r = base.request("GET", "https://graph.instagram.com/refresh_access_token", params={"grant_type": "ig_refresh_token", "access_token": token})
        if r.status_code != 200:
            return None  # must be older than 24h and not expired; try again next time
        j = r.json()
        new = j["access_token"]
        register_secret(new)
        expires = (datetime.now(timezone.utc) + timedelta(seconds=int(j.get("expires_in", 5184000)))).isoformat()
        self.db.update("account_credentials", {"user_id": self.user_id, "service": "instagram"}, {"ciphertext": encrypt(json.dumps({"access_token": new}), self.master), "updated_at": now_iso()})
        self.db.update("connected_accounts", {"user_id": self.user_id, "service": "instagram"}, {"token_expires_at": expires, "last_error": None})
        return new

    # ---- audit + caps
    def audit(self, service: str, action: str, write: bool, status: str, summary: str) -> None:
        try:
            self.db.insert("account_actions", {"user_id": self.user_id, "task_id": self.task_id, "service": service, "action": action,
                                               "is_write": write, "status": status, "summary": redact(summary, 300)})
        except Exception:
            pass

    def writes_today(self) -> int:
        since = (datetime.now(timezone.utc) - timedelta(hours=24)).isoformat()
        rows = self.db.select("account_actions", user_id=f"eq.{self.user_id}", is_write="eq.true", status="eq.ok", select="created_at")
        return sum(1 for r in rows if str(r.get("created_at", since)) >= since)
