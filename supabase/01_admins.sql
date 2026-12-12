-- Run once in Supabase: SQL Editor -> New query -> paste -> Run

-- Who counts as an admin. Nobody can add rows through the website; only you, here in the SQL editor.
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.admins enable row level security;

-- A signed-in user may only see their OWN row (so the site can ask "am I an admin?").
create policy "read own admin row" on public.admins
  for select to authenticated using (user_id = auth.uid());

-- AFTER you have created your account on the login page, make yourself admin
-- (replace the email with the one you signed up with), then run this line:
insert into public.admins (user_id) select id from auth.users where email = 'YOU@EXAMPLE.COM';