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
