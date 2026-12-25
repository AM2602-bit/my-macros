-- My Mac-ro's: recipe issue reports.
-- Run in Supabase dashboard -> SQL Editor -> New query -> paste -> Run (after schema.sql).
-- Safe to re-run: reports and the review key are kept.
--
-- The last line shows the review key. It only allows reading new recipe reports
-- (without who sent them) and answering them. Don't put it in the app or the repo.

create table if not exists public.recipe_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  recipe_id text not null check (length(recipe_id) between 1 and 80),
  recipe_name text not null check (length(recipe_name) between 1 and 120),
  category text not null check (category in ('amounts', 'method', 'macros', 'allergens', 'taste', 'other')),
  details text not null check (length(btrim(details)) between 5 and 1000),
  portion text not null default '' check (length(portion) <= 2000),
  status text not null default 'new' check (status in ('new', 'fixed', 'declined')),
  reply text check (length(reply) <= 1000),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);
create index if not exists recipe_reports_status on public.recipe_reports (status, created_at);
create index if not exists recipe_reports_user on public.recipe_reports (user_id, created_at);

alter table public.recipe_reports enable row level security;

-- Users can send reports and read their own. Only these columns can be set, so
-- status and reply can't be written from the app.
revoke all on public.recipe_reports from anon, authenticated;
grant select on public.recipe_reports to authenticated;
grant insert (recipe_id, recipe_name, category, details, portion) on public.recipe_reports to authenticated;

drop policy if exists "recipe_reports: read own or admin" on public.recipe_reports;
create policy "recipe_reports: read own or admin" on public.recipe_reports
  for select to authenticated using ((user_id = auth.uid() and not public.is_disabled()) or public.is_admin());

drop policy if exists "recipe_reports: send own" on public.recipe_reports;
create policy "recipe_reports: send own" on public.recipe_reports
  for insert to authenticated with check (user_id = auth.uid() and not public.is_disabled());

-- At most 20 reports per person per day.
create or replace function public.limit_recipe_reports()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from recipe_reports where user_id = new.user_id and created_at > now() - interval '1 day') >= 20 then
    raise exception 'You''ve sent a lot of reports today. Please try again tomorrow.';
  end if;
  return new;
end $$;

drop trigger if exists limit_recipe_reports on public.recipe_reports;
create trigger limit_recipe_reports
  before insert on public.recipe_reports
  for each row execute function public.limit_recipe_reports();

-- ---------- Daily review ----------

create table if not exists public.review_access (
  only_row boolean primary key default true check (only_row),
  key text not null
);
alter table public.review_access enable row level security;
revoke all on public.review_access from anon, authenticated;
insert into public.review_access (key)
values (replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict do nothing;

-- The key arrives in the x-review-key request header.
create or replace function public.check_review_key()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (
    select 1 from review_access
    where key = nullif(current_setting('request.headers', true), '')::json ->> 'x-review-key'
  ) then
    raise exception 'Review key missing or wrong' using errcode = '42501';
  end if;
end $$;

-- New reports, oldest first, without who sent them.
create or replace function public.review_new_reports()
returns table (id uuid, recipe_id text, recipe_name text, category text, details text, portion text, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform check_review_key();
  return query
    select r.id, r.recipe_id, r.recipe_name, r.category, r.details, r.portion, r.created_at
    from recipe_reports r where r.status = 'new' order by r.created_at limit 50;
end $$;

-- Record the outcome. The person who reported it sees the reply in the app.
create or replace function public.review_answer_report(report_id uuid, new_status text, new_reply text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform check_review_key();
  update recipe_reports set status = new_status, reply = new_reply, reviewed_at = now()
  where id = report_id and new_status in ('fixed', 'declined');
  return found;
end $$;

revoke execute on function public.check_review_key(), public.limit_recipe_reports() from public, anon, authenticated;
revoke execute on function public.review_new_reports(), public.review_answer_report(uuid, text, text) from public, authenticated;
grant execute on function public.review_new_reports(), public.review_answer_report(uuid, text, text) to anon;

-- Tell the API about the new table and functions straight away.
notify pgrst, 'reload schema';

select key as review_key from public.review_access;
