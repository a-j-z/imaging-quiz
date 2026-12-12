-- Run once in Supabase: SQL Editor -> New query -> paste -> Run

-- Helper: true only for signed-in users listed in public.admins
create or replace function public.is_admin() returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
grant execute on function public.is_admin() to anon, authenticated;

-- One row per scan folder in the R2 bucket. id = the folder name (e.g. ct001).
create table if not exists public.cases (
  id text primary key check (id ~ '^[A-Za-z0-9_-]+$'),
  title text not null check (length(title) <= 200),
  site text not null check (length(site) <= 60),          -- anatomic site, e.g. Chest, Head and Neck
  source_note text check (length(source_note) <= 1000),   -- dataset credit / license
  created_at timestamptz not null default now()
);

-- One row per question. For now every question is "mark inside this segment".
create table if not exists public.questions (
  id uuid primary key default gen_random_uuid(),
  case_id text not null references public.cases (id) on delete cascade,
  segment_number int not null check (segment_number > 0),
  category text not null check (length(category) <= 60),   -- e.g. skeletal, neuro, vascular
  prompt text not null check (length(prompt) <= 500),
  answer_label text check (length(answer_label) <= 120),   -- structure name shown after answering
  explanation text check (length(explanation) <= 1500),
  question_type text not null default 'mark_inside_mask',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists questions_case_idx on public.questions (case_id);

-- Security: everyone may READ; only admins may change anything.
alter table public.cases enable row level security;
alter table public.questions enable row level security;

create policy "anyone can read cases" on public.cases for select to anon, authenticated using (true);
create policy "admins write cases" on public.cases for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

create policy "anyone can read questions" on public.questions for select to anon, authenticated using (true);
create policy "admins write questions" on public.questions for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

grant select on public.cases, public.questions to anon, authenticated;
grant insert, update, delete on public.cases, public.questions to authenticated;