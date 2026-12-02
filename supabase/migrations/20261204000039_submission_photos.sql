-- Migration 39: recorders can add up to 5 photos to a recording they made; everyone signed in can see them (safe to run again).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.submission_photos (
  id            uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.submissions(id) on delete cascade,
  path          text not null unique,
  uploaded_by   uuid not null references public.app_users(id),
  created_at    timestamptz not null default now()
);
create index if not exists submission_photos_sub_idx on public.submission_photos (submission_id, created_at);

create or replace function public.submission_photos_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('photos:' || new.submission_id::text));
  if not exists (select 1 from public.submissions s where s.id = new.submission_id and s.submitted_by = new.uploaded_by) then
    raise exception 'not_your_recording' using errcode = '42501';
  end if;
  if new.path !~ ('^' || new.uploaded_by::text || '/' || new.submission_id::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$') then
    raise exception 'bad_path' using errcode = '22023';
  end if;
  if (select count(*) from public.submission_photos where submission_id = new.submission_id) >= 5 then
    raise exception 'photo_limit' using errcode = '23514';
  end if;
  return new;
end $$;
drop trigger if exists submission_photos_guard on public.submission_photos;
create trigger submission_photos_guard before insert on public.submission_photos
  for each row execute function public.submission_photos_guard();

alter table public.submission_photos enable row level security;
revoke all on public.submission_photos from public, anon;
grant select, insert, delete on public.submission_photos to authenticated;
grant all on public.submission_photos to service_role;

drop policy if exists submission_photos_read on public.submission_photos;
create policy submission_photos_read on public.submission_photos for select to authenticated
  using (public.is_active_user());
drop policy if exists submission_photos_add on public.submission_photos;
create policy submission_photos_add on public.submission_photos for insert to authenticated
  with check (public.is_active_user() and uploaded_by = auth.uid());
drop policy if exists submission_photos_remove on public.submission_photos;
create policy submission_photos_remove on public.submission_photos for delete to authenticated
  using (uploaded_by = auth.uid() or public.is_admin());

drop policy if exists photos_insert_own on storage.objects;
create policy photos_insert_own on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text and public.is_active_user());
drop policy if exists photos_select on storage.objects;
create policy photos_select on storage.objects for select to authenticated
  using (bucket_id = 'photos' and public.is_active_user());
drop policy if exists photos_delete on storage.objects;
create policy photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));
