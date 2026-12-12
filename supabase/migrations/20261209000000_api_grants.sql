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
