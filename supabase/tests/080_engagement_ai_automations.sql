-- comments, conversations, messages, webhook_events, ai_generations,
-- ai_reply_suggestions, automation_workflows, automation_runs.
begin;
select no_plan();

select tests.create_fixtures();

-- ===========================================================================
-- comments
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.comments$$), 'rows:1', format('comments: %s reads', u))
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor', 'a_viewer']) u;

select is(tests.run_as(u, $$update public.comments set status = 'read', assigned_to = tests.id('a_editor') where id = tests.id('a_comment')$$),
  expected, format('comments: status/assignee update by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:1'),
             ('a_contributor', 'rows:0'), ('a_viewer', 'rows:0')) t (u, expected);
select is(tests.run_as('a_editor', format($$update public.comments set %s where id = tests.id('a_comment')$$, c)),
  'error:42501', format('comments: only status and assigned_to are writable (%s)', c))
from unnest(array[$$body = 'rewritten'$$, $$is_hidden = true$$, $$author_name = 'x'$$, $$sentiment = 'positive'$$,
                  $$replied_by = tests.id('a_editor')$$, $$workspace_id = tests.id('ws_b')$$]) c;
select is(tests.run_as('a_editor', $$insert into public.comments (workspace_id, social_account_id, platform, external_comment_id, external_post_id, direction, body, platform_created_at)
  values (tests.id('ws_a'), tests.id('a_account'), 'facebook', 'c-user', 'p-1', 'outbound', 'reply', now())$$),
  'error:42501', 'comments: no insert with a user session');
select is(tests.run_as('a_owner', $$delete from public.comments$$), 'error:42501', 'comments: no delete with a user session');
select is(tests.run_as('a_editor', $$update public.comments set status = 'on fire' where id = tests.id('a_comment')$$),
  'error:23514', 'comments: status is restricted');

-- De-duplication: the same platform comment is stored once per account.
select throws_ok($$insert into public.comments (workspace_id, social_account_id, platform, external_comment_id, external_post_id, direction, body, platform_created_at)
  values (tests.id('ws_a'), tests.id('a_account'), 'facebook', 'c-1', 'p-1', 'inbound', 'Nice post', now())$$,
  '23505', null, 'comments: a duplicate external comment id is rejected');
select is(tests.run_as('service_role', $$insert into public.comments (workspace_id, social_account_id, platform, external_comment_id, external_post_id, direction, body, platform_created_at)
  values (tests.id('ws_a'), tests.id('a_account'), 'facebook', 'c-1', 'p-1', 'inbound', 'Nice post (edited)', now())
  on conflict (social_account_id, external_comment_id) do update set body = excluded.body$$),
  'rows:1', 'comments: the server upserts on (social_account_id, external_comment_id)');
insert into public.comments (workspace_id, social_account_id, platform, external_comment_id, external_post_id, direction, body, platform_created_at)
values (tests.id('ws_a'), tests.id('a_account'), 'facebook', 'c-1', 'p-1', 'inbound', 'Nice post (edited)', now())
on conflict (social_account_id, external_comment_id) do update set body = excluded.body;
select is(
  (select row(count(*), max(body))::text from public.comments where social_account_id = tests.id('a_account') and external_comment_id = 'c-1'),
  row(1, 'Nice post (edited)')::text, 'comments: a webhook delivered twice leaves one row, updated');
select lives_ok($$insert into public.comments (workspace_id, social_account_id, platform, external_comment_id, external_post_id, direction, body, platform_created_at)
  values (tests.id('ws_a'), tests.id('a_account2'), 'linkedin', 'c-1', 'p-9', 'inbound', 'Same id, other account', now())$$,
  'comments: the same external id on another account is a different comment');
select throws_ok($$insert into public.comments (workspace_id, social_account_id, platform, external_comment_id, external_post_id, direction, body, platform_created_at)
  values (tests.id('ws_a'), tests.id('b_account'), 'facebook', 'c-x', 'p-1', 'inbound', 'x', now())$$,
  '23503', null, 'comments: the account must belong to the same workspace');

-- ===========================================================================
-- conversations / messages
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.conversations$$), 'rows:1', format('conversations: %s reads', u))
from unnest(array['a_owner', 'a_viewer']) u;
select is(tests.run_as(u, $$update public.conversations set status = 'closed', unread_count = 0, assigned_to = tests.id('a_editor') where id = tests.id('a_conversation')$$),
  expected, format('conversations: update by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:1'),
             ('a_contributor', 'rows:0'), ('a_viewer', 'rows:0')) t (u, expected);
select is(tests.run_as('a_editor', format($$update public.conversations set %s where id = tests.id('a_conversation')$$, c)),
  'error:42501', format('conversations: column is server-only (%s)', c))
from unnest(array[$$participant_name = 'x'$$, $$last_message_preview = 'x'$$, $$reply_window_expires_at = now() + interval '1 year'$$,
                  $$last_inbound_at = now()$$, $$external_conversation_id = 'x'$$]) c;
select is(tests.run_as('a_editor', $$insert into public.conversations (workspace_id, social_account_id, platform, external_conversation_id)
  values (tests.id('ws_a'), tests.id('a_account'), 'facebook', 't-user')$$), 'error:42501', 'conversations: no insert with a user session');
select is(tests.run_as('a_owner', $$delete from public.conversations$$), 'error:42501', 'conversations: no delete with a user session');
select throws_ok($$insert into public.conversations (workspace_id, social_account_id, platform, external_conversation_id)
  values (tests.id('ws_a'), tests.id('a_account'), 'facebook', 't-1')$$, '23505', null,
  'conversations: a duplicate external conversation id is rejected');
select lives_ok($$insert into public.conversations (workspace_id, social_account_id, platform, external_conversation_id, participant_name)
  values (tests.id('ws_a'), tests.id('a_account'), 'facebook', 't-1', 'Renamed')
  on conflict (social_account_id, external_conversation_id) do update set participant_name = excluded.participant_name$$,
  'conversations: upsert on (social_account_id, external_conversation_id)');
select is((select count(*) from public.conversations where social_account_id = tests.id('a_account')), 1::bigint,
  'conversations: still one thread after the upsert');

select is(tests.run_as(u, $$select 1 from public.messages$$), 'rows:1', format('messages: %s reads', u))
from unnest(array['a_owner', 'a_viewer']) u;
select is(tests.run_as('a_editor', $$insert into public.messages (workspace_id, conversation_id, direction, sender_type, body, status)
  values (tests.id('ws_a'), tests.id('a_conversation'), 'outbound', 'member', 'hi', 'queued')$$),
  'error:42501', 'messages: no insert with a user session (send goes through the server)');
select is(tests.run_as('a_editor', $$update public.messages set body = 'x'$$), 'error:42501', 'messages: no update with a user session');
select is(tests.run_as('a_owner', $$delete from public.messages$$), 'error:42501', 'messages: no delete with a user session');
select throws_ok($$insert into public.messages (workspace_id, conversation_id, external_message_id, direction, sender_type, body, status)
  values (tests.id('ws_a'), tests.id('a_conversation'), 'm-1', 'inbound', 'contact', 'Hello', 'received')$$,
  '23505', null, 'messages: a duplicate external message id is rejected');
select lives_ok($$insert into public.messages (workspace_id, conversation_id, external_message_id, direction, sender_type, body, status)
  values (tests.id('ws_a'), tests.id('a_conversation'), 'm-1', 'inbound', 'contact', 'Hello', 'received')
  on conflict (conversation_id, external_message_id) do nothing$$,
  'messages: upsert on (conversation_id, external_message_id) skips a duplicate');
select is((select count(*) from public.messages where conversation_id = tests.id('a_conversation')), 1::bigint,
  'messages: a webhook delivered twice leaves one message');
select lives_ok($$insert into public.messages (workspace_id, conversation_id, direction, sender_type, body, status)
  values (tests.id('ws_a'), tests.id('a_conversation'), 'outbound', 'member', 'one', 'queued'),
         (tests.id('ws_a'), tests.id('a_conversation'), 'outbound', 'member', 'two', 'queued')$$,
  'messages: outbound messages without an external id yet do not collide');
select throws_ok($$insert into public.messages (workspace_id, conversation_id, direction, sender_type, body, status)
  values (tests.id('ws_a'), tests.id('b_conversation'), 'outbound', 'member', 'x', 'queued')$$,
  '23503', null, 'messages: the conversation must belong to the same workspace');

-- Realtime inbox broadcasts
select is(
  (select string_agg(distinct m.event, ',' order by m.event) from realtime.messages m
   where m.topic = 'workspace:' || tests.id('ws_a')::text || ':inbox'),
  'comment.created,conversation.updated,message.created', 'realtime: comments, conversations and messages broadcast on the inbox channel');
select is(
  (select bool_and(m.private and not (m.payload ? 'body')) from realtime.messages m
   where m.topic = 'workspace:' || tests.id('ws_a')::text || ':inbox'),
  true, 'realtime: inbox broadcasts are private and carry no message text');

-- ===========================================================================
-- webhook_events (server-only, de-duplication)
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.webhook_events$$), 'error:42501', format('webhook_events: %s cannot read', u))
from unnest(array['a_owner', 'a_viewer', 'anon']) u;
select throws_ok($$insert into public.webhook_events (platform, dedupe_key, payload) values ('facebook', 'event-a', '{}')$$,
  '23505', null, 'webhook_events: the same event id is stored once per platform');
select is(tests.run_as('service_role', $$insert into public.webhook_events (platform, dedupe_key, payload) values ('facebook', 'event-a', '{}')
  on conflict (platform, dedupe_key) do nothing$$), 'rows:0', 'webhook_events: a duplicate delivery inserts nothing');
select is(tests.run_as('service_role', $$insert into public.webhook_events (platform, dedupe_key, payload) values ('facebook', 'event-new', '{}')
  on conflict (platform, dedupe_key) do nothing$$), 'rows:1', 'webhook_events: a new event is stored');
select lives_ok($$insert into public.webhook_events (platform, dedupe_key, payload) values ('telegram', 'event-a', '{}')$$,
  'webhook_events: the same key on another platform is another event');

-- ===========================================================================
-- ai_generations
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.ai_generations$$), 'rows:1', format('ai_generations: %s reads', u))
from unnest(array['a_owner', 'a_viewer']) u;
select is(tests.run_as('a_editor', $$insert into public.ai_generations (workspace_id, user_id, kind, provider, model, prompt_version, input, status)
  values (tests.id('ws_a'), tests.id('a_editor'), 'caption', 'p', 'm', 'v1', '{}', 'succeeded')$$),
  'error:42501', 'ai_generations: no insert with a user session');
select is(tests.run_as('a_owner', $$update public.ai_generations set credits_used = 0$$), 'error:42501', 'ai_generations: no update');
select is(tests.run_as('a_owner', $$delete from public.ai_generations$$), 'error:42501', 'ai_generations: no delete');
select is(tests.run_as('a_editor', $$insert into public.posts (workspace_id, author_id, content, source, ai_generation_id)
  values (tests.id('ws_a'), tests.id('a_editor'), 'x', 'ai', tests.id('b_generation'))$$),
  'error:23503', 'posts: cannot point at an AI generation of another workspace');
select is(tests.run_as('a_editor', $$insert into public.posts (workspace_id, author_id, content, source, ai_generation_id)
  values (tests.id('ws_a'), tests.id('a_editor'), 'x', 'ai', tests.id('a_generation'))$$),
  'rows:1', 'posts: may point at an AI generation of the own workspace');

-- ===========================================================================
-- ai_reply_suggestions (human approval queue)
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.ai_reply_suggestions$$), 'rows:1', format('ai_reply_suggestions: %s reads', u))
from unnest(array['a_owner', 'a_viewer']) u;
select is(tests.run_as(u, $$update public.ai_reply_suggestions set status = 'approved', final_text = 'Thanks a lot!' where id = tests.id('a_suggestion')$$),
  expected, format('ai_reply_suggestions: approve by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:1'),
             ('a_contributor', 'rows:0'), ('a_viewer', 'rows:0')) t (u, expected);
select is(tests.run_as('a_editor', $$update public.ai_reply_suggestions set status = 'rejected' where id = tests.id('a_suggestion')$$),
  'rows:1', 'ai_reply_suggestions: an editor rejects');
select is(tests.run_as('a_editor', format($$update public.ai_reply_suggestions set status = %L where id = tests.id('a_suggestion')$$, s)),
  'error:42501', format('ai_reply_suggestions: a user cannot set status %s', s))
from unnest(array['sent', 'failed', 'expired']) s;
select is(tests.run_as('a_editor', format($$update public.ai_reply_suggestions set %s where id = tests.id('a_suggestion')$$, c)),
  'error:42501', format('ai_reply_suggestions: column is server-only (%s)', c))
from unnest(array[$$suggested_text = 'x'$$, $$sent_at = now()$$, $$reviewed_by = tests.id('a_owner')$$, $$comment_id = null$$]) c;
select is(tests.run_as('a_editor', $$insert into public.ai_reply_suggestions (workspace_id, target_type, comment_id, suggested_text)
  values (tests.id('ws_a'), 'comment', tests.id('a_comment'), 'x')$$), 'error:42501', 'ai_reply_suggestions: no insert with a user session');
select is(tests.run_as('a_owner', $$delete from public.ai_reply_suggestions$$), 'error:42501', 'ai_reply_suggestions: no delete');

select is(tests.exec_as('a_editor', $$update public.ai_reply_suggestions set status = 'approved', final_text = 'Thanks a lot!' where id = tests.id('a_suggestion')$$),
  'rows:1', 'ai_reply_suggestions: approve (kept)');
select is(
  (select row(s.status, s.final_text, s.reviewed_by, s.reviewed_at is not null)::text from public.ai_reply_suggestions s where s.id = tests.id('a_suggestion')),
  row('approved', 'Thanks a lot!', tests.id('a_editor'), true)::text, 'ai_reply_suggestions: the review records who approved and the final text');
select is(tests.run_as('a_admin', $$update public.ai_reply_suggestions set status = 'rejected' where id = tests.id('a_suggestion')$$),
  'error:42501', 'ai_reply_suggestions: a reviewed suggestion cannot be reviewed again');
select is(tests.run_as('service_role', $$update public.ai_reply_suggestions set status = 'sent', sent_at = now() where id = tests.id('a_suggestion')$$),
  'rows:1', 'ai_reply_suggestions: the server marks it sent after the adapter call');

select throws_ok($$insert into public.ai_reply_suggestions (workspace_id, target_type, suggested_text) values (tests.id('ws_a'), 'comment', 'x')$$,
  '23514', null, 'ai_reply_suggestions: a target is required');
select throws_ok($$insert into public.ai_reply_suggestions (workspace_id, target_type, comment_id, conversation_id, suggested_text)
  values (tests.id('ws_a'), 'comment', tests.id('a_comment'), tests.id('a_conversation'), 'x')$$,
  '23514', null, 'ai_reply_suggestions: exactly one target');
select throws_ok($$insert into public.ai_reply_suggestions (workspace_id, target_type, comment_id, suggested_text)
  values (tests.id('ws_a'), 'message', tests.id('a_comment'), 'x')$$,
  '23514', null, 'ai_reply_suggestions: the target must match target_type');
select is((select status from public.ai_reply_suggestions where id = tests.id('b_suggestion')), 'pending_approval',
  'ai_reply_suggestions: a new suggestion waits for approval by default');

-- ===========================================================================
-- automation_workflows
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.automation_workflows$$), 'rows:1', format('automation_workflows: %s reads', u))
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor', 'a_viewer']) u;
select is(tests.run_as(u, format($$insert into public.automation_workflows (workspace_id, name, trigger_type, created_by)
  values (tests.id('ws_a'), 'New', 'schedule', tests.id(%L))$$, u)),
  expected, format('automation_workflows: insert by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'error:42501'),
             ('a_contributor', 'error:42501'), ('a_viewer', 'error:42501')) t (u, expected);
select is(tests.run_as(u, $$update public.automation_workflows set name = 'Renamed', status = 'paused' where id = tests.id('a_workflow')$$),
  expected, format('automation_workflows: update by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:0'),
             ('a_contributor', 'rows:0'), ('a_viewer', 'rows:0')) t (u, expected);
select is(tests.run_as(u, $$delete from public.automation_workflows where id = tests.id('a_workflow')$$),
  expected, format('automation_workflows: delete by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:0'),
             ('a_contributor', 'rows:0'), ('a_viewer', 'rows:0')) t (u, expected);

-- Approval rule
select is(tests.run_as('a_admin', $$update public.automation_workflows set actions = '[{"type": "send_reply"}]'::jsonb where id = tests.id('a_workflow')$$),
  'rows:1', 'approval rule: a workflow may send replies while approval is required');
select is(tests.run_as('a_admin', $$update public.automation_workflows set requires_approval = false where id = tests.id('a_workflow')$$),
  'rows:1', 'approval rule: approval may be switched off for a workflow that sends nothing');
select is(tests.run_as('a_admin', format($$update public.automation_workflows set requires_approval = false, actions = %L::jsonb where id = tests.id('a_workflow')$$,
    format('[{"type": "create_notification"}, {"type": "%s"}]', a))),
  'error:23514', format('approval rule: %s without approval is rejected', a))
from unnest(array['send_reply', 'send_message', 'send_template_reply']) a;
select is(tests.run_as('a_admin', $$insert into public.automation_workflows (workspace_id, name, trigger_type, created_by, requires_approval, actions)
  values (tests.id('ws_a'), 'Auto', 'comment_received', tests.id('a_admin'), false, '[{"type": "send_message"}]'::jsonb)$$),
  'error:23514', 'approval rule: also enforced on insert');
select is(tests.run_as('a_admin', $$update public.automation_workflows set auto_send_enabled = true, auto_send_daily_cap = 10, auto_send_enabled_at = now()
  where id = tests.id('a_workflow')$$), 'error:42501', 'approval rule: auto-send cannot be switched on by a plain update');
select is(tests.run_as('service_role', $$update public.automation_workflows set requires_approval = false, actions = '[{"type": "send_reply"}]'::jsonb
  where id = tests.id('a_workflow')$$), 'error:23514', 'approval rule: holds for the server too');

-- Audited auto-send opt-in
select is(tests.run_as_msg(u, $$select public.enable_workflow_auto_send(tests.id('a_workflow'), 25)$$),
  expected, format('enable_workflow_auto_send: by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'),
             ('a_editor', 'error:FORBIDDEN:role_not_allowed'),
             ('a_viewer', 'error:FORBIDDEN:role_not_allowed')) t (u, expected);
select is(tests.run_as_msg('a_admin', $$select public.enable_workflow_auto_send(tests.id('a_workflow'), 0)$$),
  'error:VALIDATION:daily_cap_range', 'enable_workflow_auto_send: a daily cap is required');
select is(tests.run_as_msg('a_admin', $$select public.enable_workflow_auto_send(gen_random_uuid(), 10)$$),
  'error:NOT_FOUND:workflow_not_found', 'enable_workflow_auto_send: unknown workflow');
select is(tests.exec_as('a_admin', $$select public.enable_workflow_auto_send(tests.id('a_workflow'), 25)$$), 'rows:1',
  'enable_workflow_auto_send: happy path');
select is(
  (select row(aw.auto_send_enabled, aw.auto_send_daily_cap, aw.auto_send_enabled_by, aw.auto_send_enabled_at is not null, aw.requires_approval)::text
   from public.automation_workflows aw where aw.id = tests.id('a_workflow')),
  row(true, 25, tests.id('a_admin'), true, false)::text, 'enable_workflow_auto_send: records who, when and the cap');
select is(
  (select row(al.actor_id, al.entity_id, al.metadata ->> 'daily_cap')::text from public.activity_logs al
   where al.workspace_id = tests.id('ws_a') and al.action = 'automation.auto_send_enabled'),
  row(tests.id('a_admin'), tests.id('a_workflow'), '25')::text, 'enable_workflow_auto_send: writes the audit log');
select is(tests.run_as('a_admin', $$update public.automation_workflows set actions = '[{"type": "send_reply"}]'::jsonb where id = tests.id('a_workflow')$$),
  'rows:1', 'approval rule: with the opt-in, a sending workflow may run without approval');
select is(tests.exec_as('a_admin', $$select public.disable_workflow_auto_send(tests.id('a_workflow'))$$), 'rows:1', 'disable_workflow_auto_send: happy path');
select is(
  (select row(aw.auto_send_enabled, aw.auto_send_daily_cap, aw.requires_approval)::text from public.automation_workflows aw where aw.id = tests.id('a_workflow')),
  row(false, null::integer, true)::text, 'disable_workflow_auto_send: approval is required again');
select is(
  (select count(*) from public.activity_logs al where al.workspace_id = tests.id('ws_a') and al.action = 'automation.auto_send_disabled'),
  1::bigint, 'disable_workflow_auto_send: writes the audit log');

-- ===========================================================================
-- automation_runs
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.automation_runs$$), 'rows:1', format('automation_runs: %s reads', u))
from unnest(array['a_owner', 'a_viewer']) u;
select is(tests.run_as('a_admin', $$insert into public.automation_runs (workspace_id, workflow_id, dedupe_key, trigger_event)
  values (tests.id('ws_a'), tests.id('a_workflow'), 'manual:1', '{}')$$), 'error:42501', 'automation_runs: no insert with a user session');
select is(tests.run_as('a_admin', $$update public.automation_runs set status = 'succeeded'$$), 'error:42501', 'automation_runs: no update');
select is(tests.run_as('a_admin', $$delete from public.automation_runs$$), 'error:42501', 'automation_runs: no delete');

-- Dedupe key: the same event never runs a workflow twice.
select throws_ok(format($$insert into public.automation_runs (workspace_id, workflow_id, dedupe_key, trigger_event)
  values (tests.id('ws_a'), tests.id('a_workflow'), %L, '{}')$$, 'comment:' || tests.id('a_comment')::text),
  '23505', null, 'automation_runs: the same event for the same workflow is rejected');
select is(tests.run_as('service_role', format($$insert into public.automation_runs (workspace_id, workflow_id, dedupe_key, trigger_event)
  values (tests.id('ws_a'), tests.id('a_workflow'), %L, '{}') on conflict (workflow_id, dedupe_key) do nothing$$, 'comment:' || tests.id('a_comment')::text)),
  'rows:0', 'automation_runs: enqueueing the same event again inserts nothing');
insert into public.automation_workflows (id, workspace_id, name, trigger_type, status)
values (tests.remember('a_workflow2', gen_random_uuid()), tests.id('ws_a'), 'Second workflow', 'comment_received', 'paused');
select lives_ok(format($$insert into public.automation_runs (workspace_id, workflow_id, dedupe_key, trigger_event)
  values (tests.id('ws_a'), tests.id('a_workflow2'), %L, '{}')$$, 'comment:' || tests.id('a_comment')::text),
  'automation_runs: the same event may run another workflow');
select throws_ok($$insert into public.automation_runs (workspace_id, workflow_id, dedupe_key, trigger_event)
  values (tests.id('ws_a'), tests.id('b_workflow'), 'comment:x', '{}')$$,
  '23503', null, 'automation_runs: the workflow must belong to the same workspace');

-- claim_automation_runs
select is(tests.run_as_msg('a_owner', $$select * from public.claim_automation_runs(10, 'w')$$) like 'error:permission denied%',
  true, 'claim_automation_runs: not callable with a user session');
create temporary table run_claim_1 on commit drop as select * from public.claim_automation_runs(1, 'runner-1');
create temporary table run_claim_2 on commit drop as select * from public.claim_automation_runs(10, 'runner-2');
create temporary table run_claim_3 on commit drop as select * from public.claim_automation_runs(10, 'runner-3');
select is((select count(*) from run_claim_1), 1::bigint, 'claim_automation_runs: batch size respected');
select is((select count(*) from run_claim_2), 1::bigint, 'claim_automation_runs: the second worker gets the other queued run');
select is((select count(*) from run_claim_1 c1 join run_claim_2 c2 on c2.id = c1.id), 0::bigint, 'claim_automation_runs: no run is handed out twice');
select is((select count(*) from run_claim_3), 0::bigint,
  'claim_automation_runs: running runs are not handed out again and runs of a paused workflow are skipped');
select is(
  (select row(c.status, c.locked_by, c.started_at is not null)::text from run_claim_1 c),
  row('running', 'runner-1', true)::text, 'claim_automation_runs: the run is running and marked with the worker');
select is(
  (select status from public.automation_runs where workflow_id = tests.id('a_workflow2')), 'queued',
  'claim_automation_runs: the run of the paused workflow stays queued');

-- finish_automation_run and the failure counter
select is(public.finish_automation_run(tests.id('a_run'), 'waiting_approval', '[{"step": 1, "ok": true}]'::jsonb, null), 'active',
  'finish_automation_run: a run can stop in waiting_approval');
select is(
  (select row(ar.status, ar.finished_at, jsonb_array_length(ar.steps))::text from public.automation_runs ar where ar.id = tests.id('a_run')),
  row('waiting_approval', null::timestamptz, 1)::text, 'finish_automation_run: waiting_approval is not finished yet');
select is(public.finish_automation_run(tests.id('a_run'), 'succeeded', null, null), 'active', 'finish_automation_run: later it succeeds');
select throws_ok($$select public.finish_automation_run(tests.id('a_run'), 'failed', null, 'x')$$, 'SF409', 'CONFLICT',
  'finish_automation_run: a finished run cannot be finished again');
select throws_ok($$select public.finish_automation_run(tests.id('a_run'), 'queued', null, null)$$, '22023', 'VALIDATION',
  'finish_automation_run: unknown status');

insert into public.automation_runs (workspace_id, workflow_id, dedupe_key, trigger_event, status)
select tests.id('ws_a'), tests.id('a_workflow'), 'fail:' || g, '{}'::jsonb, 'running' from generate_series(1, 5) g;
select is(
  (select string_agg(q.workflow_status, ',' order by q.workflow_status)
   from (
     select public.finish_automation_run(ar.id, 'failed', null, 'boom') as workflow_status
     from public.automation_runs ar
     where ar.workflow_id = tests.id('a_workflow') and ar.dedupe_key like 'fail:%'
     offset 0
   ) q),
  'active,active,active,active,error', 'finish_automation_run: five failures in a row move the workflow to error');
select is(
  (select row(aw.status, aw.consecutive_failures, aw.last_run_at is not null)::text from public.automation_workflows aw where aw.id = tests.id('a_workflow')),
  row('error', 5, true)::text, 'finish_automation_run: the failure counter is kept on the workflow');

select * from finish();
rollback;
