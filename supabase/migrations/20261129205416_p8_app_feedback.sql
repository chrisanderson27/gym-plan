-- Admin rows are inserted by hand (P0), never in a migration: the repo is public.

create table public.app_feedback (
  id          text primary key,                          -- client ULID; retry-idempotent
  user_id     uuid default auth.uid() references auth.users(id) on delete set null,
  email       text,
  kind        text not null default 'idea' check (kind in ('bug','idea')),
  body        text not null check (length(btrim(body)) > 0),
  route       text,
  app_version text,
  user_agent  text,
  viewport    text,
  created_at  timestamptz not null default clock_timestamp(),
  status      text not null default 'open'
              check (status in ('open','accepted','declined','duplicate','addressed')),
  triage_note text,
  prd_ref     text,
  triaged_at  timestamptz
);
create index app_feedback_status_idx on public.app_feedback (status, created_at);

create table public.feedback_admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create function public.is_feedback_admin() returns boolean
  language sql stable security definer set search_path = ''
  as $$ select exists (select 1 from public.feedback_admins where user_id = (select auth.uid())) $$;
revoke execute on function public.is_feedback_admin() from public, anon;
grant execute on function public.is_feedback_admin() to authenticated;

alter table public.app_feedback enable row level security;
alter table public.feedback_admins enable row level security;   -- no policies: no client access at all

create policy app_feedback_insert on public.app_feedback for insert to authenticated
  with check (user_id = (select auth.uid()) and status = 'open'
              and triage_note is null and prd_ref is null and triaged_at is null);
create policy app_feedback_admin_select on public.app_feedback for select to authenticated
  using ((select public.is_feedback_admin()));
create policy app_feedback_admin_update on public.app_feedback for update to authenticated
  using ((select public.is_feedback_admin())) with check ((select public.is_feedback_admin()));

revoke all on table public.app_feedback, public.feedback_admins from anon, public, authenticated;
grant insert (id, kind, body, route, app_version, user_agent, viewport, email) on public.app_feedback to authenticated;
grant select on public.app_feedback to authenticated;              -- rows gated by the admin policy
grant update (status, triage_note, prd_ref, triaged_at) on public.app_feedback to authenticated;
