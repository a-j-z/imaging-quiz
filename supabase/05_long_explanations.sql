-- Run once in Supabase: SQL Editor -> New query -> paste -> Run
-- Explanations can now be long Markdown entries (they were limited to 1,500 characters).
alter table public.questions drop constraint if exists questions_explanation_check;
alter table public.questions add constraint questions_explanation_check
  check (length(explanation) <= 20000);