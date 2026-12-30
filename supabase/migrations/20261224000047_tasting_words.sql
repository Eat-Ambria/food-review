-- Migration 47: words and phrases that mean Great, Average or Issue in a spoken food tasting review, editable by Admin (new table only, safe to run again).
create table if not exists public.tasting_words (
  id uuid primary key default gen_random_uuid(),
  rating text not null,
  word text not null check (char_length(trim(word)) between 2 and 40),
  created_at timestamptz not null default now()
);
alter table public.tasting_words drop constraint if exists tasting_words_rating_check;
alter table public.tasting_words add constraint tasting_words_rating_check check (rating in ('great', 'average', 'issue'));
create unique index if not exists tasting_words_unique on public.tasting_words (rating, lower(trim(word)));

alter table public.tasting_words enable row level security;
grant select, insert, delete on public.tasting_words to authenticated;
drop policy if exists tasting_words_read on public.tasting_words;
create policy tasting_words_read on public.tasting_words for select to authenticated using (public.is_active_user());
drop policy if exists tasting_words_admin_write on public.tasting_words;
create policy tasting_words_admin_write on public.tasting_words for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

insert into public.tasting_words (rating, word)
select r, w from (values
  ('great', 'great'), ('great', 'accha'), ('great', 'achha'), ('great', 'acha'), ('great', 'achchha'), ('great', 'achhi'),
  ('great', 'acchi'), ('great', 'achi'), ('great', 'badhiya'), ('great', 'badiya'), ('great', 'perfect'), ('great', 'mast'),
  ('great', 'excellent'), ('great', 'best'), ('great', 'superb'), ('great', 'awesome'), ('great', 'tasty'),
  ('great', 'अच्छा'), ('great', 'अच्छी'), ('great', 'अच्छे'), ('great', 'बढ़िया'), ('great', 'परफेक्ट'), ('great', 'ग्रेट'), ('great', 'मस्त'),
  ('average', 'average'), ('average', 'avg'), ('average', 'theek'), ('average', 'thik'), ('average', 'thek'), ('average', 'theek thak'),
  ('average', 'thik thak'), ('average', 'ok'), ('average', 'okay'), ('average', 'okk'), ('average', 'fine'), ('average', 'decent'),
  ('average', 'medium'), ('average', 'chalega'), ('average', 'chal jayega'), ('average', 'kaam chalau'), ('average', 'normal'), ('average', 'so so'),
  ('average', 'ठीक'), ('average', 'एवरेज'), ('average', 'ओके'), ('average', 'फाइन'), ('average', 'नॉर्मल'), ('average', 'चलेगा'), ('average', 'चल जाएगा'), ('average', 'सो सो')
) as v(r, w)
where not exists (select 1 from public.tasting_words);

insert into public.tasting_words (rating, word)
select 'issue', w from (values
  ('achi nahi'), ('acha nahi'), ('accha nahi'), ('achha nahi'), ('achhi nahi'), ('kuch khaas nahi'), ('khaas nahi'), ('maza nahi'), ('swad nahi'),
  ('ho sakta tha'), ('ho sakti thi'), ('aur acha ho sakta tha'), ('could be better'), ('not good'), ('not great'), ('not nice'),
  ('अच्छा नहीं'), ('अच्छी नहीं'), ('ख़ास नहीं'), ('खास नहीं'), ('मज़ा नहीं'), ('मजा नहीं'), ('स्वाद नहीं'), ('हो सकता था'), ('हो सकती थी')
) as v(w)
where not exists (select 1 from public.tasting_words where rating = 'issue');
