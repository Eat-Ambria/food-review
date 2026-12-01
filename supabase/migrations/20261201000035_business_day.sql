-- Migration 35: "business day". Events run until 4-5am, so a recording made 00:00-05:59 IST belongs to the PREVIOUS day.
-- The 6-hour cutoff is mirrored in BUSINESS_DAY_CUTOFF_HOURS in src/utils/dates.ts, process-issue and event-calendar.
create or replace function public.business_day(ts timestamptz) returns date
language sql immutable parallel safe as $$ select ((ts at time zone 'Asia/Kolkata') - interval '6 hours')::date $$;
comment on function public.business_day(timestamptz) is 'IST calendar date of ts after subtracting 6 hours (events run past midnight).';
grant execute on function public.business_day(timestamptz) to authenticated, service_role;

create or replace function public.issues_feed(
  p_from date, p_to date, p_venue_id uuid default null, p_category text default null)
returns table (
  issue_id uuid, submission_id uuid, issue_index int, created_at timestamptz, event_day date,
  category text, item text, description text, summary text, location text, original_text text,
  venue_id uuid, venue_name text, calendar_event_id text, guest_name text, function_name text,
  shift text, sub_venue text, event_title text, match_status text,
  transcript text, audio_path text, audio_duration_sec numeric, recorded_by text,
  is_serious boolean, serious_keywords text[], recorded_by_mobile text, recorded_at timestamptz,
  can_delete boolean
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
             s.created_at as recorded_at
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
           (v_admin or r.submitted_by = auth.uid()) as can_delete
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

-- Backfill: praise from unmatched recordings follows the business day (idempotent). submissions.event_date is untouched.
update public.compliments c set event_day = public.business_day(s.created_at)
  from public.submissions s
 where s.id = c.submission_id
   and (s.event_match->>'status') is distinct from 'matched'
   and c.event_day is distinct from public.business_day(s.created_at);

-- Sanity checks (run by hand):
-- select public.business_day('2026-11-18T00:29:00Z'), public.business_day('2026-11-18T00:30:00Z');  -- 2026-11-17, 2026-11-18
-- select count(*) from public.compliments c join public.submissions s on s.id = c.submission_id
--  where (s.event_match->>'status') is distinct from 'matched' and c.event_day is distinct from public.business_day(s.created_at);  -- 0
