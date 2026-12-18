-- Defence in depth: the website only READS these tables (the server changes them).
-- Row Level Security already blocks browser writes; this removes the write rights as well.
revoke insert, update, delete on public.tasks, public.task_steps, public.task_logs, public.usage_records, public.model_providers from authenticated;
revoke all on public.tasks, public.task_steps, public.task_logs, public.usage_records, public.model_providers from anon;
