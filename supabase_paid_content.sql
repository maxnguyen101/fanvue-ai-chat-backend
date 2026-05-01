create table if not exists public.fanvue_content_items (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text not null default '',
  teaser_text text not null,
  media_uuids text[] not null,
  price_cents integer not null check (price_cents >= 300),
  tags text[] not null default '{}',
  status text not null default 'active' check (status in ('active', 'paused')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.fanvue_sales_events (
  id uuid primary key default gen_random_uuid(),
  fanvue_user_id text not null,
  chat_id text,
  content_item_id uuid references public.fanvue_content_items(id) on delete set null,
  fanvue_message_uuid text,
  offer_text text,
  price_cents integer,
  status text not null check (status in ('soft_offer', 'paid_offer', 'purchased', 'tipped')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.fanvue_content_items enable row level security;
alter table public.fanvue_sales_events enable row level security;

drop trigger if exists set_fanvue_content_items_updated_at on public.fanvue_content_items;

create trigger set_fanvue_content_items_updated_at
before update on public.fanvue_content_items
for each row
execute function public.set_updated_at();

create index if not exists fanvue_content_items_status_idx
  on public.fanvue_content_items(status);

create index if not exists fanvue_sales_events_fan_status_created_idx
  on public.fanvue_sales_events(fanvue_user_id, status, created_at desc);

create policy "service role manages Fanvue content items"
on public.fanvue_content_items
for all
to service_role
using (true)
with check (true);

create policy "service role manages Fanvue sales events"
on public.fanvue_sales_events
for all
to service_role
using (true)
with check (true);

create or replace function public.fanvue_list_active_content(p_backend_secret text)
returns setof public.fanvue_content_items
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
  from public.fanvue_content_items
  where status = 'active'
  order by created_at desc;
end;
$$;

create or replace function public.fanvue_upsert_content_item(p_backend_secret text, p_item jsonb)
returns setof public.fanvue_content_items
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.fanvue_backend_secret_matches(p_backend_secret) then
    raise exception 'unauthorized';
  end if;

  return query
  insert into public.fanvue_content_items (
    id,
    title,
    description,
    teaser_text,
    media_uuids,
    price_cents,
    tags,
    status,
    created_at,
    updated_at
  )
  values (
    coalesce((p_item->>'id')::uuid, gen_random_uuid()),
    p_item->>'title',
    coalesce(p_item->>'description', ''),
    p_item->>'teaser_text',
    array(select jsonb_array_elements_text(coalesce(p_item->'media_uuids', '[]'::jsonb))),
    (p_item->>'price_cents')::integer,
    array(select jsonb_array_elements_text(coalesce(p_item->'tags', '[]'::jsonb))),
    coalesce(p_item->>'status', 'active'),
    coalesce((p_item->>'created_at')::timestamptz, now()),
    now()
  )
  on conflict (id) do update set
    title = excluded.title,
    description = excluded.description,
    teaser_text = excluded.teaser_text,
    media_uuids = excluded.media_uuids,
    price_cents = excluded.price_cents,
    tags = excluded.tags,
    status = excluded.status,
    updated_at = now()
  returning *;
end;
$$;

create or replace function public.fanvue_insert_sales_event(p_backend_secret text, p_event jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.fanvue_backend_secret_matches(p_backend_secret) then
    raise exception 'unauthorized';
  end if;

  insert into public.fanvue_sales_events (
    fanvue_user_id,
    chat_id,
    content_item_id,
    fanvue_message_uuid,
    offer_text,
    price_cents,
    status,
    metadata
  )
  values (
    p_event->>'fanvue_user_id',
    nullif(p_event->>'chat_id', ''),
    nullif(p_event->>'content_item_id', '')::uuid,
    nullif(p_event->>'fanvue_message_uuid', ''),
    nullif(p_event->>'offer_text', ''),
    nullif(p_event->>'price_cents', '')::integer,
    p_event->>'status',
    coalesce(p_event->'metadata', '{}'::jsonb)
  );
end;
$$;

create or replace function public.fanvue_recent_offer_count(
  p_backend_secret text,
  p_fanvue_user_id text,
  p_since timestamptz
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if not public.fanvue_backend_secret_matches(p_backend_secret) then
    raise exception 'unauthorized';
  end if;

  select count(*)::integer
  into v_count
  from public.fanvue_sales_events
  where fanvue_user_id = p_fanvue_user_id
    and status in ('soft_offer', 'paid_offer')
    and created_at >= p_since;

  return v_count;
end;
$$;
