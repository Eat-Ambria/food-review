-- Migration 45: Food tasting issues sit under their function on the Issues tab, joining the calendar function when one is already known (safe to run again).
create or replace function public.tasting_event_link(p_date date, p_venue uuid, p_guest text, p_event_id text, p_shift text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_word text;
  v_hit  record;
begin
  select w into v_word from regexp_split_to_table(lower(coalesce(p_guest, '')), '[^a-z]+') w
   where length(w) >= 4 and w not in ('miss', 'shri', 'smt', 'family', 'wedding', 'party')
   order by length(w) desc limit 1;
  if v_word is not null and p_venue is not null then
    select coalesce(i.calendar_event_id, s.calendar_event_id) as cal,
           coalesce(i.event_info->>'guest_name', s.guest_name) as guest,
           coalesce(i.event_info->>'function_name', s.function_name) as fn,
           i.event_info->>'shift' as shift, i.event_info->>'sub_venue' as area, i.event_info->>'title' as title
      into v_hit
      from issues i join submissions s on s.id = i.submission_id
     where coalesce(i.venue_id, s.venue_id) = p_venue
       and coalesce((i.event_info->>'date')::date, s.event_date) = p_date
       and coalesce(i.calendar_event_id, s.calendar_event_id) is not null
       and coalesce(i.calendar_event_id, s.calendar_event_id) not like 'fnb:%'
       and lower(coalesce(i.event_info->>'guest_name', s.guest_name, '')) like '%' || v_word || '%'
     order by i.created_at desc limit 1;
    if v_hit.cal is not null then
      return jsonb_build_object('calendar_event_id', v_hit.cal, 'guest_name', v_hit.guest, 'function_name', v_hit.fn,
                                'shift', v_hit.shift, 'sub_venue', v_hit.area, 'title', v_hit.title);
    end if;
  end if;
  return jsonb_build_object('calendar_event_id', 'fnb:' || p_event_id, 'guest_name', p_guest, 'function_name', 'Food tasting',
                            'shift', case when p_shift in ('Morning', 'Lunch', 'Sundowner', 'Dinner') then p_shift end);
end $$;
revoke all on function public.tasting_event_link(date, uuid, text, text, text) from public, anon, authenticated;

drop function if exists public.rate_dish(text, date, text, text, text, text, text, text, text);
create or replace function public.rate_dish(
  p_event_id text, p_date date, p_dish text, p_stage text, p_rating text, p_note text default null,
  p_venue text default null, p_guest text default null, p_time text default null, p_shift text default null)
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
  v_link   jsonb;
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
      v_link  := public.tasting_event_link(p_date, v_venue, p_guest, p_event_id, p_shift);
      select id into v_cat from issue_categories where name = 'Kitchen';
      insert into submissions (client_submission_id, submitted_by, reviewed_transcript, processing_status,
                               event_date, venue_id, calendar_event_id, guest_name, function_name, event_match, is_serious)
      values (gen_random_uuid(), auth.uid(), 'Food tasting: ' || v_desc, 'pending_assignment',
              p_date, v_venue, v_link->>'calendar_event_id', v_link->>'guest_name', v_link->>'function_name',
              jsonb_build_object('status', 'matched', 'source', 'tasting', 'fnb_event_id', p_event_id), false)
      returning id into v_sub;
      insert into issues (submission_id, issue_index, category_id, category_raw, item, venue_id, calendar_event_id, event_info,
                          description, location, original_text, ai_summary, summary_status, is_serious)
      values (v_sub, 0, v_cat, 'Kitchen', p_dish, v_venue, v_link->>'calendar_event_id',
              jsonb_strip_nulls(v_link || jsonb_build_object('match_status', 'matched', 'date', p_date,
                                 'source', 'tasting', 'fnb_event_id', p_event_id)),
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
revoke all on function public.rate_dish(text, date, text, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.rate_dish(text, date, text, text, text, text, text, text, text, text) to authenticated;

do $$
declare r record; v_link jsonb;
begin
  for r in
    select i.id, i.submission_id, i.venue_id, (i.event_info->>'date')::date as day,
           i.event_info->>'guest_name' as guest, i.event_info->>'fnb_event_id' as fnb
      from public.issues i
     where i.event_info->>'source' = 'tasting' and i.calendar_event_id is null
  loop
    v_link := public.tasting_event_link(r.day, r.venue_id, r.guest, r.fnb, null);
    update public.issues set calendar_event_id = v_link->>'calendar_event_id',
           event_info = jsonb_strip_nulls(event_info || v_link) where id = r.id;
    update public.submissions set calendar_event_id = v_link->>'calendar_event_id',
           guest_name = v_link->>'guest_name', function_name = v_link->>'function_name' where id = r.submission_id;
  end loop;
end $$;
