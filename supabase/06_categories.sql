-- Run once in Supabase: SQL Editor -> New query -> paste -> Run
-- Phase 1 of quiz statistics: every question gets a specialty AND an anatomical type, plus an active flag.

alter table public.questions add column if not exists specialty text check (length(specialty) <= 60);
alter table public.questions add column if not exists anatomy_type text check (length(anatomy_type) <= 60);

-- Inactive questions are left out of NEW quizzes but stay in old ones (so history never breaks).
alter table public.questions add column if not exists active boolean not null default true;

-- The old single "category" field is retired. Keep its data as the anatomical type for now;
-- fix them in the admin page afterwards.
alter table public.questions alter column category drop not null;
update public.questions set anatomy_type = category where anatomy_type is null and category is not null;