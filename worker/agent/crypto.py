import base64
import hashlib
import re

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

_B64_32 = re.compile(r"^[A-Za-z0-9+/]{43}=$")


def _key(secret: str) -> bytes:
    """Same rules as netlify/functions/_lib/crypto.ts: 32 bytes of base64 is used as-is,
    any other value (hex string, passphrase, service role key) is hashed."""
    if _B64_32.match(secret):
        return base64.b64decode(secret)
    return hashlib.sha256(f"agent-os-encryption:{secret}".encode("utf-8")).digest()


def _secrets(master) -> list[str]:
    items = [master] if isinstance(master, str) else list(master)
    items = [s for s in items if s]
    if not items:
        raise ValueError("No encryption key configured.")
    return items


def decrypt(payload_b64: str, master) -> str:
    """Layout (matches the Netlify function): base64(iv[12] || tag[16] || ciphertext).
    `master` is one secret or a list tried in order (ENCRYPTION_KEY, then the service role key)."""
    raw = base64.b64decode(payload_b64)
    iv, tag, data = raw[:12], raw[12:28], raw[28:]
    last: Exception | None = None
    for secret in _secrets(master):
        try:
            return AESGCM(_key(secret)).decrypt(iv, data + tag, None).decode("utf-8")
        except Exception as e:  # wrong key: try the next one
            last = e
    raise last  # type: ignore[misc]


def encrypt(plain: str, master) -> str:
    import os

    iv = os.urandom(12)
    sealed = AESGCM(_key(_secrets(master)[0])).encrypt(iv, plain.encode("utf-8"), None)
    data, tag = sealed[:-16], sealed[-16:]
    return base64.b64encode(iv + tag + data).decode()
