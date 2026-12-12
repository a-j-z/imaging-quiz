-- Run once in Supabase: SQL Editor -> New query -> paste -> Run

-- One row per user holding their personal settings as JSON. Users can read and change ONLY their own row.
create table if not exists public.user_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  settings jsonb not null default '{}'::jsonb check (pg_column_size(settings) < 4096),
  updated_at timestamptz not null default now()
);
alter table public.user_settings enable row level security;

create policy "read own settings" on public.user_settings
  for select to authenticated using (user_id = auth.uid());
create policy "insert own settings" on public.user_settings
  for insert to authenticated with check (user_id = auth.uid());
create policy "update own settings" on public.user_settings
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

grant select, insert, update on public.user_settings to authenticated;