-- Migration 38: only four departments for now (Kitchen, F&B Service, Beverage, Fruits); the others are hidden, not deleted (safe to run again).
insert into public.issue_categories (name, description, sort_order, is_active) values
  ('Fruits', 'Fruit counter, fruit setup and display, cut fruits, imported or Indian fruits, fruit quality, freshness and quantity', 15, true)
on conflict (name) do update set description = excluded.description, is_active = true;

update public.issue_categories
   set description = 'Serving staff, service delays and manners, buffet and counter management, crockery, clearing, dustbins, cleanliness and anything else that is not food, drinks or fruits',
       is_active = true
 where name = 'F&B Service';

update public.issue_categories set is_active = true where name in ('Kitchen', 'Beverage');

update public.issue_categories set is_active = false where name not in ('Kitchen', 'F&B Service', 'Beverage', 'Fruits');
