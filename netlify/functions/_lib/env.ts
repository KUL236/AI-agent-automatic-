import { HttpError } from "./http.js";

export function env(name: string, required = true): string {
  const v = (process.env[name] ?? "").trim();
  if (!v && required) {
    console.error(`Missing environment variable: ${name}`);
    throw new HttpError(500, `Server is not configured (${name} is missing). See the README setup guide.`);
  }
  return v;
}

/** First non-empty variable from a list of accepted names. */
export function envAny(names: string[], required = true): string {
  for (const n of names) {
    const v = env(n, false);
    if (v) return v;
  }
  if (required) {
    console.error(`Missing environment variable: ${names.join(" or ")}`);
    throw new HttpError(500, `Server is not configured (${names[0]} is missing). See the README setup guide.`);
  }
  return "";
}

/** Supabase URL with accidental spaces / trailing slash removed. */
export function supabaseUrl(): string {
  return env("SUPABASE_URL").replace(/\s+/g, "").replace(/\/+$/, "");
}

/** Optional server-side fallback API keys per provider, read from Netlify environment variables. */
const PROVIDER_ENV: Record<string, string[]> = {
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  groq: ["GROQ_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  cohere: ["COHERE_API_KEY"],
  cloudflare: ["CLOUDFLARE_API_KEY", "CLOUDFLARE_API_TOKEN"],
  mistral: ["MISTRAL_API_KEY"],
  huggingface: ["HUGGINGFACE_API_KEY", "HF_TOKEN"],
  zai: ["ZAI_API_KEY"],
  sambanova: ["SAMBANOVA_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
};

export function providerEnvKey(provider: string): string {
  return envAny(PROVIDER_ENV[provider] ?? [], false);
}
