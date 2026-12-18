import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { env } from "./env.js";
import { HttpError } from "./http.js";

/**
 * Turns a secret into a 32-byte AES key. A value that is exactly 32 bytes of base64 (the recommended
 * format, see .env.example) is used as-is; any other value (e.g. a hex string or passphrase) is hashed.
 * The Python worker (worker/agent/crypto.py) uses the same rules.
 */
function keyFrom(secret: string): Buffer {
  if (/^[A-Za-z0-9+/]{43}=$/.test(secret)) return Buffer.from(secret, "base64");
  return createHash("sha256").update(`agent-os-encryption:${secret}`).digest();
}

/**
 * Keys to try, newest first: ENCRYPTION_KEY, then the key derived from SUPABASE_SERVICE_ROLE_KEY
 * (used when ENCRYPTION_KEY was not set yet), so keys saved before ENCRYPTION_KEY existed still decrypt.
 */
function masterKeys(): Buffer[] {
  const secrets = [env("ENCRYPTION_KEY", false), env("SUPABASE_SERVICE_ROLE_KEY", false)].filter(Boolean);
  if (!secrets.length) throw new HttpError(500, "Set ENCRYPTION_KEY (or SUPABASE_SERVICE_ROLE_KEY) to store API keys.");
  return secrets.map(keyFrom);
}

/** Output: base64( iv[12] || authTag[16] || ciphertext ). Python worker reads the same layout. */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKeys()[0], iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

export function decrypt(payload: string): string {
  const raw = Buffer.from(payload, "base64");
  let lastError: unknown;
  for (const key of masterKeys()) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}
