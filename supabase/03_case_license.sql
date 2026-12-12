-- Run once in Supabase: SQL Editor -> New query -> paste -> Run

-- license: shown with the case. commercial_use_ok: may this case appear in paid features?
-- It defaults to FALSE, so a case is treated as non-commercial until you say otherwise.
alter table public.cases add column if not exists license text not null default 'Other / unknown'
  check (length(license) <= 60);
alter table public.cases add column if not exists commercial_use_ok boolean not null default false;

-- Safety net: a non-commercial (-NC) license can never be marked as OK for paid use.
alter table public.cases drop constraint if exists cases_nc_not_commercial;
alter table public.cases add constraint cases_nc_not_commercial
  check (not (license ilike '%-NC%' and commercial_use_ok));

-- Label your existing test case (change 'ct001' if your folder name differs)
update public.cases set license = 'CC BY-NC 3.0', commercial_use_ok = false where id = 'ct001';