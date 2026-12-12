"""Weekly job: renew Instagram tokens that expire soon (they last 60 days). Run by .github/workflows/token-refresh.yml."""
from __future__ import annotations

import os
import sys
from datetime import datetime, timedelta, timezone

from .accounts.manager import AccountManager
from .db import Supabase
from .util import register_secret


def main() -> int:
    db = Supabase()
    register_secret(db.key)
    master = [k for k in (os.environ.get("ENCRYPTION_KEY", "").strip(), db.key) if k]
    soon = (datetime.now(timezone.utc) + timedelta(days=21)).isoformat()
    rows = [r for r in db.select("connected_accounts", service="eq.instagram", status="eq.active") if r.get("token_expires_at") and r["token_expires_at"] < soon]
    done = failed = 0
    for r in rows:
        mgr = AccountManager(db, r["user_id"], master)
        try:
            token = mgr._secret("instagram")["access_token"]
            register_secret(token)
            if mgr.refresh_instagram(token):
                done += 1
            else:
                failed += 1
        except Exception as e:
            failed += 1
            print(f"refresh failed: {type(e).__name__}")
    print(f"Instagram tokens refreshed: {done}, not refreshed: {failed}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
