-- Run in Supabase SQL Editor (same project as fan_memory / RPC secret).
-- Safe to re-run: uses IF NOT EXISTS / OR REPLACE.
--
-- Prerequisite: if RPCs error with "fanvue_backend_secret_matches does not exist",
-- run `supabase_fanvue_backend_secret_matches.sql` first and insert your RPC secret row.
-- Or set SUPABASE_SECRET_KEY (service role) in .env so the app skips RPCs entirely.
--
-- If you see "cannot change return type of existing function", run this block first:
--   drop function if exists public.fanvue_upsert_memory(text, jsonb);
--   drop function if exists public.fanvue_get_memory(text, text);
--   drop function if exists public.fanvue_delete_memory(text, text);

-- ---------------------------------------------------------------------------
-- 1) Columns: channel + lightweight engagement counter
-- ---------------------------------------------------------------------------
alter table public.fan_memory
  add column if not exists last_channel text,
  add column if not exists message_count bigint not null default 0;

comment on column public.fan_memory.last_channel is 'Last chat surface, e.g. fanvue, telegram, telegram-user, whatsapp, regression';
comment on column public.fan_memory.message_count is 'Number of completed exchanges (increments in app after each reply)';

-- ---------------------------------------------------------------------------
-- 2) Trigger helper: fixed search_path (security advisor friendly)
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3) RPC: delete fan row when using publishable key + backend RPC secret
-- ---------------------------------------------------------------------------
create or replace function public.fanvue_delete_memory(p_backend_secret text, p_fanvue_user_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.fanvue_backend_secret_matches(p_backend_secret) then
    raise exception 'unauthorized';
  end if;

  delete from public.fan_memory where fanvue_user_id = p_fanvue_user_id;
end;
$$;

grant execute on function public.fanvue_delete_memory(text, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4) RPC: upsert (replaces prior version — includes last_channel + message_count)
-- Requires public.fanvue_backend_secret_matches(text) from your existing setup.
-- ---------------------------------------------------------------------------
create or replace function public.fanvue_upsert_memory(p_backend_secret text, p_memory jsonb)
returns setof public.fan_memory
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.fanvue_backend_secret_matches(p_backend_secret) then
    raise exception 'unauthorized';
  end if;

  return query
  insert into public.fan_memory (
    fanvue_user_id,
    display_name,
    last_messages,
    known_preferences,
    tone_preference,
    spend_level,
    last_interaction_at,
    notes,
    created_at,
    updated_at,
    last_channel,
    message_count
  )
  values (
    p_memory->>'fanvue_user_id',
    nullif(p_memory->>'display_name', ''),
    coalesce(p_memory->>'last_messages', ''),
    coalesce(p_memory->>'known_preferences', ''),
    coalesce(nullif(p_memory->>'tone_preference', ''), 'casual'),
    coalesce(nullif(p_memory->>'spend_level', ''), 'unknown'),
    nullif(p_memory->>'last_interaction_at', '')::timestamptz,
    coalesce(p_memory->>'notes', ''),
    coalesce(nullif(p_memory->>'created_at', '')::timestamptz, now()),
    now(),
    nullif(p_memory->>'last_channel', ''),
    coalesce(nullif(p_memory->>'message_count', '')::bigint, 0)
  )
  on conflict (fanvue_user_id) do update set
    display_name = excluded.display_name,
    last_messages = excluded.last_messages,
    known_preferences = excluded.known_preferences,
    tone_preference = excluded.tone_preference,
    spend_level = excluded.spend_level,
    last_interaction_at = excluded.last_interaction_at,
    notes = excluded.notes,
    updated_at = excluded.updated_at,
    last_channel = excluded.last_channel,
    message_count = excluded.message_count
  returning *;
end;
$$;

grant execute on function public.fanvue_upsert_memory(text, jsonb) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5) RPC: get memory (scoped read)
-- ---------------------------------------------------------------------------
create or replace function public.fanvue_get_memory(p_backend_secret text, p_fanvue_user_id text)
returns setof public.fan_memory
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.fanvue_backend_secret_matches(p_backend_secret) then
    raise exception 'unauthorized';
  end if;

  return query
  select *
  from public.fan_memory
  where fanvue_user_id = p_fanvue_user_id;
end;
$$;

grant execute on function public.fanvue_get_memory(text, text) to anon, authenticated, service_role;
