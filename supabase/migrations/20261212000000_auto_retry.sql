-- Automatic recovery of failed / interrupted tasks
alter table public.tasks add column if not exists auto_retries int not null default 0;
alter table public.tasks add column if not exists last_auto_retry_at timestamptz;
create index if not exists tasks_recovery_idx on public.tasks (status, updated_at);
