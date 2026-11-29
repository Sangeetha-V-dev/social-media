-- activity_logs (append-only), notifications, Realtime channel authorization.
begin;
select no_plan();

select tests.create_fixtures();

-- ===========================================================================
-- activity_logs: who may read
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.activity_logs$$), expected, format('activity_logs: select by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:0'),
             ('a_contributor', 'rows:0'), ('a_viewer', 'rows:0')) t (u, expected);

select is(tests.run_as(u, $$insert into public.activity_logs (workspace_id, actor_type, action)
  values (tests.id('ws_a'), 'user', 'post.created')$$), 'error:42501', format('activity_logs: no insert by %s', u))
from unnest(array['a_owner', 'a_admin', 'a_viewer']) u;
select is(tests.run_as('a_owner', $$update public.activity_logs set action = 'x.y'$$), 'error:42501', 'activity_logs: no update by the owner');
select is(tests.run_as('a_owner', $$delete from public.activity_logs$$), 'error:42501', 'activity_logs: no delete by the owner');

-- ===========================================================================
-- activity_logs: immutable for every role, including the secret key
-- ===========================================================================
select is(tests.run_as('service_role', $$insert into public.activity_logs (workspace_id, actor_type, action, metadata)
  values (tests.id('ws_a'), 'system', 'post.published', '{"k": 1}')$$), 'rows:1', 'activity_logs: the server inserts');
select is(tests.run_as_msg('service_role', $$update public.activity_logs set action = 'tampered.entry' where id = tests.id('a_log')$$),
  'error:ACTIVITY_LOGS_IMMUTABLE:update_rejected', 'activity_logs: the server cannot update');
select is(tests.run_as_msg('service_role', $$update public.activity_logs set actor_id = null where id = tests.id('a_log')$$),
  'error:ACTIVITY_LOGS_IMMUTABLE:update_rejected', 'activity_logs: the server cannot blank the actor while the profile exists');
select is(tests.run_as_msg('service_role', $$delete from public.activity_logs where id = tests.id('a_log')$$),
  'error:ACTIVITY_LOGS_IMMUTABLE:delete_rejected', 'activity_logs: the server cannot delete');
select throws_ok($$update public.activity_logs set metadata = '{}' where id = tests.id('a_log')$$,
  'SF001', 'ACTIVITY_LOGS_IMMUTABLE', 'activity_logs: the table owner cannot update either');
select throws_ok($$delete from public.activity_logs where id = tests.id('a_log')$$,
  'SF001', 'ACTIVITY_LOGS_IMMUTABLE', 'activity_logs: the table owner cannot delete either');
select throws_ok($$truncate public.activity_logs$$,
  'SF001', 'ACTIVITY_LOGS_IMMUTABLE', 'activity_logs: truncate is rejected');
select throws_ok(
  $outer$do $do$ begin
      perform set_config('socialflow.activity_log_purge', 'on', true);
      delete from public.activity_logs where id = tests.id('a_log');
    end $do$$outer$,
  'SF001', 'ACTIVITY_LOGS_IMMUTABLE', 'activity_logs: the purge switch alone does not allow deleting recent rows');
select set_config('socialflow.activity_log_purge', 'off', true);

select throws_ok($$insert into public.activity_logs (workspace_id, actor_type, action) values (tests.id('ws_a'), 'robot', 'a.b')$$,
  '23514', null, 'activity_logs: actor_type is restricted');
select throws_ok($$insert into public.activity_logs (workspace_id, actor_type, action) values (tests.id('ws_a'), 'user', 'Not Dotted')$$,
  '23514', null, 'activity_logs: action must be a dotted name');

-- Retention: only rows older than 24 months, only through the purge function.
insert into public.activity_logs (workspace_id, actor_type, action, created_at)
values (tests.id('ws_a'), 'system', 'old.entry', now() - interval '25 months'),
       (tests.id('ws_a'), 'system', 'recent.entry', now() - interval '23 months');
select is(private.purge_activity_logs(), 1::bigint, 'activity_logs: retention purge removes rows older than 24 months');
select is((select count(*) from public.activity_logs where action = 'recent.entry'), 1::bigint,
  'activity_logs: retention purge keeps rows younger than 24 months');
select throws_ok($$delete from public.activity_logs where action = 'recent.entry'$$,
  'SF001', 'ACTIVITY_LOGS_IMMUTABLE', 'activity_logs: the purge switch does not stay on after the purge');

-- What the database itself must still be able to do.
select lives_ok($$delete from auth.users where id = tests.id('b_viewer')$$,
  'deleting a user still works (cascade to profile)');
insert into public.activity_logs (workspace_id, actor_id, actor_type, action)
values (tests.id('ws_b'), tests.id('b_editor'), 'user', 'post.created');
select lives_ok($$delete from auth.users where id = tests.id('b_editor')$$,
  'deleting a user who has audit entries works');
select is(
  (select row(count(*), count(al.actor_id))::text from public.activity_logs al
   where al.workspace_id = tests.id('ws_b') and al.action = 'post.created'),
  row(1, 0)::text, 'activity_logs: the entry of a deleted user is kept with actor_id null');
select lives_ok($$delete from public.workspaces where id = tests.id('ws_b')$$,
  'hard-deleting a workspace removes its audit rows by cascade');
select is((select count(*) from public.activity_logs where workspace_id = tests.id('ws_b')), 0::bigint,
  'activity_logs: rows of a hard-deleted workspace are gone');

-- ===========================================================================
-- notifications
-- ===========================================================================
select is(tests.run_as('a_owner', $$select 1 from public.notifications$$), 'rows:1', 'notifications: a user sees the own rows');
select is(tests.run_as('a_admin', $$select 1 from public.notifications$$), 'rows:0', 'notifications: an admin does not see other users'' rows');
select is(tests.run_as('a_viewer', $$select 1 from public.notifications where id = tests.id('a_notification_owner')$$), 'rows:0',
  'notifications: a team mate cannot read the owner''s notification');

select is(tests.run_as('a_owner', $$update public.notifications set read_at = now() where id = tests.id('a_notification_owner')$$),
  'rows:1', 'notifications: mark the own row read');
select is(tests.run_as('a_owner', $$update public.notifications set read_at = now()$$),
  'rows:1', 'notifications: "mark all read" touches only the own rows');
select is(tests.run_as('a_admin', $$update public.notifications set read_at = now() where id = tests.id('a_notification_owner')$$),
  'rows:0', 'notifications: cannot mark somebody else''s row');
select is(tests.run_as('a_owner', format($$update public.notifications set %s where id = tests.id('a_notification_owner')$$, c)),
  'error:42501', format('notifications: only read_at is writable (%s)', c))
from unnest(array[$$title = 'x'$$, $$body = 'x'$$, $$user_id = tests.id('a_admin')$$, $$action_url = '/x'$$, $$severity = 'error'$$]) c;
select is(tests.run_as('a_owner', $$insert into public.notifications (workspace_id, user_id, type, title)
  values (tests.id('ws_a'), tests.id('a_owner'), 'x', 'x')$$), 'error:42501', 'notifications: no insert with a user session');
select is(tests.run_as('a_owner', $$delete from public.notifications where id = tests.id('a_notification_owner')$$),
  'rows:1', 'notifications: delete the own row');
select is(tests.run_as('a_admin', $$delete from public.notifications where id = tests.id('a_notification_owner')$$),
  'rows:0', 'notifications: cannot delete somebody else''s row');

-- A removed member no longer sees notifications of that workspace.
delete from public.workspace_members where id = tests.id('a_member_viewer');
select is(tests.run_as('a_viewer', $$select 1 from public.notifications$$), 'rows:0',
  'notifications: hidden after the user left the workspace');

-- De-duplication (retry storms produce one notification).
select is(tests.run_as('service_role', $$insert into public.notifications (workspace_id, user_id, type, title, dedupe_key)
  values (tests.id('ws_a'), tests.id('a_owner'), 'post_failed', 'Failed', 'post_failed:1')$$), 'rows:1',
  'notifications: the server inserts');
insert into public.notifications (workspace_id, user_id, type, title, dedupe_key)
values (tests.id('ws_a'), tests.id('a_owner'), 'post_failed', 'Failed', 'post_failed:1');
select throws_ok($$insert into public.notifications (workspace_id, user_id, type, title, dedupe_key)
  values (tests.id('ws_a'), tests.id('a_owner'), 'post_failed', 'Failed again', 'post_failed:1')$$,
  '23505', null, 'notifications: the same dedupe key for the same user is rejected');
select lives_ok($$insert into public.notifications (workspace_id, user_id, type, title, dedupe_key)
  values (tests.id('ws_a'), tests.id('a_owner'), 'post_failed', 'Failed again', 'post_failed:1')
  on conflict (user_id, dedupe_key) do nothing$$,
  'notifications: an upsert on (user_id, dedupe_key) is a no-op for a duplicate');
select is((select count(*) from public.notifications where dedupe_key = 'post_failed:1'), 1::bigint,
  'notifications: one row per dedupe key');
select lives_ok($$insert into public.notifications (workspace_id, user_id, type, title, dedupe_key)
  values (tests.id('ws_a'), tests.id('a_admin'), 'post_failed', 'Failed', 'post_failed:1')$$,
  'notifications: the same dedupe key for another user is fine');
select lives_ok($$insert into public.notifications (workspace_id, user_id, type, title)
  values (tests.id('ws_a'), tests.id('a_owner'), 'info', 'No key 1'), (tests.id('ws_a'), tests.id('a_owner'), 'info', 'No key 2')$$,
  'notifications: rows without a dedupe key never collide');
select throws_ok($$insert into public.notifications (workspace_id, user_id, type, title, action_url)
  values (tests.id('ws_a'), tests.id('a_owner'), 'info', 'x', 'https://evil.example')$$,
  '23514', null, 'notifications: action_url must be a relative path');
select throws_ok($$insert into public.notifications (workspace_id, user_id, type, title, action_url)
  values (tests.id('ws_a'), tests.id('a_owner'), 'info', 'x', '//evil.example')$$,
  '23514', null, 'notifications: action_url cannot be protocol-relative');

-- ===========================================================================
-- Realtime: broadcast trigger and channel authorization
-- ===========================================================================
select is(
  (select count(*) from realtime.messages m
   where m.topic = 'user:' || tests.id('a_admin')::text || ':notifications' and m.event = 'notification.created') > 0,
  true, 'realtime: inserting a notification broadcasts notification.created on the user''s channel');
select is(
  (select bool_and(m.private) from realtime.messages m
   where m.topic = 'user:' || tests.id('a_admin')::text || ':notifications'),
  true, 'realtime: notification broadcasts are private');
select is(
  (select bool_and(not (m.payload ? 'title') and not (m.payload ? 'body') and m.payload ? 'id')
   from realtime.messages m
   where m.topic = 'user:' || tests.id('a_admin')::text || ':notifications'),
  true, 'realtime: the payload carries ids only, no notification text');

select tests.authenticate_as('a_editor');
select is(private.realtime_topic_allowed('user:' || tests.id('a_editor')::text || ':notifications'), true,
  'realtime: a user may join the own notification channel');
select is(private.realtime_topic_allowed('user:' || tests.id('a_owner')::text || ':notifications'), false,
  'realtime: a user may not join somebody else''s notification channel');
select is(private.realtime_topic_allowed('workspace:' || tests.id('ws_a')::text || ':posts'), true,
  'realtime: a member may join the workspace posts channel');
select is(private.realtime_topic_allowed('workspace:' || tests.id('ws_a')::text || ':inbox'), true,
  'realtime: a member may join the workspace inbox channel');
select is(private.realtime_topic_allowed('workspace:' || tests.id('ws_b')::text || ':posts'), false,
  'realtime: a member of A may not join a channel of B');
select is(private.realtime_topic_allowed('workspace:' || tests.id('ws_b')::text || ':inbox'), false,
  'realtime: a member of A may not join the inbox channel of B');
select is(private.realtime_topic_allowed('workspace:' || tests.id('ws_a')::text || ':secrets'), false,
  'realtime: unknown channel names are refused');
select is(private.realtime_topic_allowed('workspace:not-a-uuid:posts'), false, 'realtime: a malformed topic is refused, not an error');
select is(private.realtime_topic_allowed(null), false, 'realtime: a null topic is refused');
select tests.clear_authentication();

select is(
  (select count(*) from pg_policies p where p.schemaname = 'realtime' and p.tablename = 'messages'
     and p.policyname = 'socialflow_realtime_receive' and p.cmd = 'SELECT' and p.roles = '{authenticated}'::name[]),
  1::bigint, 'realtime: realtime.messages has the receive policy for authenticated');
select is(
  (select count(*) from pg_policies p where p.schemaname = 'realtime' and p.tablename = 'messages'
     and p.cmd in ('INSERT', 'ALL')),
  0::bigint, 'realtime: no policy lets a browser broadcast');
select is(
  (select c.relrowsecurity from pg_class c where c.oid = 'realtime.messages'::regclass), true,
  'realtime: RLS is enabled on realtime.messages');

select * from finish();
rollback;
