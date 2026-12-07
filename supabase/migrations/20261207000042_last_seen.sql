-- Migration 42: the Users page shows when each person last opened the app, not only when they last typed their PIN (safe to run again).
alter table public.app_users add column if not exists last_seen_at timestamptz;

create or replace function public.touch_last_seen()
returns void language sql volatile security definer set search_path = public as $$
  update public.app_users
     set last_seen_at = now()
   where id = auth.uid() and is_active
     and (last_seen_at is null or last_seen_at < now() - interval '2 minutes');
$$;
revoke all on function public.touch_last_seen() from public, anon;
grant execute on function public.touch_last_seen() to authenticated;

create or replace function public.admin_list_users()
returns table (
  id uuid, name text, username text, role text, roles text[], mobile_number text, email text,
  is_active boolean, must_change_pin boolean, last_login_at timestamptz,
  created_at timestamptz, locked_until timestamptz
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can list users' using errcode = '42501';
  end if;
  return query
    select u.id, u.name, u.username, u.role, u.roles, u.mobile_number, u.email,
           u.is_active, u.must_change_pin, greatest(u.last_login_at, u.last_seen_at), u.created_at,
           case when s.locked_until > now() then s.locked_until end
      from public.app_users u
      left join public.app_user_secrets s on s.user_id = u.id
     order by u.name;
end $$;
revoke all on function public.admin_list_users() from public, anon;
grant execute on function public.admin_list_users() to authenticated;
