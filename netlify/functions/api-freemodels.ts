import type { Config } from "@netlify/functions";
import { handle, json, rateLimit, HttpError } from "./_lib/http.js";
import { requireUser } from "./_lib/supabase.js";
import { loadFreeModels } from "./_lib/freemodels.js";

export default handle(async (req) => {
  rateLimit(req.headers.get("x-nf-client-connection-ip") ?? "anon", 30, 60_000);
  await requireUser(req);
  try {
    return json(200, await loadFreeModels());
  } catch (e) {
    console.error("free models failed:", e instanceof Error ? e.message : e);
    throw new HttpError(502, "Could not load the free-models list from GitHub right now. Try again in a minute.");
  }
});

export const config: Config = { path: "/api/freemodels" };
