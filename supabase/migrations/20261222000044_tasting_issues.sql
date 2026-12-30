-- Migration 44: a dish marked Issue on the Food tasting table also becomes a normal Kitchen issue on the Issues tab (safe to run again).
alter table public.tasting_ratings add column if not exists issue_id uuid references public.issues(id) on delete set null;

create or replace function public.tasting_venue_id(p_venue text)
returns uuid language sql stable security definer set search_path = public as $$
  with k as (select lower(regexp_replace(trim(coalesce(p_venue, '')), '\s+', ' ', 'g')) as v)
  select id from (
    select v.id, 1 as rank from venues v, k where lower(v.venue_name) = k.v
    union all
    select a.venue_id, 2 from venue_aliases a, k where a.alias_normalized = k.v
    union all
    select v.id, 3 from venues v, k where k.v <> '' and v.is_active
       and (k.v like '%' || lower(v.venue_name) || '%' or lower(v.venue_name) like '%' || k.v || '%')
  ) m order by rank limit 1
$$;
revoke all on function public.tasting_venue_id(text) from public, anon, authenticated;

drop function if exists public.rate_dish(text, date, text, text, text, text);
create or replace function public.rate_dish(
  p_event_id text, p_date date, p_dish text, p_stage text, p_rating text, p_note text default null,
  p_venue text default null, p_guest text default null, p_time text default null)
returns void language plpgsql volatile security definer set search_path = public as $$
declare
  v_name   text;
  v_prev   public.tasting_ratings%rowtype;
  v_note   text := nullif(left(trim(coalesce(p_note, '')), 300), '');
  v_issue  uuid;
  v_sub    uuid;
  v_venue  uuid;
  v_cat    uuid;
  v_where  text;
  v_desc   text;
begin
  if not (public.is_admin() or public.has_role('poc')) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_stage not in ('base', 'venue') then raise exception 'bad_stage' using errcode = '22023'; end if;
  if p_rating is not null and p_rating not in ('great', 'average', 'issue') then
    raise exception 'bad_rating' using errcode = '22023';
  end if;

  select * into v_prev from tasting_ratings where fnb_event_id = p_event_id and dish_name = p_dish and stage = p_stage;
  v_issue := v_prev.issue_id;

  if v_issue is not null and (p_rating is null or p_rating <> 'issue') then
    select submission_id into v_sub from issues where id = v_issue and status = 'pending';
    if v_sub is not null then delete from submissions where id = v_sub; end if;
    v_issue := null;
  end if;

  if p_rating is null then
    delete from tasting_ratings where fnb_event_id = p_event_id and dish_name = p_dish and stage = p_stage;
    return;
  end if;

  select name into v_name from app_users where id = auth.uid();

  if p_rating = 'issue' then
    v_where := case when p_stage = 'base' then 'Base kitchen' else 'Venue' end;
    v_desc  := p_dish || ' marked Issue at ' || lower(v_where) || ' during food tasting' || coalesce(': ' || v_note, '.');
    if v_issue is not null then
      update issues set description = v_desc, ai_summary = v_desc, original_text = v_note, updated_at = now() where id = v_issue;
    elsif v_prev.id is null or v_prev.rating <> 'issue' then
      v_venue := public.tasting_venue_id(p_venue);
      select id into v_cat from issue_categories where name = 'Kitchen';
      insert into submissions (client_submission_id, submitted_by, reviewed_transcript, processing_status,
                               event_date, venue_id, guest_name, function_name, event_match, is_serious)
      values (gen_random_uuid(), auth.uid(), 'Food tasting: ' || v_desc, 'pending_assignment',
              p_date, v_venue, p_guest, 'Food tasting',
              jsonb_build_object('status', 'matched', 'source', 'tasting', 'fnb_event_id', p_event_id), false)
      returning id into v_sub;
      insert into issues (submission_id, issue_index, category_id, category_raw, item, venue_id, event_info,
                          description, location, original_text, ai_summary, summary_status, is_serious)
      values (v_sub, 0, v_cat, 'Kitchen', p_dish, v_venue,
              jsonb_build_object('match_status', 'matched', 'date', p_date, 'guest_name', p_guest,
                                 'function_name', 'Food tasting', 'title', nullif(concat_ws(' ', p_venue, p_time), ''),
                                 'source', 'tasting', 'fnb_event_id', p_event_id),
              v_desc, v_where, v_note, v_desc, 'done', false)
      returning id into v_issue;
      perform public.enqueue_new_issue_notifications(v_sub);
    end if;
  end if;

  insert into tasting_ratings (fnb_event_id, event_date, dish_name, stage, rating, note, rated_by, rated_by_name, rated_at, issue_id)
  values (p_event_id, p_date, p_dish, p_stage, p_rating,
          case when p_rating = 'issue' then v_note end, auth.uid(), v_name, now(), v_issue)
  on conflict (fnb_event_id, dish_name, stage) do update
    set rating = excluded.rating, note = excluded.note, rated_by = excluded.rated_by,
        rated_by_name = excluded.rated_by_name, rated_at = now(), event_date = excluded.event_date,
        issue_id = excluded.issue_id;
end $$;
revoke all on function public.rate_dish(text, date, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.rate_dish(text, date, text, text, text, text, text, text, text) to authenticated;
