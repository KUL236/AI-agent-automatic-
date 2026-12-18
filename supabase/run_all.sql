-- ================================================================
-- AGENT OS: ALL DATABASE SETUP IN ONE FILE (run ONCE on a new project)
-- Supabase dashboard -> SQL Editor -> New query -> paste everything -> Run.
-- If some migrations were already run before, do NOT run this file again;
-- run verify.sql block 1 to see which ones are missing and run only those, in order.
-- (Already set up earlier? Then you only need the newest files:
--  20261213000000_harden_grants.sql, 20261214000000_custom_providers.sql and 20261215000000_media_chat_voice.sql.)
-- ================================================================


-- ################ 1/9: 20261208000000_phase1_schema.sql ################
-- ============================================================
-- Phase 1 schema: tables, indexes, triggers, RLS, storage
-- ============================================================
create extension if not exists pgcrypto;

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  theme text not null default 'dark' check (theme in ('dark','light')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)));
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create table public.model_providers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in
    ('gemini','groq','openrouter','cohere','cloudflare','mistral','huggingface','zai','sambanova')),
  enabled boolean not null default true,
  priority int not null default 100,
  key_hint text,
  status text not null default 'untested'
    check (status in ('untested','connected','failed','rate_limited')),
  last_tested_at timestamptz,
  last_error text,
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider)
);

create table public.provider_credentials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null,
  ciphertext text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider)
);

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'New conversation',
  provider text,
  model text,
  mode text not null default 'chat',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user','assistant','system')),
  content text not null,
  provider text,
  model text,
  tokens_in int,
  tokens_out int,
  created_at timestamptz not null default now()
);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  idempotency_key text not null,
  title text not null,
  instruction text not null,
  status text not null default 'queued' check (status in
    ('queued','planning','running','waiting_for_approval','completed','failed','cancelled')),
  progress int not null default 0 check (progress between 0 and 100),
  mode text not null default 'auto',
  provider text,
  model text,
  plan jsonb,
  checkpoint jsonb,
  result text,
  error text,
  github_run_id bigint,
  cancel_requested boolean not null default false,
  attempt int not null default 0,
  max_attempts int not null default 2,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, idempotency_key)
);

create table public.task_steps (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  position int not null,
  title text not null,
  description text,
  status text not null default 'pending'
    check (status in ('pending','running','completed','failed','skipped')),
  tool text,
  input jsonb,
  output jsonb,
  started_at timestamptz,
  finished_at timestamptz,
  unique (task_id, position)
);

create table public.task_logs (
  id bigint generated always as identity primary key,
  task_id uuid not null references public.tasks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  level text not null default 'info' check (level in ('debug','info','warn','error')),
  message text not null,
  created_at timestamptz not null default now()
);

create table public.memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category text not null check (category in
    ('preference','project','previous_task','decision','fact','workflow_preference')),
  content text not null,
  source text,
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  task_id uuid references public.tasks(id) on delete set null,
  name text not null,
  storage_path text not null,
  mime_type text,
  size_bytes bigint,
  kind text not null default 'upload' check (kind in ('upload','generated')),
  created_at timestamptz not null default now()
);

create table public.workflows (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  description text,
  definition jsonb not null default '{}'::jsonb,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.usage_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  task_id uuid references public.tasks(id) on delete set null,
  conversation_id uuid references public.conversations(id) on delete set null,
  provider text not null,
  model text,
  tokens_in int,
  tokens_out int,
  cost_usd numeric(12,6),
  latency_ms int,
  success boolean not null default true,
  created_at timestamptz not null default now()
);

create index on public.conversations (user_id, updated_at desc);
create index on public.messages (conversation_id, created_at);
create index on public.tasks (user_id, created_at desc);
create index on public.tasks (user_id, status);
create index on public.task_steps (task_id, position);
create index on public.task_logs (task_id, created_at);
create index on public.memories (user_id, category);
create index on public.files (user_id, created_at desc);
create index on public.files (task_id);
create index on public.workflows (user_id);
create index on public.usage_records (user_id, created_at desc);

do $$
declare t text;
begin
  foreach t in array array['profiles','model_providers','provider_credentials',
    'conversations','tasks','memories','workflows'] loop
    execute format(
      'create trigger set_updated_at before update on public.%I
       for each row execute function public.set_updated_at()', t);
  end loop;
end $$;

do $$
declare t text;
begin
  foreach t in array array['profiles','model_providers','provider_credentials',
    'conversations','messages','tasks','task_steps','task_logs',
    'memories','files','workflows','usage_records'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;

  foreach t in array array['conversations','messages','memories','files','workflows'] loop
    execute format(
      'create policy "owner full access" on public.%I for all to authenticated
       using ((select auth.uid()) = user_id)
       with check ((select auth.uid()) = user_id)', t);
  end loop;

  foreach t in array array['model_providers','tasks','task_steps','task_logs','usage_records'] loop
    execute format(
      'create policy "owner read" on public.%I for select to authenticated
       using ((select auth.uid()) = user_id)', t);
  end loop;
end $$;

create policy "own profile read" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);
create policy "own profile update" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

insert into storage.buckets (id, name, public, file_size_limit)
values ('user-files', 'user-files', false, 10485760)
on conflict (id) do nothing;

create policy "own files read" on storage.objects for select to authenticated
  using (bucket_id = 'user-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own files insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'user-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own files delete" on storage.objects for delete to authenticated
  using (bucket_id = 'user-files' and (storage.foldername(name))[1] = (select auth.uid())::text);


-- ################ 2/9: 20261208000100_phase2_extras.sql ################
-- ============================================================
-- Phase 2 extras: evaluations, settings, improvement proposals,
-- prompt versions (with rollback), keep-alive helper
-- ============================================================

alter table public.tasks add column if not exists evaluation jsonb;
alter table public.profiles add column if not exists settings jsonb not null default '{}'::jsonb;

-- Improvement proposals written by the agent. NEVER applied automatically.
create table public.proposals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  task_id uuid references public.tasks(id) on delete set null,
  kind text not null check (kind in ('prompt','workflow','tool','code')),
  title text not null,
  description text not null,
  suggested_text text,                 -- new prompt text / diff / instructions
  target text,                         -- e.g. 'planner' prompt name
  status text not null default 'pending'
    check (status in ('pending','approved','rejected','applied')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

-- Versioned prompts. Only the user can activate a version (rollback = activate older one).
create table public.prompt_versions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (name in ('planner','executor','evaluator')),
  version int not null,
  content text not null,
  active boolean not null default false,
  note text,
  created_at timestamptz not null default now(),
  unique (user_id, name, version)
);

create index on public.proposals (user_id, created_at desc);
create index on public.prompt_versions (user_id, name, version desc);

alter table public.proposals enable row level security;
alter table public.prompt_versions enable row level security;

-- Users may read proposals and decide on them (status only is changed in the UI).
create policy "owner read" on public.proposals for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "owner update" on public.proposals for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "owner delete" on public.proposals for delete to authenticated
  using ((select auth.uid()) = user_id);

create policy "owner full access" on public.prompt_versions for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Tighten messages: a message must belong to a conversation you own.
drop policy if exists "owner full access" on public.messages;
create policy "owner full access" on public.messages for all to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.conversations c
                where c.id = conversation_id and c.user_id = (select auth.uid()))
  );

-- Realtime is not required (the UI polls), nothing to enable here.


-- ################ 3/9: 20261209000000_api_grants.sql ################
-- Newer Supabase projects do not grant table privileges to the API roles automatically.
-- Without these grants every API call fails with "permission denied for table ..." (HTTP 403).
-- Row Level Security policies (from the earlier migrations) still decide which rows a user can see.

grant usage on schema public to anon, authenticated, service_role;

grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- provider_credentials holds encrypted API keys: only the server (service_role) may touch it.
revoke all on public.provider_credentials from anon, authenticated;

alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;


-- ################ 4/9: 20261210000000_connected_accounts.sql ################
-- ============================================================
-- Connected accounts (Gmail, YouTube, Instagram), audit log,
-- Anthropic provider, realtime publication
-- ============================================================

-- Non-secret description of each connection. The browser may READ it; changes go through server code.
create table public.connected_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  service text not null check (service in ('gmail','youtube','instagram')),
  account_label text,                       -- e.g. you@gmail.com, channel title, @handle
  external_id text,
  scopes text[] not null default '{}',
  allow_write boolean not null default false, -- must be switched on before the agent may send/publish/upload/reply
  status text not null default 'active' check (status in ('active','needs_reauth')),
  token_expires_at timestamptz,             -- Instagram long-lived token expiry (Google refresh tokens have none)
  last_error text,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, service)
);

-- Encrypted OAuth tokens. Server only: RLS on, no policies, no grants to browser roles.
create table public.account_credentials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  service text not null,
  ciphertext text not null,
  updated_at timestamptz not null default now(),
  unique (user_id, service)
);

-- One-time OAuth "state" values that protect the login flow against forgery. Server only.
create table public.oauth_states (
  state text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  service text not null,
  expires_at timestamptz not null default (now() + interval '10 minutes')
);

-- Audit trail of everything the agent did (or was refused) in your accounts. No tokens, no full bodies.
create table public.account_actions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  task_id uuid references public.tasks(id) on delete set null,
  service text not null,
  action text not null,
  is_write boolean not null default false,
  status text not null check (status in ('ok','error','rejected','blocked')),
  summary text,
  created_at timestamptz not null default now()
);

create index on public.account_actions (user_id, created_at desc);
create index on public.account_actions (task_id, created_at);
create index on public.oauth_states (expires_at);

create trigger set_updated_at before update on public.connected_accounts
  for each row execute function public.set_updated_at();

alter table public.connected_accounts enable row level security;
alter table public.account_credentials enable row level security;
alter table public.oauth_states enable row level security;
alter table public.account_actions enable row level security;

create policy "owner read" on public.connected_accounts for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "owner read" on public.account_actions for select to authenticated
  using ((select auth.uid()) = user_id);
-- account_credentials and oauth_states: intentionally no policies.

-- Browser roles never touch the secret tables or write to the others.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on public.account_credentials, public.oauth_states from anon';
    execute 'revoke all on public.connected_accounts, public.account_actions from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on public.account_credentials, public.oauth_states from authenticated';
    execute 'revoke insert, update, delete on public.connected_accounts, public.account_actions from authenticated';
  end if;
end $$;

-- Anthropic (Claude API) joins the provider list.
alter table public.model_providers drop constraint if exists model_providers_provider_check;
alter table public.model_providers add constraint model_providers_provider_check check (provider in
  ('gemini','groq','openrouter','cohere','cloudflare','mistral','huggingface','zai','sambanova','anthropic'));

-- Realtime: lets the website receive live updates (it still falls back to polling).
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['tasks','task_steps','task_logs','account_actions','files'] loop
      begin
        execute format('alter publication supabase_realtime add table public.%I', t);
      exception when duplicate_object then null;
      end;
    end loop;
  end if;
end $$;


-- ################ 5/9: 20261211000000_schedules.sql ################
-- ============================================================
-- Autopilot schedules: daily video creation (and optional upload) at a time you choose
-- ============================================================
create table public.schedules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  kind text not null default 'video' check (kind in ('video')),
  enabled boolean not null default true,
  config jsonb not null default '{}'::jsonb,        -- prompt, language, seconds, provider, model, keep_videos, disclose_ai
  time_of_day text not null check (time_of_day ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  timezone text not null default 'UTC',
  days int[] not null default '{0,1,2,3,4,5,6}',   -- 0 = Sunday
  outputs jsonb not null default '{}'::jsonb,       -- {"youtube":{"enabled":true,"privacy":"private"},"instagram":{"enabled":false}}
  publish_permission jsonb,                         -- your recorded standing permission to publish, with the time you gave it
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_task_id uuid references public.tasks(id) on delete set null,
  last_status text,
  consecutive_failures int not null default 0,
  paused_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.schedule_runs (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid not null references public.schedules(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  task_id uuid references public.tasks(id) on delete set null,
  title text,
  status text not null default 'queued',
  error text,
  trigger text not null default 'schedule' check (trigger in ('schedule','manual')),
  created_at timestamptz not null default now()
);

create index on public.schedules (enabled, next_run_at);
create index on public.schedules (user_id);
create index on public.schedule_runs (schedule_id, created_at desc);
create index on public.schedule_runs (task_id);

create trigger set_updated_at before update on public.schedules
  for each row execute function public.set_updated_at();

alter table public.schedules enable row level security;
alter table public.schedule_runs enable row level security;
create policy "owner read" on public.schedules for select to authenticated using ((select auth.uid()) = user_id);
create policy "owner read" on public.schedule_runs for select to authenticated using ((select auth.uid()) = user_id);

-- The browser can only read. Changes (including the publishing permission) go through server code.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on public.schedules, public.schedule_runs from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke insert, update, delete on public.schedules, public.schedule_runs from authenticated';
  end if;
end $$;

do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['schedules','schedule_runs'] loop
      begin
        execute format('alter publication supabase_realtime add table public.%I', t);
      exception when duplicate_object then null;
      end;
    end loop;
  end if;
end $$;


-- ################ 6/9: 20261212000000_auto_retry.sql ################
-- Automatic recovery of failed / interrupted tasks
alter table public.tasks add column if not exists auto_retries int not null default 0;
alter table public.tasks add column if not exists last_auto_retry_at timestamptz;
create index if not exists tasks_recovery_idx on public.tasks (status, updated_at);


-- ################ 7/9: 20261213000000_harden_grants.sql ################
-- Defence in depth: the website only READS these tables (the server changes them).
-- Row Level Security already blocks browser writes; this removes the write rights as well.
revoke insert, update, delete on public.tasks, public.task_steps, public.task_logs, public.usage_records, public.model_providers from authenticated;
revoke all on public.tasks, public.task_steps, public.task_logs, public.usage_records, public.model_providers from anon;


-- ################ 8/9: 20261214000000_custom_providers.sql ################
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


-- ################ 9/9: 20261215000000_media_chat_voice.sql ################
-- ============================================================
-- 1) Chat about a finished task: a conversation can belong to a task.
-- 2) Bigger uploads: photos, mp4 videos and mp3 audio (up to 50 MB) in the private file bucket.
--    (The Supabase free plan allows at most 50 MB per file. Documents stay limited to 10 MB inside the app.)
-- Run once; safe to run again.
-- ============================================================
alter table public.conversations add column if not exists task_id uuid references public.tasks(id) on delete set null;
create index if not exists conversations_task_idx on public.conversations (task_id) where task_id is not null;

update storage.buckets set file_size_limit = 52428800 where id = 'user-files';


