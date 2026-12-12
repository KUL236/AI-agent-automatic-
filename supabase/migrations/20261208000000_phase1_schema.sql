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
