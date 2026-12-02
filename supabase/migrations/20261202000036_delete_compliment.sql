-- Migration 36: owner/admin can delete one good-feedback item with a required reason, logged in deletion_log.
alter table public.deletion_log add column if not exists compliment_id uuid;
alter table public.deletion_log drop constraint if exists deletion_log_action_check, drop constraint if exists deletion_log_deleted_what_check;
alter table public.deletion_log
  add constraint deletion_log_action_check check (action in ('delete_issue','delete_submission','delete_compliment')),
  add constraint deletion_log_deleted_what_check check (deleted_what in ('issue','recording','compliment'));

create or replace function public.delete_compliment_logged(p_compliment_id uuid, p_actor uuid, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_reason text := public._clean_reason(p_reason);
  v_actor record; v_sid uuid; v_sub record; v_c record;
  v_admin boolean; v_issues int; v_left int; v_whole boolean;
begin
  if char_length(v_reason) not between 3 and 500 then raise exception 'reason_required' using errcode = '22023'; end if;
  select id, name, roles into v_actor from app_users where id = p_actor and is_active;
  if not found then raise exception 'not_allowed' using errcode = '42501'; end if;
  v_admin := 'admin' = any(v_actor.roles);
  select submission_id into v_sid from compliments where id = p_compliment_id;
  if v_sid is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  select s.*, u.name as rec_name into v_sub from submissions s left join app_users u on u.id = s.submitted_by
   where s.id = v_sid for update of s;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if not v_admin and v_sub.submitted_by is distinct from p_actor then raise exception 'not_allowed' using errcode = '42501'; end if;
  select c.*, v.venue_name into v_c from compliments c left join venues v on v.id = coalesce(c.venue_id, v_sub.venue_id)
   where c.id = p_compliment_id for update of c;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  select count(*) into v_issues from issues where submission_id = v_sid;
  select count(*) into v_left from compliments where submission_id = v_sid and id <> p_compliment_id;
  v_whole := v_issues = 0 and v_left = 0;
  insert into deletion_log (action, deleted_what, reason, actor_id, actor_name, actor_roles, actor_is_owner,
    submission_id, compliment_id, category, item, summary, description, venue_name,
    recorded_by_id, recorded_by_name, recorded_at, transcript_snippet, had_audio, compliments_removed, issues)
  values ('delete_compliment', case when v_whole then 'recording' else 'compliment' end, v_reason,
    v_actor.id, v_actor.name, v_actor.roles, coalesce(v_sub.submitted_by = p_actor, false),
    v_sid, v_c.id, 'Good feedback', v_c.item, v_c.summary, v_c.original_text, v_c.venue_name,
    v_sub.submitted_by, v_sub.rec_name, v_sub.created_at, left(v_sub.reviewed_transcript, 500),
    v_whole and v_sub.audio_path is not null and v_sub.audio_deleted_at is null, 1, '[]'::jsonb);
  delete from compliments where id = p_compliment_id;
  if v_whole then
    delete from notification_queue where dedupe_key like 'serious:' || v_sid || ':%' or dedupe_key like 'new_issues:' || v_sid || ':%';
    delete from submissions where id = v_sid;
  end if;
  return jsonb_build_object('deleted', case when v_whole then 'recording' else 'compliment' end, 'submission_id', v_sid,
    'audio_path', case when v_whole and v_sub.audio_deleted_at is null then v_sub.audio_path end);
end $$;
revoke all on function public.delete_compliment_logged(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.delete_compliment_logged(uuid, uuid, text) to service_role;

drop function if exists public.compliments_feed(date, date);
create or replace function public.compliments_feed(p_from date, p_to date)
returns table (
  id uuid, submission_id uuid, created_at timestamptz, event_day date, item text, summary text,
  original_text text, venue_id uuid, venue_name text, recorded_by text, transcript text, audio_path text,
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
    select c.id, c.submission_id, s.created_at, c.event_day, c.item, c.summary, c.original_text,
           c.venue_id, v.venue_name, u.name, s.reviewed_transcript,
           case when s.audio_deleted_at is null then s.audio_path end,
           coalesce(v_admin or s.submitted_by = auth.uid(), false)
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
