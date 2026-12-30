-- Migration 43: Food tasting ratings (Great / Average / Issue at Base kitchen and at Venue), one shared rating per dish, live for Admin and POC (safe to run again).
create table if not exists public.tasting_ratings (
  id             uuid primary key default gen_random_uuid(),
  fnb_event_id   text not null check (char_length(fnb_event_id) between 1 and 200),
  event_date     date not null,
  dish_name      text not null check (char_length(dish_name) between 1 and 200),
  stage          text not null check (stage in ('base', 'venue')),
  rating         text not null check (rating in ('great', 'average', 'issue')),
  note           text check (note is null or char_length(note) <= 300),
  rated_by       uuid references public.app_users(id) on delete set null,
  rated_by_name  text,
  rated_at       timestamptz not null default now(),
  unique (fnb_event_id, dish_name, stage)
);
create index if not exists tasting_ratings_day_idx on public.tasting_ratings (event_date);
alter table public.tasting_ratings replica identity full;

alter table public.tasting_ratings enable row level security;
revoke all on public.tasting_ratings from public, anon, authenticated;
grant select on public.tasting_ratings to authenticated;
grant all on public.tasting_ratings to service_role;

drop policy if exists tasting_ratings_read on public.tasting_ratings;
create policy tasting_ratings_read on public.tasting_ratings for select to authenticated
  using (public.is_admin() or public.has_role('poc'));

create or replace function public.rate_dish(
  p_event_id text, p_date date, p_dish text, p_stage text, p_rating text, p_note text default null)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_name text;
begin
  if not (public.is_admin() or public.has_role('poc')) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_stage not in ('base', 'venue') then raise exception 'bad_stage' using errcode = '22023'; end if;
  if p_rating is null then
    delete from tasting_ratings where fnb_event_id = p_event_id and dish_name = p_dish and stage = p_stage;
    return;
  end if;
  if p_rating not in ('great', 'average', 'issue') then raise exception 'bad_rating' using errcode = '22023'; end if;
  select name into v_name from app_users where id = auth.uid();
  insert into tasting_ratings (fnb_event_id, event_date, dish_name, stage, rating, note, rated_by, rated_by_name, rated_at)
  values (p_event_id, p_date, p_dish, p_stage, p_rating,
          case when p_rating = 'issue' then nullif(left(trim(coalesce(p_note, '')), 300), '') end,
          auth.uid(), v_name, now())
  on conflict (fnb_event_id, dish_name, stage) do update
    set rating = excluded.rating, note = excluded.note, rated_by = excluded.rated_by,
        rated_by_name = excluded.rated_by_name, rated_at = now(), event_date = excluded.event_date;
end $$;
revoke all on function public.rate_dish(text, date, text, text, text, text) from public, anon;
grant execute on function public.rate_dish(text, date, text, text, text, text) to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tasting_ratings') then
    alter publication supabase_realtime add table public.tasting_ratings;
  end if;
end $$;
