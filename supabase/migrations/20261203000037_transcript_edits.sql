-- Migration 37: edit "What was said" (logged), learned word fixes (admin-approved), speech hints.
alter table public.submissions
  add column if not exists edit_count int not null default 0,
  add column if not exists last_edited_at timestamptz,
  add column if not exists last_edited_by uuid,
  add column if not exists pending_edit_id bigint;

create table if not exists public.transcript_edits (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  submission_id uuid not null,  -- no FK: log outlives deleted recording
  actor_id uuid, actor_name text, actor_roles text[] not null default '{}',
  actor_is_owner boolean not null default false,
  recorded_by_id uuid, recorded_by_name text, recorded_at timestamptz,
  note text check (note is null or char_length(note) <= 500),
  old_transcript text not null, new_transcript text not null,
  old_status text, old_event_match jsonb, old_extraction jsonb,
  old_issues jsonb not null default '[]'::jsonb, old_compliments jsonb not null default '[]'::jsonb,
  suggestions jsonb not null default '[]'::jsonb,
  new_issues jsonb, new_compliments jsonb,
  notify_kind text check (notify_kind in ('none','new','changed','superseded')),
  finished_at timestamptz
);
create index if not exists transcript_edits_sub_idx on public.transcript_edits (submission_id, created_at desc);
create index if not exists transcript_edits_created_idx on public.transcript_edits (created_at desc);
create index if not exists transcript_edits_actor_idx on public.transcript_edits (actor_id, created_at desc);
alter table public.transcript_edits enable row level security;
revoke all on public.transcript_edits from public, anon, authenticated;
grant select on public.transcript_edits to authenticated;
grant all on public.transcript_edits to service_role;
drop policy if exists transcript_edits_admin_read on public.transcript_edits;
create policy transcript_edits_admin_read on public.transcript_edits for select to authenticated using (public.is_admin());

create table if not exists public.correction_rules (
  id bigint generated always as identity primary key,
  from_text text not null check (char_length(btrim(from_text)) between 2 and 60 and array_length(regexp_split_to_array(btrim(from_text), '\s+'), 1) <= 3),
  to_text text not null check (char_length(btrim(to_text)) between 2 and 60 and array_length(regexp_split_to_array(btrim(to_text), '\s+'), 1) <= 3),
  status text not null default 'suggested' check (status in ('suggested','approved','rejected','disabled')),
  scope text not null default 'food' check (scope in ('food','always')),
  stt_hint boolean not null default true,
  suggested_count int not null default 0,
  suggested_by uuid[] not null default '{}',
  reverted_count int not null default 0,
  applied_count int not null default 0,
  examples jsonb not null default '[]'::jsonb,
  first_edit_id bigint, created_by uuid,
  approved_by uuid, approved_at timestamptz,
  last_suggested_at timestamptz, last_applied_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (lower(btrim(from_text)) <> lower(btrim(to_text)))
);
create unique index if not exists correction_rules_pair_uq on public.correction_rules ((lower(btrim(from_text))), (lower(btrim(to_text))));
create index if not exists correction_rules_status_idx on public.correction_rules (status);
alter table public.correction_rules enable row level security;
revoke all on public.correction_rules from public, anon, authenticated;
grant select, insert, update, delete on public.correction_rules to authenticated;
grant all on public.correction_rules to service_role;
drop policy if exists correction_rules_admin on public.correction_rules;
create policy correction_rules_admin on public.correction_rules for all to authenticated using (public.is_admin()) with check (public.is_admin());

create or replace function public._correction_rules_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.from_text := lower(btrim(regexp_replace(new.from_text, '\s+', ' ', 'g')));
  new.to_text := btrim(regexp_replace(new.to_text, '\s+', ' ', 'g'));
  new.updated_at := now();
  if tg_op = 'INSERT' and new.created_by is null then new.created_by := auth.uid(); end if;
  if new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    new.approved_by := coalesce(auth.uid(), new.approved_by); new.approved_at := now();
  end if;
  return new;
end $$;
drop trigger if exists correction_rules_stamp on public.correction_rules;
create trigger correction_rules_stamp before insert or update on public.correction_rules
  for each row execute function public._correction_rules_stamp();

create or replace function public.edit_transcript_logged(
  p_submission_id uuid, p_actor uuid, p_expected text, p_new_text text, p_note text, p_suggestions jsonb)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_text text := btrim(coalesce(p_new_text, ''));
  v_note text := nullif(left(public._clean_reason(p_note), 500), '');
  v_actor record; v_sub record; v_admin boolean; v_edit_id bigint; v_today int; v_deleted int;
  v_issues jsonb; v_praise jsonb; sg jsonb; v_from text; v_to text;
begin
  if char_length(v_text) = 0 then raise exception 'empty' using errcode = '22023'; end if;
  if char_length(v_text) > 5000 then raise exception 'too_long' using errcode = '22023'; end if;
  select id, name, roles into v_actor from app_users where id = p_actor and is_active;
  if not found then raise exception 'not_allowed' using errcode = '42501'; end if;
  v_admin := 'admin' = any(v_actor.roles);
  select s.*, u.name as rec_name into v_sub from submissions s left join app_users u on u.id = s.submitted_by
   where s.id = p_submission_id for update of s;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if not v_admin and v_sub.submitted_by is distinct from p_actor then raise exception 'not_allowed' using errcode = '42501'; end if;
  if p_expected is not null and regexp_replace(btrim(p_expected), '\s+', ' ', 'g')
       is distinct from regexp_replace(btrim(v_sub.reviewed_transcript), '\s+', ' ', 'g') then
    raise exception 'stale' using errcode = '40001'; end if;
  if regexp_replace(v_text, '\s+', ' ', 'g') = regexp_replace(btrim(v_sub.reviewed_transcript), '\s+', ' ', 'g') then
    raise exception 'unchanged' using errcode = '22023'; end if;
  if v_sub.processing_status = 'processing' and v_sub.locked_at > now() - interval '3 minutes' then
    raise exception 'busy' using errcode = '55P03'; end if;
  if not v_admin and v_sub.edit_count >= 5 then raise exception 'edit_limit' using errcode = '54000'; end if;
  select count(*) into v_today from transcript_edits where actor_id = p_actor and created_at > now() - interval '1 day';
  if not v_admin and v_today >= 30 then raise exception 'rate_limited' using errcode = '54000'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('issue_id', i.id, 'issue_index', i.issue_index,
           'category', coalesce(i.category_raw, 'Other'), 'item', i.item, 'summary', i.ai_summary,
           'description', i.description, 'venue_id', i.venue_id, 'event_info', i.event_info,
           'is_serious', i.is_serious) order by i.issue_index), '[]'::jsonb)
    into v_issues from issues i where i.submission_id = p_submission_id;
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'item', c.item, 'summary', c.summary,
           'original_text', c.original_text, 'venue_id', c.venue_id, 'event_day', c.event_day)), '[]'::jsonb)
    into v_praise from compliments c where c.submission_id = p_submission_id;
  select count(*) into v_deleted from deletion_log where submission_id = p_submission_id and action in ('delete_issue','delete_compliment');

  insert into transcript_edits (submission_id, actor_id, actor_name, actor_roles, actor_is_owner,
    recorded_by_id, recorded_by_name, recorded_at, note, old_transcript, new_transcript, old_status,
    old_event_match, old_extraction, old_issues, old_compliments, suggestions)
  values (p_submission_id, v_actor.id, v_actor.name, v_actor.roles, coalesce(v_sub.submitted_by = p_actor, false),
    v_sub.submitted_by, v_sub.rec_name, v_sub.created_at, v_note, v_sub.reviewed_transcript, v_text,
    v_sub.processing_status, v_sub.event_match, v_sub.extraction, v_issues, v_praise, coalesce(p_suggestions, '[]'::jsonb))
  returning id into v_edit_id;

  if v_sub.pending_edit_id is not null then
    update transcript_edits set finished_at = now(), notify_kind = 'superseded' where id = v_sub.pending_edit_id and finished_at is null;
  end if;

  update submissions set reviewed_transcript = v_text, extraction = null,
         processing_status = 'submitted', processing_error = null, attempt_count = 0,
         next_attempt_at = null, locked_at = null, edit_count = edit_count + 1,
         last_edited_at = now(), last_edited_by = p_actor, pending_edit_id = v_edit_id, updated_at = now()
   where id = p_submission_id;

  for sg in select value from jsonb_array_elements(coalesce(p_suggestions, '[]'::jsonb)) limit 5 loop
    v_from := lower(btrim(regexp_replace(coalesce(sg->>'from', ''), '\s+', ' ', 'g')));
    v_to := btrim(regexp_replace(coalesce(sg->>'to', ''), '\s+', ' ', 'g'));
    continue when char_length(v_from) not between 2 and 60 or char_length(v_to) not between 2 and 60 or v_from = lower(v_to);
    update correction_rules set reverted_count = reverted_count + 1
     where status = 'approved' and lower(btrim(from_text)) = lower(v_to) and lower(btrim(to_text)) = v_from;
    insert into correction_rules (from_text, to_text, suggested_count, suggested_by, first_edit_id, created_by, last_suggested_at, examples)
    values (v_from, v_to, 1, array[p_actor], v_edit_id, p_actor, now(),
            jsonb_build_array(jsonb_build_object('edit_id', v_edit_id, 'before', left(sg->>'before', 160), 'after', left(sg->>'after', 160))))
    on conflict ((lower(btrim(from_text))), (lower(btrim(to_text)))) do update set
      suggested_count = correction_rules.suggested_count + 1,
      suggested_by = case when p_actor = any(correction_rules.suggested_by) then correction_rules.suggested_by else correction_rules.suggested_by || p_actor end,
      last_suggested_at = now(),
      examples = case when jsonb_array_length(correction_rules.examples) >= 3 then correction_rules.examples else correction_rules.examples || excluded.examples end;
  end loop;

  return jsonb_build_object('edit_id', v_edit_id, 'old_status', v_sub.processing_status,
    'had_issues', jsonb_array_length(v_issues), 'had_compliments', jsonb_array_length(v_praise), 'previously_deleted', v_deleted);
end $$;

create or replace function public.transcript_edit_finish(p_edit_id bigint, p_submission_id uuid, p_new_issues jsonb, p_new_compliments jsonb, p_notify_kind text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_row record;
begin
  update transcript_edits set new_issues = p_new_issues, new_compliments = p_new_compliments, notify_kind = p_notify_kind, finished_at = now()
   where id = p_edit_id and finished_at is null returning actor_id, old_issues into v_row;
  update submissions set pending_edit_id = null where id = p_submission_id and pending_edit_id = p_edit_id;
  return jsonb_build_object('current', v_row.actor_id is not null, 'actor_id', v_row.actor_id, 'old_issues', coalesce(v_row.old_issues, '[]'::jsonb));
end $$;

create or replace function public.enqueue_edit_notifications(p_submission_id uuid, p_edit_id bigint, p_title text, p_body text)
returns int language plpgsql volatile security definer set search_path = public as $$
declare v_sub record; v_actor uuid; v_n int := 0; r record;
begin
  select id, submitted_by into v_sub from submissions where id = p_submission_id;
  if not found then return 0; end if;
  select actor_id into v_actor from transcript_edits where id = p_edit_id;
  for r in select u.id from app_users u where u.is_active and 'poc' = any(u.roles) and u.id <> v_sub.submitted_by and u.id is distinct from v_actor loop
    insert into notifications (recipient_user_id, submission_id, title, body, url)
    values (r.id, p_submission_id, left(p_title, 120), left(p_body, 400), 'issues')
    on conflict (recipient_user_id, submission_id) where submission_id is not null
    do update set title = excluded.title, body = excluded.body, read_at = null, created_at = now();
    insert into notification_queue (recipient_user_id, channel, notification_type, payload, dedupe_key)
    values (r.id, 'push', 'issue_corrected',
      jsonb_build_object('title', left(p_title, 120), 'body', left(p_body, 400), 'url', 'issues', 'tag', 'issues-' || p_submission_id),
      'edit:' || p_edit_id || ':' || r.id || ':push')
    on conflict (dedupe_key) do nothing;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

create or replace function public.correction_rules_bump_applied(p_counts jsonb)
returns void language sql volatile security definer set search_path = public as $$
  update correction_rules r set applied_count = r.applied_count + (x->>'count')::int, last_applied_at = now()
    from jsonb_array_elements(coalesce(p_counts, '[]'::jsonb)) x
   where r.id = (x->>'id')::bigint and (x->>'count') ~ '^\d{1,4}$'
$$;

alter table public.dishes add column if not exists stt_hint boolean not null default false;

create or replace function public.stt_hint_terms(p_limit int default 50, p_with_dishes boolean default false)
returns text[] language sql stable security definer set search_path = public as $$
  with t as (
    select btrim(to_text) as term, 1 as pri, (applied_count + suggested_count)::bigint as w
      from correction_rules where status = 'approved' and stt_hint
    union all
    select btrim(d.name), case when d.stt_hint then 2 else 3 end, coalesce(m.n, 0)
      from dishes d
      left join (select lower(btrim(item)) k, count(*) n from issues where item is not null and created_at > now() - interval '90 days' group by 1) m on m.k = lower(btrim(d.name))
     where p_with_dishes and d.is_active and (d.stt_hint or m.n is not null)
  ), u as (
    select distinct on (lower(term)) term, pri, w from t where char_length(term) between 2 and 64 order by lower(term), pri, w desc
  )
  select coalesce(array_agg(term order by pri, w desc), '{}')
    from (select * from u order by pri, w desc limit greatest(0, least(coalesce(p_limit, 50), 50))) x
$$;

revoke all on function public.edit_transcript_logged(uuid, uuid, text, text, text, jsonb), public.transcript_edit_finish(bigint, uuid, jsonb, jsonb, text),
  public.enqueue_edit_notifications(uuid, bigint, text, text), public.correction_rules_bump_applied(jsonb), public.stt_hint_terms(int, boolean),
  public._correction_rules_stamp() from public, anon, authenticated;
grant execute on function public.edit_transcript_logged(uuid, uuid, text, text, text, jsonb), public.transcript_edit_finish(bigint, uuid, jsonb, jsonb, text),
  public.enqueue_edit_notifications(uuid, bigint, text, text), public.correction_rules_bump_applied(jsonb), public.stt_hint_terms(int, boolean) to service_role;

drop function if exists public.issues_feed(date, date, uuid, text);
drop function if exists public.compliments_feed(date, date);

create or replace function public.issues_feed(
  p_from date, p_to date, p_venue_id uuid default null, p_category text default null)
returns table (
  issue_id uuid, submission_id uuid, issue_index int, created_at timestamptz, event_day date,
  category text, item text, description text, summary text, location text, original_text text,
  venue_id uuid, venue_name text, calendar_event_id text, guest_name text, function_name text,
  shift text, sub_venue text, event_title text, match_status text,
  transcript text, audio_path text, audio_duration_sec numeric, recorded_by text,
  is_serious boolean, serious_keywords text[], recorded_by_mobile text, recorded_at timestamptz,
  can_delete boolean, can_edit boolean, edit_count int, last_edited_at timestamptz
)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare v_admin boolean := public.is_admin();
begin
  if not public.is_active_user() then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  return query
    with base as (
      select i.id as issue_id, s.id as submission_id, i.issue_index, i.created_at,
             coalesce(
               case when i.event_info->>'match_status' in ('matched','matched_by_admin') then (i.event_info->>'date')::date end,
               case when s.event_match->>'status'='matched' then s.event_date end,
               public.business_day(s.created_at)) as event_day,
             coalesce(i.category_raw, 'Other') as category, i.item, i.description, i.ai_summary as summary,
             i.location, i.original_text,
             coalesce(i.venue_id, s.venue_id) as venue_id,
             coalesce(i.calendar_event_id, s.calendar_event_id) as calendar_event_id,
             coalesce(i.event_info->>'guest_name', s.guest_name) as guest_name,
             coalesce(i.event_info->>'function_name', s.function_name) as function_name,
             i.event_info->>'shift' as shift, i.event_info->>'sub_venue' as sub_venue,
             i.event_info->>'title' as event_title,
             coalesce(i.event_info->>'match_status', s.event_match->>'status') as match_status,
             s.reviewed_transcript as transcript, s.audio_path, s.audio_duration_sec,
             s.submitted_by, s.audio_deleted_at,
             coalesce(i.is_serious, s.is_serious) as is_serious,
             coalesce(i.serious_keywords, s.serious_keywords) as serious_keywords,
             s.created_at as recorded_at, s.edit_count, s.last_edited_at
        from public.issues i
        join public.submissions s on s.id = i.submission_id
    )
    select r.issue_id, r.submission_id, r.issue_index, r.created_at, r.event_day,
           r.category, r.item, r.description, r.summary, r.location, r.original_text,
           r.venue_id, v.venue_name, r.calendar_event_id, r.guest_name, r.function_name,
           r.shift, r.sub_venue, r.event_title, r.match_status,
           r.transcript, case when r.audio_deleted_at is null then r.audio_path end, r.audio_duration_sec,
           u.name as recorded_by, r.is_serious, r.serious_keywords,
           case when public.is_admin() or public.has_role('poc') then u.mobile_number end as recorded_by_mobile,
           r.recorded_at,
           (v_admin or r.submitted_by = auth.uid()) as can_delete,
           (v_admin or r.submitted_by = auth.uid()) as can_edit, r.edit_count, r.last_edited_at
      from base r
      left join public.venues v on v.id = r.venue_id
      left join public.app_users u on u.id = r.submitted_by
     where r.event_day between p_from and p_to
       and (p_venue_id is null or r.venue_id = p_venue_id)
       and (p_category is null or r.category = p_category)
     order by r.event_day desc, v.venue_name nulls last, r.calendar_event_id nulls last, r.created_at desc, r.issue_index
     limit 2000;
end $$;
revoke all on function public.issues_feed(date, date, uuid, text) from public, anon;
grant execute on function public.issues_feed(date, date, uuid, text) to authenticated;

create or replace function public.compliments_feed(p_from date, p_to date)
returns table (
  id uuid, submission_id uuid, created_at timestamptz, event_day date, item text, summary text,
  original_text text, venue_id uuid, venue_name text, recorded_by text, transcript text, audio_path text,
  can_delete boolean, can_edit boolean, edit_count int, last_edited_at timestamptz
)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare v_admin boolean := public.is_admin();
begin
  if not public.is_active_user() then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  return query
    select c.id, c.submission_id, s.created_at, c.event_day, c.item, c.summary, c.original_text,
           c.venue_id, v.venue_name, u.name, s.reviewed_transcript,
           case when s.audio_deleted_at is null then s.audio_path end,
           coalesce(v_admin or s.submitted_by = auth.uid(), false),
           coalesce(v_admin or s.submitted_by = auth.uid(), false), s.edit_count, s.last_edited_at
      from public.compliments c
      join public.submissions s on s.id = c.submission_id
      left join public.venues v on v.id = c.venue_id
      left join public.app_users u on u.id = s.submitted_by
     where c.event_day between p_from and p_to
     order by c.event_day desc, s.created_at desc
     limit 500;
end $$;
revoke all on function public.compliments_feed(date, date) from public, anon;
grant execute on function public.compliments_feed(date, date) to authenticated;
