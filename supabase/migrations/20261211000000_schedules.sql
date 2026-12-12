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
