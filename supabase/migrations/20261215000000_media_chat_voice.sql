-- ============================================================
-- 1) Chat about a finished task: a conversation can belong to a task.
-- 2) Bigger uploads: photos, mp4 videos and mp3 audio (up to 50 MB) in the private file bucket.
--    (The Supabase free plan allows at most 50 MB per file. Documents stay limited to 10 MB inside the app.)
-- Run once; safe to run again.
-- ============================================================
alter table public.conversations add column if not exists task_id uuid references public.tasks(id) on delete set null;
create index if not exists conversations_task_idx on public.conversations (task_id) where task_id is not null;

update storage.buckets set file_size_limit = 52428800 where id = 'user-files';
