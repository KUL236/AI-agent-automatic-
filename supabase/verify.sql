-- ================================================================
-- VERIFY YOUR DATABASE. Supabase shows only the LAST result of a script,
-- so run each numbered block on its own (select the block, press Run).
-- ================================================================

-- ---------- BLOCK 1: which migrations are applied? (all should be true) ----------
select m.migration, m.applied from (values
  ('1  20261208000000_phase1_schema',      to_regclass('public.tasks') is not null and to_regclass('public.provider_credentials') is not null),
  ('2  20261208000100_phase2_extras',      to_regclass('public.proposals') is not null and to_regclass('public.prompt_versions') is not null),
  ('3  20261209000000_api_grants',         has_table_privilege('service_role', 'public.tasks', 'select') and has_schema_privilege('authenticated', 'public', 'usage')),
  ('4  20261210000000_connected_accounts', to_regclass('public.connected_accounts') is not null and to_regclass('public.account_actions') is not null),
  ('5  20261211000000_schedules',          to_regclass('public.schedules') is not null and to_regclass('public.schedule_runs') is not null),
  ('6  20261212000000_auto_retry',         exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'tasks' and column_name = 'auto_retries')),
  ('7  20261213000000_harden_grants',      not has_table_privilege('authenticated', 'public.tasks', 'update')),
  ('8  20261214000000_custom_providers',   exists (select 1 from pg_constraint where conname = 'model_providers_provider_check' and pg_get_constraintdef(oid) like '%custom_%')),
  ('9  20261215000000_media_chat_voice',   exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'conversations' and column_name = 'task_id'))
) as m(migration, applied)
order by 1;

-- ---------- BLOCK 2: security and setup checks (every row must say PASS) ----------
with secret(t) as (values ('provider_credentials'), ('account_credentials'), ('oauth_states')),
     readonly(t) as (values ('tasks'), ('task_steps'), ('task_logs'), ('usage_records'), ('model_providers'), ('connected_accounts'), ('account_actions'), ('schedules'), ('schedule_runs')),
     realtime(t) as (values ('tasks'), ('task_steps'), ('task_logs'), ('account_actions'), ('files'), ('schedules'), ('schedule_runs'))
select 'Row Level Security is ON for every table' as "check",
       case when count(*) = 0 then 'PASS' else 'FAIL: ' || string_agg(tablename, ', ') end as result
  from pg_tables where schemaname = 'public' and not rowsecurity
union all
select 'Secret table hidden from the browser: ' || t,
       case when to_regclass('public.' || t) is null then 'SKIP (migration not run)'
            when has_table_privilege('authenticated', 'public.' || t, 'select') or has_table_privilege('anon', 'public.' || t, 'select') then 'FAIL: run its REVOKE again'
            else 'PASS' end
  from secret
union all
select 'Server-managed table not writable by the browser: ' || t,
       case when to_regclass('public.' || t) is null then 'SKIP (migration not run)'
            when has_table_privilege('authenticated', 'public.' || t, 'insert') or has_table_privilege('authenticated', 'public.' || t, 'update')
                 or has_table_privilege('authenticated', 'public.' || t, 'delete') then 'WARN: writable by grant; blocked only by Row Level Security'
            else 'PASS' end
  from readonly
union all
select 'Private storage bucket "user-files"',
       case when exists (select 1 from storage.buckets where id = 'user-files' and public = false) then 'PASS' else 'FAIL' end
union all
select 'Realtime enabled for ' || t,
       case when exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = r.t) then 'PASS'
            when to_regclass('public.' || t) is null then 'SKIP (migration not run)' else 'FAIL' end
  from realtime r
union all
select 'Anthropic accepted as a provider',
       case when exists (select 1 from pg_constraint where conname = 'model_providers_provider_check' and pg_get_constraintdef(oid) like '%anthropic%') then 'PASS' else 'FAIL (run migration 4)' end
union all
select 'Custom providers (any AI model) accepted',
       case when exists (select 1 from pg_constraint where conname = 'model_providers_provider_check' and pg_get_constraintdef(oid) like '%custom_%') then 'PASS' else 'FAIL (run migration 8: 20261214000000_custom_providers.sql)' end
union all
select 'Chat about a task (conversations.task_id) ready',
       case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'conversations' and column_name = 'task_id') then 'PASS' else 'FAIL (run migration 9: 20261215000000_media_chat_voice.sql)' end
union all
select 'Every RLS table has a policy (except the 3 secret tables)',
       case when count(*) = 0 then 'PASS' else 'FAIL: ' || string_agg(c.relname, ', ') end
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
   and c.relname not in ('provider_credentials', 'account_credentials', 'oauth_states')
   and not exists (select 1 from pg_policy p where p.polrelid = c.oid)
order by 1;

-- ---------- BLOCK 3 (optional): behaviour self-test. It creates two temporary users and ALWAYS rolls back. ----------
-- It ends with an intentional "error" whose text is the result. Look for "SELF-TEST" in the message.
do $$
declare a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); n bigint; r text := '';
begin
  insert into auth.users (id, email) values (a, 'selftest-a@example.invalid'), (b, 'selftest-b@example.invalid');
  insert into public.tasks (user_id, idempotency_key, title, instruction) values (a, 'k', 'A task', 'x'), (b, 'k', 'B task', 'y');
  insert into public.provider_credentials (user_id, provider, ciphertext) values (a, 'groq', 'secret');
  perform set_config('request.jwt.claim.sub', a::text, true);
  set local role authenticated;

  select count(*) into n from public.tasks;
  r := r || case when n = 1 then 'sees only own tasks: PASS; ' else format('sees %s tasks: FAIL; ', n) end;

  begin
    update public.tasks set status = 'completed';
    get diagnostics n = row_count;
    r := r || case when n = 0 then 'cannot mark a task completed: PASS; ' else 'can edit task status: FAIL; ' end;
  exception when insufficient_privilege then r := r || 'cannot mark a task completed: PASS; ';
  end;

  begin
    perform 1 from public.provider_credentials limit 1;
    r := r || 'can read API-key table: FAIL; ';
  exception when insufficient_privilege then r := r || 'API-key table blocked: PASS; ';
  end;

  if to_regclass('public.account_credentials') is not null then
    begin
      perform 1 from public.account_credentials limit 1;
      r := r || 'can read login-token table: FAIL; ';
    exception when insufficient_privilege then r := r || 'login-token table blocked: PASS; ';
    end;
  end if;

  if to_regclass('public.connected_accounts') is not null then
    begin
      update public.connected_accounts set allow_write = true;
      r := r || 'could change write permission: FAIL; ';
    exception when insufficient_privilege then r := r || 'write permission protected: PASS; ';
    end;
  end if;

  if to_regclass('public.schedules') is not null then
    begin
      insert into public.schedules (user_id, name, time_of_day) values (a, 'forged', '10:00');
      r := r || 'could create a schedule: FAIL; ';
    exception when insufficient_privilege then r := r || 'schedules protected: PASS; ';
    end;
  end if;

  reset role;
  raise exception 'SELF-TEST (rolled back, nothing was saved): %', r;
end $$;
