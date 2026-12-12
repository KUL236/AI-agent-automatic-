export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

export async function readJson<T = Record<string, unknown>>(req: Request, maxBytes = 400_000): Promise<T> {
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, "Request is too large.");
  try {
    return JSON.parse(text || "{}") as T;
  } catch {
    throw new HttpError(400, "Request body is not valid JSON.");
  }
}

export function handle(fn: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    try {
      if (req.method === "OPTIONS") return new Response(null, { status: 204 });
      if (req.method !== "POST") throw new HttpError(405, "Use POST.");
      return await fn(req);
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: e.message });
      console.error("Unhandled function error:", e instanceof Error ? e.message : "unknown");
      return json(500, { error: "Something went wrong on the server. Please try again." });
    }
  };
}

/** Best-effort per-instance rate limiter (serverless instances do not share memory). */
const hits = new Map<string, number[]>();
export function rateLimit(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const arr = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= max) throw new HttpError(429, "Too many requests. Please wait a moment and try again.");
  arr.push(now);
  hits.set(key, arr);
}

export function redact(text: string, secrets: string[] = []): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 6) out = out.split(s).join("[hidden]");
  out = out.replace(/Bearer\s+[A-Za-z0-9._\-]{8,}/g, "Bearer [hidden]");
  out = out.replace(/(sk|gsk|hf|sn|csk|AIza)[-_A-Za-z0-9]{12,}/g, "[hidden]");
  return out.slice(0, 500);
}
