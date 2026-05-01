-- Run in Supabase SQL Editor (same project as fan_memory + fanvue_* RPCs).
-- Fixes: "function public.fanvue_backend_secret_matches(text) does not exist"
--
-- After this file:
--   1) Insert the SAME string as SUPABASE_BACKEND_RPC_SECRET in your backend .env:
--
--        insert into public.fanvue_backend_secret_singleton (id, secret_value)
--        values (1, 'your-backend-rpc-secret-here')
--        on conflict (id) do update set secret_value = excluded.secret_value;
--
--   2) Optional: prefer SUPABASE_SECRET_KEY (service role) in .env instead of
--      publishable + RPC — then the Node app never calls these RPCs.

create table if not exists public.fanvue_backend_secret_singleton (
  id int primary key default 1,
  constraint fanvue_backend_secret_singleton_one_row check (id = 1),
  secret_value text not null
);

revoke all on public.fanvue_backend_secret_singleton from public;
revoke all on public.fanvue_backend_secret_singleton from anon, authenticated;

create or replace function public.fanvue_backend_secret_matches(p_backend_secret text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.fanvue_backend_secret_singleton s
    where s.id = 1
      and nullif(trim(s.secret_value), '') is not null
      and p_backend_secret is not null
      and trim(p_backend_secret) = trim(s.secret_value)
  );
$$;

grant execute on function public.fanvue_backend_secret_matches(text) to anon, authenticated, service_role;
