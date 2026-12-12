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
