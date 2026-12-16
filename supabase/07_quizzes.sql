-- Run once in Supabase SQL Editor (after 01-06). Saved quizzes and answers.
create table public.quizzes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  number int not null,
  title text not null,
  filters jsonb not null default '{}'::jsonb,
  mode text not null check (mode in ('unseen','unseen_incorrect','any')),
  question_count int not null check (question_count between 1 and 40),
  status text not null default 'in_progress' check (status in ('in_progress','complete')),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (user_id, number)
);
-- "on delete restrict": a question used in a quiz cannot be deleted (untick Active instead)
create table public.quiz_questions (
  quiz_id uuid not null references public.quizzes (id) on delete cascade,
  position int not null check (position >= 0),
  question_id uuid not null references public.questions (id) on delete restrict,
  primary key (quiz_id, position),
  unique (quiz_id, position, question_id)
);
create table public.attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  quiz_id uuid not null,
  position int not null,
  question_id uuid not null references public.questions (id) on delete restrict,
  correct boolean not null,
  marker jsonb not null check (jsonb_typeof(marker) = 'array' and jsonb_array_length(marker) = 3),
  distance_mm double precision check (distance_mm >= 0),
  time_ms int check (time_ms >= 0),
  answered_at timestamptz not null default now(),
  unique (quiz_id, position),
  foreign key (quiz_id, position, question_id)
    references public.quiz_questions (quiz_id, position, question_id) on delete cascade
);
create index attempts_user_question_idx on public.attempts (user_id, question_id, answered_at desc);

alter table public.quizzes enable row level security;
alter table public.quiz_questions enable row level security;
alter table public.attempts enable row level security;
create policy "own quizzes" on public.quizzes for select to authenticated using (user_id = auth.uid());
create policy "own quiz questions" on public.quiz_questions for select to authenticated
  using (exists (select 1 from public.quizzes z where z.id = quiz_id and z.user_id = auth.uid()));
create policy "read own attempts" on public.attempts for select to authenticated using (user_id = auth.uid());
create policy "add own attempts" on public.attempts for insert to authenticated
  with check (user_id = auth.uid() and exists (select 1 from public.quizzes z where z.id = quiz_id and z.user_id = auth.uid()));

-- Answers cannot be edited or deleted from the website
revoke all on public.quizzes, public.quiz_questions, public.attempts from anon, authenticated;
grant select on public.quizzes, public.quiz_questions, public.attempts to authenticated;
grant insert (quiz_id, position, question_id, correct, marker, distance_mm, time_ms) on public.attempts to authenticated;

-- Mark a quiz complete when its last answer arrives
create function public.finish_quiz() returns trigger
language plpgsql security definer set search_path = public as $$
declare total int;
begin
  select question_count into total from quizzes where id = new.quiz_id for update;
  if (select count(*) from attempts where quiz_id = new.quiz_id) >= total then
    update quizzes set status = 'complete', completed_at = now() where id = new.quiz_id;
  end if;
  return new;
end $$;
create trigger attempts_finish_quiz after insert on public.attempts
  for each row execute function public.finish_quiz();

-- Latest answer per question, completed quizzes only (for the dashboard)
create view public.latest_attempts with (security_invoker = true) as
  select distinct on (a.user_id, a.question_id) a.*
  from public.attempts a join public.quizzes z on z.id = a.quiz_id
  where z.status = 'complete'
  order by a.user_id, a.question_id, a.answered_at desc;
revoke all on public.latest_attempts from anon, authenticated;
grant select on public.latest_attempts to authenticated;

-- Build a new quiz. Unseen/incorrect count answers from unfinished quizzes too.
create function public.create_quiz(
  p_specialties text[] default null, p_anatomy_types text[] default null,
  p_mode text default 'any', p_count int default 40)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  ids uuid[]; new_id uuid; ns int; nt int; s1 text; t1 text;
begin
  if uid is null then raise exception 'You need to be signed in.'; end if;
  if coalesce(p_count, 0) not between 5 and 40 then raise exception 'Choose between 5 and 40 questions.'; end if;
  perform pg_advisory_xact_lock(hashtext(uid::text));  -- keeps per-user numbering unique

  select array_agg(id) into ids from (
    select q.id from questions q
    left join lateral (select a.correct from attempts a where a.user_id = uid and a.question_id = q.id
                       order by a.answered_at desc limit 1) prev on true
    where q.active and q.question_type = 'mark_inside_mask'
      and (p_specialties is null or q.specialty = any (p_specialties))
      and (p_anatomy_types is null or q.anatomy_type = any (p_anatomy_types))
      and (p_mode = 'any' or prev.correct is null or (p_mode = 'unseen_incorrect' and not prev.correct))
    order by random() limit p_count) picked;
  if coalesce(cardinality(ids), 0) < 5 then
    raise exception 'Only % matching question(s). A quiz needs at least 5.', coalesce(cardinality(ids), 0);
  end if;

  select count(distinct specialty), count(distinct anatomy_type), min(specialty), min(anatomy_type)
    into ns, nt, s1, t1 from questions where id = any (ids);
  if p_specialties is not null then ns := cardinality(p_specialties); s1 := p_specialties[1]; end if;
  if p_anatomy_types is not null then nt := cardinality(p_anatomy_types); t1 := p_anatomy_types[1]; end if;

  insert into quizzes (user_id, number, title, filters, mode, question_count)
  values (uid,
    (select coalesce(max(number), 0) + 1 from quizzes where user_id = uid),
    case when ns = 1 and nt = 1 then s1 || ' ' || t1 || ' quiz'
         when ns = 1 then s1 || ' mixed quiz'
         when nt = 1 then 'Mixed ' || t1 || ' quiz'
         else 'Mixed quiz' end,
    jsonb_build_object('specialties', p_specialties, 'anatomy_types', p_anatomy_types),
    p_mode, cardinality(ids))
  returning id into new_id;
  insert into quiz_questions (quiz_id, position, question_id)
    select new_id, u.ord - 1, u.qid from unnest(ids) with ordinality as u(qid, ord);
  return new_id;
end $$;
revoke execute on function public.create_quiz(text[], text[], text, int) from public, anon;
grant execute on function public.create_quiz(text[], text[], text, int) to authenticated;