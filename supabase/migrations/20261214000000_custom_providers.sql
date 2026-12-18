-- ============================================================
-- Custom providers: the user can add ANY OpenAI-compatible AI service (and any model name).
-- The definition (name, https address, model names) lives in model_providers.settings -> 'custom'.
-- The API key stays in provider_credentials, encrypted, exactly like the built-in providers.
-- Run once; safe to run again.
-- ============================================================
alter table public.model_providers drop constraint if exists model_providers_provider_check;
alter table public.model_providers add constraint model_providers_provider_check check (
  provider in ('gemini','groq','openrouter','cohere','cloudflare','mistral','huggingface','zai','sambanova','anthropic')
  or provider ~ '^custom_[a-z0-9]{3,24}$'
);
