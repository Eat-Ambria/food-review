-- Migration 40: "Ambria" alone means Ambria Pushpanjali; "Ambria Restaurant" means Ambria Restro (adds aliases only, safe to run again).
insert into public.venue_aliases (venue_id, alias)
select v.id, a.alias
  from public.venues v
  cross join (values ('Ambria')) as a(alias)
 where v.venue_name ilike '%pushpanjali%'
on conflict (venue_id, alias_normalized) do nothing;

insert into public.venue_aliases (venue_id, alias)
select v.id, a.alias
  from public.venues v
  cross join (values ('Ambria Restaurant'), ('Ambria Restro'), ('Restaurant'), ('Restro')) as a(alias)
 where v.venue_name ilike '%restro%' or v.venue_name ilike '%restaurant%'
on conflict (venue_id, alias_normalized) do nothing;

select v.venue_name, a.alias
  from public.venue_aliases a join public.venues v on v.id = a.venue_id
 where a.alias_normalized in ('ambria', 'ambria restaurant', 'ambria restro', 'restaurant', 'restro')
 order by v.venue_name, a.alias;
