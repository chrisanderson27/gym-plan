begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_temp;

select plan(16);

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-4000-8000-000000000001', 'feedback-sender@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-000000000002', 'feedback-reader@example.test', 'authenticated', 'authenticated');

with fixture as (
  insert into auth.users (id, aud, role) values (gen_random_uuid(), 'authenticated', 'authenticated')
  returning id
), admin as (
  insert into public.feedback_admins (user_id) select id from fixture returning user_id
)
select set_config('test.feedback_admin', user_id::text, true) from admin;

create function pg_temp.actor(id uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated')::text, true);
end;
$$;

create function pg_temp.affected(sql text) returns int
language plpgsql as $$
declare
  affected_rows int;
begin
  execute sql;
  get diagnostics affected_rows = row_count;
  return affected_rows;
end;
$$;

set local role authenticated;
select pg_temp.actor('00000000-0000-4000-8000-000000000001');
select lives_ok(
  $$insert into public.app_feedback (id, kind, body, route, app_version, user_agent, viewport, email)
    values ('fb1', 'bug', 'Example feedback', '#/', 'dev', 'test', '390x844', 'feedback-sender@example.test')$$,
  'a sender can insert using the granted columns'
);
select is((select count(*) from public.app_feedback), 0::bigint, 'the sender cannot see their own row');
select throws_ok(
  $$insert into public.app_feedback (id, body, user_id) values ('spoof', 'text', auth.uid())$$,
  '42501', null, 'the sender cannot supply user_id'
);
select throws_ok(
  $$insert into public.app_feedback (id, body, status) values ('spoof', 'text', 'accepted')$$,
  '42501', null, 'the sender cannot supply status'
);
select throws_ok(
  $$insert into public.app_feedback (id, body) values ('empty', '   ')$$,
  '23514', null, 'a whitespace-only body is rejected'
);
select throws_ok('select * from public.feedback_admins', '42501', null, 'authenticated cannot read the allowlist');
reset role;

select is(
  (select array[user_id::text, status] from public.app_feedback where id = 'fb1'),
  array['00000000-0000-4000-8000-000000000001', 'open'], 'user_id and status use the defaults'
);
select set_config('test.feedback_count', (select count(*)::text from public.app_feedback), true);

set local role authenticated;
select pg_temp.actor('00000000-0000-4000-8000-000000000002');
select is(pg_temp.affected($$update public.app_feedback set status = 'declined'$$), 0,
  'a non-admin cannot update any rows');

select pg_temp.actor(current_setting('test.feedback_admin')::uuid);
select is((select count(*) from public.app_feedback), current_setting('test.feedback_count')::bigint,
  'an admin can see all rows');
select is(pg_temp.affected(
  $$update public.app_feedback set status = 'accepted', prd_ref = 'prd-9', triaged_at = now() where id = 'fb1'$$
), 1, 'an admin can triage');
select throws_ok(
  $$update public.app_feedback set body = 'x' where id = 'fb1'$$,
  '42501', null, 'an admin cannot change the body'
);
reset role;

select ok(
  not has_table_privilege('anon', relation, 'select,insert,update,delete,truncate,references,trigger')
  and not has_any_column_privilege('anon', relation, 'select,insert,update'),
  'anon has no privileges on ' || relation
) from (values ('public.app_feedback'), ('public.feedback_admins')) as tables(relation);
select ok(not has_table_privilege('authenticated', 'public.feedback_admins', 'select'), 'authenticated lacks the select grant');
select ok(
  not has_function_privilege('anon', 'public.is_feedback_admin()', 'execute')
  and has_function_privilege('authenticated', 'public.is_feedback_admin()', 'execute'),
  'only authenticated clients can call the admin check'
);

delete from auth.users where id = '00000000-0000-4000-8000-000000000001';
select ok(exists(select 1 from public.app_feedback where id = 'fb1' and user_id is null),
  'deleting the sender keeps the feedback and clears its user_id');

select * from finish();
rollback;
