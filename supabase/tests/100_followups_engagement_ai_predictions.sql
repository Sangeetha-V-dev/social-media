-- Migration 17 (followups), part 1: conversation uniqueness, ensure_conversation,
-- ingest_message, the comment / conversation update guard, sync bookkeeping and
-- webhook retry columns, consume_ai_credits, ai_generations facts,
-- promote_prediction_model.
begin;
select no_plan();

select tests.create_fixtures();

-- ===========================================================================
-- Schema
-- ===========================================================================
select has_column('public', 'social_accounts', 'engagement_synced_at', 'social_accounts.engagement_synced_at exists');
select has_column('public', 'social_accounts', 'engagement_sync_attempted_at', 'social_accounts.engagement_sync_attempted_at exists');
select col_is_null('public', 'social_accounts', 'engagement_synced_at', 'engagement_synced_at is nullable (expand only)');
select col_is_null('public', 'social_accounts', 'engagement_sync_attempted_at', 'engagement_sync_attempted_at is nullable (expand only)');
select col_not_null('public', 'webhook_events', 'attempts', 'webhook_events.attempts is not null');
select col_default_is('public', 'webhook_events', 'attempts', '0', 'webhook_events.attempts defaults to 0');
select col_is_null('public', 'webhook_events', 'next_attempt_at', 'webhook_events.next_attempt_at is nullable');
select is((select attempts from public.webhook_events where id = tests.id('a_webhook_event')), 0,
  'webhook_events: a row stored without the new columns starts at 0 attempts');
select throws_ok($$update public.webhook_events set attempts = -1 where id = tests.id('a_webhook_event')$$, '23514', null,
  'webhook_events: attempts cannot be negative');
select col_is_null('public', 'ai_generations', 'latency_ms', 'ai_generations.latency_ms is nullable');
select col_is_null('public', 'ai_generations', 'finish_reason', 'ai_generations.finish_reason is nullable');
select col_is_null('public', 'ai_generations', 'provider_request_id', 'ai_generations.provider_request_id is nullable');
select col_not_null('public', 'ai_generations', 'repaired', 'ai_generations.repaired is not null');
select col_default_is('public', 'ai_generations', 'repaired', 'false', 'ai_generations.repaired defaults to false');
select is((select repaired from public.ai_generations where id = tests.id('a_generation')), false,
  'ai_generations: a row written by the current code is "not repaired"');
select throws_ok($$update public.ai_generations set finish_reason = 'exploded' where id = tests.id('a_generation')$$, '23514', null,
  'ai_generations: finish_reason is restricted');
select throws_ok($$update public.ai_generations set latency_ms = -1 where id = tests.id('a_generation')$$, '23514', null,
  'ai_generations: latency_ms cannot be negative');
select lives_ok($$update public.ai_generations set latency_ms = 812, finish_reason = 'stop', provider_request_id = 'req_1', repaired = true
  where id = tests.id('a_generation')$$, 'ai_generations: the server stores the provider facts');
select is(tests.run_as('a_owner', $$update public.ai_generations set repaired = true$$), 'error:42501',
  'ai_generations: the new columns are not writable with a user session');
select is(tests.run_as('a_owner', $$update public.social_accounts set engagement_synced_at = now() where id = tests.id('a_account')$$),
  'error:42501', 'social_accounts: the sync columns are not writable with a user session');

select has_index('public', 'conversations', 'conversations_account_participant_key', 'conversations: participant uniqueness index exists');
select has_index('public', 'comments', 'comments_account_post_created_idx', 'comments: (account, post, created) index exists');
select has_index('public', 'comments', 'comments_workspace_inbox_idx', 'comments: partial inbox index exists');
select has_index('public', 'messages', 'messages_conversation_platform_created_idx', 'messages: thread index exists');
select has_index('public', 'conversations', 'conversations_account_last_message_idx', 'conversations: (account, last message) index exists');
select has_index('public', 'conversations', 'conversations_workspace_unread_idx', 'conversations: partial unread index exists');
select has_index('public', 'social_accounts', 'social_accounts_engagement_attempt_idx', 'social_accounts: sync attempt index exists');

-- Service-role wrappers: executable with the secret key only.
select is(
  (select coalesce(string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text), '')
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('ensure_conversation', 'ingest_message', 'promote_prediction_model', 'consume_ai_credits')
     and (has_function_privilege('authenticated', p.oid, 'execute')
          or has_function_privilege('anon', p.oid, 'execute')
          or not has_function_privilege('service_role', p.oid, 'execute'))),
  '', 'the four new worker wrappers are executable by service_role only');
select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('ensure_conversation', 'ingest_message', 'promote_prediction_model', 'consume_ai_credits')),
  4::bigint, 'the four new worker wrappers exist');
select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'private'
     and p.proname in ('ensure_conversation', 'ingest_message', 'promote_prediction_model', 'consume_ai_credits',
                       'engagement_guard_user_update')
     and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
  0::bigint, 'the private functions behind them are closed to browsers');

-- ===========================================================================
-- conversations: one row per participant and account
-- ===========================================================================
update public.conversations set participant_external_id = 'person-1' where id = tests.id('a_conversation');
update public.conversations set participant_external_id = 'person-1' where id = tests.id('b_conversation');

select throws_ok($$insert into public.conversations (workspace_id, social_account_id, platform, external_conversation_id, participant_external_id)
  values (tests.id('ws_a'), tests.id('a_account'), 'facebook', 'participant:person-1', 'person-1')$$,
  '23505', null, 'conversations: a second row for the same participant on the same account is rejected');
select lives_ok($$insert into public.conversations (workspace_id, social_account_id, platform, external_conversation_id, participant_external_id)
  values (tests.id('ws_a'), tests.id('a_account2'), 'linkedin', 't-other-account', 'person-1')$$,
  'conversations: the same participant on another account is another conversation');
select lives_ok($$insert into public.conversations (workspace_id, social_account_id, platform, external_conversation_id)
  values (tests.id('ws_a'), tests.id('a_account'), 'facebook', 't-anon-1'),
         (tests.id('ws_a'), tests.id('a_account'), 'facebook', 't-anon-2')$$,
  'conversations: rows without a participant id do not collide');
select is(
  (select count(*) from public.conversations
   where social_account_id = tests.id('b_account') and participant_external_id = 'person-1'),
  1::bigint, 'conversations: the same participant id in another workspace is unaffected');

-- ===========================================================================
-- ensure_conversation
-- ===========================================================================
select is(tests.run_as(u, $$select * from public.ensure_conversation(tests.id('ws_a'), tests.id('a_account'), null, 'person-9')$$),
  'error:42501', format('ensure_conversation: %s cannot call it', u))
from unnest(array['a_owner', 'a_editor', 'a_viewer', 'outsider', 'anon']) u;

select is(tests.run_as('service_role', $$select * from public.ensure_conversation(tests.id('ws_a'), tests.id('a_account'), null, 'person-9')$$),
  'rows:1', 'ensure_conversation: the server can call it');

-- First seen through a webhook: only the person is known.
select is(
  (select created from public.ensure_conversation(tests.id('ws_a'), tests.id('a_account'), null, 'person-9')),
  true, 'ensure_conversation: creates the conversation the first time');
select tests.remember('a_conv9', (select id from public.conversations
  where social_account_id = tests.id('a_account') and participant_external_id = 'person-9'));
select is(
  (select row(workspace_id, platform, external_conversation_id, status, unread_count)::text
   from public.conversations where id = tests.id('a_conv9')),
  row(tests.id('ws_a'), 'facebook', 'participant:person-9', 'open', 0)::text,
  'ensure_conversation: a webhook conversation gets the synthetic thread id and the account''s platform');

select is(
  (select row(conversation_id, created)::text
   from public.ensure_conversation(tests.id('ws_a'), tests.id('a_account'), null, 'person-9')),
  row(tests.id('a_conv9'), false)::text, 'ensure_conversation: the second call returns the same row, not created');
select is(
  (select count(*) from public.conversations
   where social_account_id = tests.id('a_account') and participant_external_id = 'person-9'),
  1::bigint, 'ensure_conversation: still one conversation for that person');

-- The sync job learns the real thread id and the name.
select is(
  (select row(conversation_id, created)::text
   from public.ensure_conversation(tests.id('ws_a'), tests.id('a_account'), 't-real-9', 'person-9', 'Nine', 'https://example.test/9.png')),
  row(tests.id('a_conv9'), false)::text, 'ensure_conversation: the sync path finds the webhook row by the participant');
select is(
  (select row(external_conversation_id, participant_name, participant_avatar_url)::text
   from public.conversations where id = tests.id('a_conv9')),
  row('t-real-9', 'Nine', 'https://example.test/9.png')::text,
  'ensure_conversation: the synthetic thread id is upgraded to the real one, name and avatar are stored');

-- Later webhooks (no thread id) and syncs both land on that row.
select is(
  (select conversation_id from public.ensure_conversation(tests.id('ws_a'), tests.id('a_account'), null, 'person-9')),
  tests.id('a_conv9'), 'ensure_conversation: a later webhook finds the upgraded row');
select is(
  (select conversation_id from public.ensure_conversation(tests.id('ws_a'), tests.id('a_account'), 't-real-9', null)),
  tests.id('a_conv9'), 'ensure_conversation: found by the thread id alone');
select is(
  (select row(external_conversation_id, participant_name)::text from public.conversations where id = tests.id('a_conv9')),
  row('t-real-9', 'Nine')::text, 'ensure_conversation: a call without a name keeps the real id and the stored name');

-- A real id is never replaced by another one.
select is(
  (select conversation_id from public.ensure_conversation(tests.id('ws_a'), tests.id('a_account'), 't-different', 'person-9')),
  tests.id('a_conv9'), 'ensure_conversation: an unknown thread id of a known person resolves to the person''s row');
select is(
  (select external_conversation_id from public.conversations where id = tests.id('a_conv9')),
  't-real-9', 'ensure_conversation: a real thread id is not overwritten');

-- A row known only by its thread id learns the participant.
select is(
  (select row(conversation_id, created)::text
   from public.ensure_conversation(tests.id('ws_a'), tests.id('a_account'), 't-anon-1', 'person-anon')),
  row((select id from public.conversations where social_account_id = tests.id('a_account') and external_conversation_id = 't-anon-1'), false)::text,
  'ensure_conversation: found by thread id');
select is(
  (select participant_external_id from public.conversations
   where social_account_id = tests.id('a_account') and external_conversation_id = 't-anon-1'),
  'person-anon', 'ensure_conversation: fills in a missing participant id');

-- Created directly with a real thread id.
select is(
  (select created from public.ensure_conversation(tests.id('ws_a'), tests.id('a_account'), 't-fresh', 'person-fresh', 'Fresh')),
  true, 'ensure_conversation: creates a conversation from the sync path');
select is(
  (select row(external_conversation_id, participant_external_id, participant_name)::text
   from public.conversations where social_account_id = tests.id('a_account') and external_conversation_id = 't-fresh'),
  row('t-fresh', 'person-fresh', 'Fresh')::text, 'ensure_conversation: stores thread id, participant and name');

-- Failure paths.
select is(tests.run_as_msg('service_role', $$select * from public.ensure_conversation(tests.id('ws_a'), tests.id('b_account'), null, 'person-x')$$),
  'error:NOT_FOUND:social_account_not_found', 'ensure_conversation: an account of another workspace is refused');
select is(tests.run_as_msg('service_role', $$select * from public.ensure_conversation(tests.id('ws_a'), gen_random_uuid(), null, 'person-x')$$),
  'error:NOT_FOUND:social_account_not_found', 'ensure_conversation: an unknown account is refused');
select is(tests.run_as_msg('service_role', $$select * from public.ensure_conversation(tests.id('ws_a'), tests.id('a_account'), ' ', null)$$),
  'error:VALIDATION:conversation_key_missing', 'ensure_conversation: needs a thread id or a participant id');
select is(
  (select count(*) from public.conversations where workspace_id = tests.id('ws_b')),
  1::bigint, 'ensure_conversation: nothing was written to the other workspace');

-- ===========================================================================
-- ingest_message
-- ===========================================================================
select is(tests.run_as(u, $$select * from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-user', 'inbound', 'text', now(), 'x', 'x', '[]')$$),
  'error:42501', format('ingest_message: %s cannot call it', u))
from unnest(array['a_owner', 'a_editor', 'a_viewer', 'outsider', 'anon']) u;

-- First inbound message.
select is(
  (select inserted from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-1', 'inbound', 'text', '2026-11-20 10:00:00+00', 'First', 'First', '[]'::jsonb, '2026-11-21 10:00:00+00')),
  true, 'ingest_message: stores a new message');
select is(
  (select row(direction, sender_type, status, sent_by, body, workspace_id)::text
   from public.messages where conversation_id = tests.id('a_conv9') and external_message_id = 'm-1'),
  row('inbound', 'contact', 'received', null::uuid, 'First', tests.id('ws_a'))::text,
  'ingest_message: an inbound message is a received message of the contact');
select is(
  (select row(unread_count, last_message_at, last_message_preview, last_inbound_at, reply_window_expires_at)::text
   from public.conversations where id = tests.id('a_conv9')),
  row(1, '2026-11-20 10:00:00+00'::timestamptz, 'First', '2026-11-20 10:00:00+00'::timestamptz, '2026-11-21 10:00:00+00'::timestamptz)::text,
  'ingest_message: the first inbound message sets the summary and counts as unread');

-- Idempotency: the same delivery again.
select is(
  (select row(message_id, inserted)::text
   from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-1', 'inbound', 'text', '2026-11-20 10:00:00+00', 'First (redelivered)', 'First (redelivered)', '[]'::jsonb, '2026-11-25 10:00:00+00')),
  row((select id from public.messages where conversation_id = tests.id('a_conv9') and external_message_id = 'm-1'), false)::text,
  'ingest_message: a repeated delivery returns the stored message, not inserted');
select is((select count(*) from public.messages where conversation_id = tests.id('a_conv9')), 1::bigint,
  'ingest_message: a repeated delivery leaves one message');
select is(
  (select row(unread_count, last_message_preview, reply_window_expires_at)::text from public.conversations where id = tests.id('a_conv9')),
  row(1, 'First', '2026-11-21 10:00:00+00'::timestamptz)::text,
  'ingest_message: a repeated delivery does not count twice and changes no summary column');

-- A newer inbound message advances everything.
select is(
  (select inserted from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-3', 'inbound', 'text', '2026-11-20 12:00:00+00', 'Third', 'Third', '[]'::jsonb, '2026-11-21 12:00:00+00')),
  true, 'ingest_message: stores the newer message');
select is(
  (select row(unread_count, last_message_at, last_message_preview, last_inbound_at, reply_window_expires_at)::text
   from public.conversations where id = tests.id('a_conv9')),
  row(2, '2026-11-20 12:00:00+00'::timestamptz, 'Third', '2026-11-20 12:00:00+00'::timestamptz, '2026-11-21 12:00:00+00'::timestamptz)::text,
  'ingest_message: a newer inbound message increments unread and moves the preview and the reply window');

-- An older message that arrives late is history: the preview never moves backwards.
select is(
  (select inserted from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-2', 'inbound', 'image', '2026-11-20 11:00:00+00', '[Image]', null, '[{"type": "image", "url": null}]'::jsonb, '2026-11-21 11:00:00+00')),
  true, 'ingest_message: stores the late, older message');
select is(
  (select row(unread_count, last_message_at, last_message_preview, last_inbound_at, reply_window_expires_at)::text
   from public.conversations where id = tests.id('a_conv9')),
  row(2, '2026-11-20 12:00:00+00'::timestamptz, 'Third', '2026-11-20 12:00:00+00'::timestamptz, '2026-11-21 12:00:00+00'::timestamptz)::text,
  'ingest_message: an older message does not move the preview backwards and is not counted as unread');
select is(
  (select row(message_type, attachments)::text from public.messages where conversation_id = tests.id('a_conv9') and external_message_id = 'm-2'),
  row('image', '[{"type": "image", "url": null}]'::jsonb)::text, 'ingest_message: type and attachments are stored');

-- An older outbound message does not clear what is waiting either.
select is(
  (select inserted from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-0', 'outbound', 'text', '2026-11-20 09:00:00+00', 'Welcome', 'Welcome', '[]'::jsonb)),
  true, 'ingest_message: stores an old outbound message');
select is(
  (select row(unread_count, last_message_preview)::text from public.conversations where id = tests.id('a_conv9')),
  row(2, 'Third')::text, 'ingest_message: an old outbound message leaves unread count and preview alone');

-- The account answers: nothing is waiting any more.
select is(
  (select inserted from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-4', 'outbound', 'text', '2026-11-20 13:00:00+00', 'Reply', 'Reply', '[]'::jsonb)),
  true, 'ingest_message: stores the echo of the account''s answer');
select is(
  (select row(unread_count, last_message_at, last_message_preview, last_inbound_at, reply_window_expires_at)::text
   from public.conversations where id = tests.id('a_conv9')),
  row(0, '2026-11-20 13:00:00+00'::timestamptz, 'Reply', '2026-11-20 12:00:00+00'::timestamptz, '2026-11-21 12:00:00+00'::timestamptz)::text,
  'ingest_message: a newer outbound message resets unread, moves the preview and keeps the inbound time and window');
select is(
  (select row(direction, sender_type, status, sent_by)::text
   from public.messages where conversation_id = tests.id('a_conv9') and external_message_id = 'm-4'),
  row('outbound', 'member', 'sent', null::uuid)::text, 'ingest_message: an echo is a sent message without a known sender');

-- The app records the same message with the member who sent it.
select is(
  (select inserted from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-4', 'outbound', 'text', '2026-11-20 13:00:01+00', 'Reply', 'Reply', '[]'::jsonb, null, 'member', tests.id('a_editor'))),
  false, 'ingest_message: the app''s own record of an echoed message is not a second message');
select is(
  (select sent_by from public.messages where conversation_id = tests.id('a_conv9') and external_message_id = 'm-4'),
  tests.id('a_editor'), 'ingest_message: the stored echo learns who sent it');
select is(
  (select inserted from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-5', 'outbound', 'text', '2026-11-20 13:30:00+00', 'Auto', 'Auto', '[]'::jsonb, null, 'automation', null)),
  true, 'ingest_message: stores an automation message');
select is(
  (select sender_type from public.messages where conversation_id = tests.id('a_conv9') and external_message_id = 'm-5'),
  'automation', 'ingest_message: the sender type of an outbound message is kept');

-- A closed conversation opens again when the person writes.
update public.conversations set status = 'closed' where id = tests.id('a_conv9');
select is(
  (select inserted from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-old-closed', 'inbound', 'text', '2026-11-19 10:00:00+00', 'Old', 'Old', '[]'::jsonb)),
  true, 'ingest_message: stores an old message of a closed conversation');
select is((select status from public.conversations where id = tests.id('a_conv9')), 'closed',
  'ingest_message: history does not reopen a closed conversation');
select is(
  (select inserted from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-6', 'inbound', 'text', '2026-11-20 14:00:00+00', repeat('x', 200), repeat('x', 200), '[]'::jsonb, '2026-11-21 14:00:00+00')),
  true, 'ingest_message: stores a new message of a closed conversation');
select is(
  (select row(status, unread_count, char_length(last_message_preview))::text from public.conversations where id = tests.id('a_conv9')),
  row('open', 1, 140)::text, 'ingest_message: a new inbound message reopens the conversation; the preview is cut to 140 characters');

-- Same timestamp as the newest message still advances (platform times are per second).
select is(
  (select inserted from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-7', 'inbound', 'text', '2026-11-20 14:00:00+00', 'Same second', 'Same second', '[]'::jsonb, '2026-11-21 14:00:00+00')),
  true, 'ingest_message: stores a message with the same timestamp as the newest');
select is(
  (select row(unread_count, last_message_preview)::text from public.conversations where id = tests.id('a_conv9')),
  row(2, 'Same second')::text, 'ingest_message: a message of the same second counts and becomes the preview');

select is((select count(*) from public.messages where conversation_id = tests.id('a_conv9')), 9::bigint,
  'ingest_message: nine distinct messages are stored');

-- Failure paths.
select is(tests.run_as_msg('service_role', $$select * from public.ingest_message(tests.id('ws_b'), tests.id('a_conv9'), 'm-x', 'inbound', 'text', now(), 'x', 'x', '[]')$$),
  'error:NOT_FOUND:conversation_not_found', 'ingest_message: the conversation must belong to the given workspace');
select is(tests.run_as_msg('service_role', $$select * from public.ingest_message(tests.id('ws_a'), tests.id('b_conversation'), 'm-x', 'inbound', 'text', now(), 'x', 'x', '[]')$$),
  'error:NOT_FOUND:conversation_not_found', 'ingest_message: a conversation of another workspace is refused');
select is(tests.run_as_msg('service_role', $$select * from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-x', 'sideways', 'text', now(), 'x', 'x', '[]')$$),
  'error:VALIDATION:message_direction_unknown', 'ingest_message: the direction is validated');
select is(tests.run_as_msg('service_role', $$select * from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-x', 'inbound', 'hologram', now(), 'x', 'x', '[]')$$),
  'error:VALIDATION:message_type_unknown', 'ingest_message: the message type is validated');
select is(tests.run_as_msg('service_role', $$select * from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), '  ', 'inbound', 'text', now(), 'x', 'x', '[]')$$),
  'error:VALIDATION:message_arguments', 'ingest_message: the external message id is required');
select is(tests.run_as_msg('service_role', $$select * from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-x', 'inbound', 'text', now(), 'x', 'x', '{}')$$),
  'error:VALIDATION:attachments_not_array', 'ingest_message: attachments must be an array');
select is(tests.run_as_msg('service_role', $$select * from public.ingest_message(tests.id('ws_a'), tests.id('a_conv9'), 'm-x', 'outbound', 'text', now(), 'x', 'x', '[]', null, 'robot')$$),
  'error:VALIDATION:sender_type_unknown', 'ingest_message: the sender type is validated');
select is((select count(*) from public.messages where conversation_id = tests.id('b_conversation')), 1::bigint,
  'ingest_message: nothing was written to the other workspace');

-- ===========================================================================
-- comments / conversations: what a user session may set
-- ===========================================================================
select is(tests.run_as(u, format($$update public.comments set status = %L where id = tests.id('a_comment')$$, s)),
  'rows:1', format('comments: %s may set status %s', u, s))
from unnest(array['a_owner', 'a_admin', 'a_editor']) u, unnest(array['new', 'read', 'archived']) s;
select is(tests.run_as(u, $$update public.comments set status = 'archived' where id = tests.id('a_comment')$$),
  'rows:0', format('comments: %s cannot update (RLS)', u))
from unnest(array['a_contributor', 'a_viewer', 'outsider', 'b_owner']) u;
select is(tests.run_as_msg(u, format($$update public.comments set status = %L where id = tests.id('a_comment')$$, s)),
  'error:FORBIDDEN:comment_status_server_only', format('comments: %s cannot set the server-only status %s', u, s))
from unnest(array['a_owner', 'a_admin', 'a_editor']) u, unnest(array['replied', 'deleted']) s;
select is(tests.run_as('a_editor', $$update public.comments set status = 'on fire' where id = tests.id('a_comment')$$),
  'error:23514', 'comments: an unknown status is still stopped by the check constraint');
select is(tests.run_as('service_role', format($$update public.comments set status = %L where id = tests.id('a_comment')$$, s)),
  'rows:1', format('comments: the server sets status %s', s))
from unnest(array['replied', 'deleted']) s;

-- A user may move a comment the server marked as replied.
update public.comments set status = 'replied' where id = tests.id('a_comment');
select is(tests.run_as('a_editor', $$update public.comments set status = 'archived' where id = tests.id('a_comment')$$),
  'rows:1', 'comments: a replied comment can be archived by a publisher');
select is(tests.run_as('a_editor', $$update public.comments set assigned_to = tests.id('a_viewer') where id = tests.id('a_comment')$$),
  'rows:1', 'comments: assigning does not need a status change and keeps "replied"');

select is(tests.run_as('a_editor', format($$update public.comments set assigned_to = tests.id(%L) where id = tests.id('a_comment')$$, m)),
  'rows:1', format('comments: may be assigned to %s', m))
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor', 'a_viewer']) m;
select is(tests.run_as_msg('a_editor', format($$update public.comments set assigned_to = tests.id(%L) where id = tests.id('a_comment')$$, m)),
  'error:VALIDATION:assignee_not_member', format('comments: cannot be assigned to %s', m))
from unnest(array['b_editor', 'b_owner', 'outsider']) m;
update public.comments set assigned_to = tests.id('a_viewer') where id = tests.id('a_comment');
select is(tests.run_as('a_editor', $$update public.comments set assigned_to = null where id = tests.id('a_comment')$$),
  'rows:1', 'comments: may be unassigned');
select is(tests.run_as('service_role', $$update public.comments set assigned_to = tests.id('outsider') where id = tests.id('a_comment')$$),
  'rows:1', 'comments: the guard does not apply to the server');

update public.comments set assigned_to = null where id = tests.id('a_comment');
update public.workspace_members set status = 'suspended' where id = tests.id('a_member_viewer');
select is(tests.run_as_msg('a_editor', $$update public.comments set assigned_to = tests.id('a_viewer') where id = tests.id('a_comment')$$),
  'error:VALIDATION:assignee_not_member', 'comments: cannot be assigned to a suspended member');
select is(tests.run_as_msg('a_editor', $$update public.conversations set assigned_to = tests.id('a_viewer') where id = tests.id('a_conversation')$$),
  'error:VALIDATION:assignee_not_member', 'conversations: cannot be assigned to a suspended member');
-- An assignment made before the suspension does not block other changes.
update public.comments set assigned_to = tests.id('a_viewer'), status = 'new' where id = tests.id('a_comment');
select is(tests.run_as('a_editor', $$update public.comments set status = 'read' where id = tests.id('a_comment')$$),
  'rows:1', 'comments: an unchanged assignee is not checked again');
update public.workspace_members set status = 'active' where id = tests.id('a_member_viewer');

-- conversations
update public.conversations set unread_count = 3 where id = tests.id('a_conversation');
select is(tests.run_as(u, $$update public.conversations set unread_count = 0 where id = tests.id('a_conversation')$$),
  'rows:1', format('conversations: %s may mark as read', u))
from unnest(array['a_owner', 'a_admin', 'a_editor']) u;
select is(tests.run_as(u, $$update public.conversations set unread_count = 0 where id = tests.id('a_conversation')$$),
  'rows:0', format('conversations: %s cannot update (RLS)', u))
from unnest(array['a_contributor', 'a_viewer', 'outsider', 'b_owner']) u;
select is(tests.run_as_msg(u, format($$update public.conversations set unread_count = %s where id = tests.id('a_conversation')$$, n)),
  'error:FORBIDDEN:unread_count_reset_only', format('conversations: %s cannot set unread_count to %s', u, n))
from unnest(array['a_owner', 'a_admin', 'a_editor']) u, unnest(array[1, 2, 99]) n;
select is(tests.run_as('a_editor', $$update public.conversations set unread_count = 3, status = 'pending' where id = tests.id('a_conversation')$$),
  'rows:1', 'conversations: sending the unchanged unread count along with another change is fine');
select is(tests.run_as('a_editor', format($$update public.conversations set status = %L where id = tests.id('a_conversation')$$, s)),
  'rows:1', format('conversations: a publisher may set status %s', s))
from unnest(array['open', 'pending', 'closed', 'spam']) s;
select is(tests.run_as('service_role', $$update public.conversations set unread_count = 7 where id = tests.id('a_conversation')$$),
  'rows:1', 'conversations: the server sets any unread count');
select is(tests.run_as('a_editor', format($$update public.conversations set assigned_to = tests.id(%L) where id = tests.id('a_conversation')$$, m)),
  'rows:1', format('conversations: may be assigned to %s', m))
from unnest(array['a_owner', 'a_contributor', 'a_viewer']) m;
select is(tests.run_as_msg('a_editor', format($$update public.conversations set assigned_to = tests.id(%L) where id = tests.id('a_conversation')$$, m)),
  'error:VALIDATION:assignee_not_member', format('conversations: cannot be assigned to %s', m))
from unnest(array['b_editor', 'outsider']) m;
select is(tests.run_as('a_editor', $$update public.conversations set assigned_to = null where id = tests.id('a_conversation')$$),
  'rows:1', 'conversations: may be unassigned');

-- ===========================================================================
-- consume_ai_credits
-- ===========================================================================
select is(tests.run_as(u, $$select public.consume_ai_credits(tests.id('ws_a'), 1, 5)$$),
  'error:42501', format('consume_ai_credits: %s cannot call it', u))
from unnest(array['a_owner', 'a_editor', 'a_viewer', 'outsider', 'anon']) u;
select is(tests.run_as('service_role', $$select public.consume_ai_credits(tests.id('ws_a'), 1, 5)$$),
  'rows:1', 'consume_ai_credits: the server can call it');

select is(public.consume_ai_credits(tests.id('ws_a'), 3, 5),
  '{"allowed": true, "used": 3, "limit": 5, "remaining": 2}'::jsonb, 'consume_ai_credits: consumes below the limit');
select is(public.consume_ai_credits(tests.id('ws_a'), 2, 5),
  '{"allowed": true, "used": 5, "limit": 5, "remaining": 0}'::jsonb, 'consume_ai_credits: the last credit of the plan is allowed');
select is(public.consume_ai_credits(tests.id('ws_a'), 1, 5),
  '{"allowed": false, "used": 5, "limit": 5, "remaining": 0}'::jsonb, 'consume_ai_credits: the credit after the last one is refused');
select is(
  (select value from public.usage_counters
   where workspace_id = tests.id('ws_a') and metric = 'ai_credits'
     and period_start = (date_trunc('month', now() at time zone 'UTC'))::date),
  5::bigint, 'consume_ai_credits: a refused call consumes nothing');
select is(public.consume_ai_credits(tests.id('ws_a'), 0, 5),
  '{"allowed": true, "used": 5, "limit": 5, "remaining": 0}'::jsonb, 'consume_ai_credits: a free call is allowed at the limit');
select is(public.consume_ai_credits(tests.id('ws_a'), 2, 6),
  '{"allowed": false, "used": 5, "limit": 6, "remaining": 1}'::jsonb, 'consume_ai_credits: a call that costs more than what is left is refused whole');
select is(public.consume_ai_credits(tests.id('ws_a'), 10, null),
  '{"allowed": true, "used": 15, "limit": null, "remaining": null}'::jsonb, 'consume_ai_credits: a null limit is an unlimited plan');
select is(public.consume_ai_credits(tests.id('ws_a'), 1, 5),
  '{"allowed": false, "used": 15, "limit": 5, "remaining": 0}'::jsonb, 'consume_ai_credits: remaining is never negative');
select is(public.consume_ai_credits(tests.id('ws_b'), 1, 0),
  '{"allowed": false, "used": 0, "limit": 0, "remaining": 0}'::jsonb, 'consume_ai_credits: a plan without credits allows nothing');
select is(
  (select coalesce(sum(value), 0) from public.usage_counters
   where workspace_id = tests.id('ws_b') and metric = 'ai_credits'
     and period_start = (date_trunc('month', now() at time zone 'UTC'))::date),
  0::numeric, 'consume_ai_credits: the other workspace''s counter is untouched');
select is(
  (select value from public.usage_counters
   where workspace_id = tests.id('ws_a') and metric = 'ai_credits' and period_start = date '2026-01-01'),
  5::bigint, 'consume_ai_credits: another month''s counter is untouched');
-- A refund through the existing counter function gives credits back.
select is(public.increment_usage(tests.id('ws_a'), 'ai_credits', -15), 0::bigint, 'increment_usage: a negative amount refunds');
select is(public.increment_usage(tests.id('ws_a'), 'ai_credits', -4), 0::bigint, 'increment_usage: a refund never goes below zero');
select is(public.increment_usage(tests.id('ws_a'), 'storage_bytes', 4096), 4096::bigint, 'increment_usage: storage is added');
select is(public.increment_usage(tests.id('ws_a'), 'storage_bytes', -1024), 3072::bigint,
  'increment_usage: storage is released with a negative amount (no separate release function is needed)');
select is(public.consume_ai_credits(tests.id('ws_a'), 5, 5),
  '{"allowed": true, "used": 5, "limit": 5, "remaining": 0}'::jsonb, 'consume_ai_credits: works again after the refund');

select is(tests.run_as_msg('service_role', $$select public.consume_ai_credits(tests.id('ws_a'), -1, 5)$$),
  'error:VALIDATION:credit_arguments', 'consume_ai_credits: a negative amount is refused');
select is(tests.run_as_msg('service_role', $$select public.consume_ai_credits(tests.id('ws_a'), null, 5)$$),
  'error:VALIDATION:credit_arguments', 'consume_ai_credits: the amount is required');
select is(tests.run_as_msg('service_role', $$select public.consume_ai_credits(tests.id('ws_a'), 1, -5)$$),
  'error:VALIDATION:credit_arguments', 'consume_ai_credits: a negative limit is refused');
select is(tests.run_as_msg('service_role', $$select public.consume_ai_credits(gen_random_uuid(), 1, 5)$$),
  'error:NOT_FOUND:workspace_not_found', 'consume_ai_credits: an unknown workspace is refused');

-- ===========================================================================
-- promote_prediction_model
-- ===========================================================================
insert into public.prediction_models (id, workspace_id, social_account_id, model_type, version, status, trained_at,
                                      training_sample_size, parameters, evaluation)
values (tests.remember('a_model2', gen_random_uuid()), tests.id('ws_a'), tests.id('a_account'), 'baseline_bucket', 2, 'retired', now(), 60, '{}', '{}'),
       (tests.remember('a_model3', gen_random_uuid()), tests.id('ws_a'), tests.id('a_account'), 'baseline_bucket', 3, 'insufficient_data', now(), 2, '{}', '{}'),
       (tests.remember('a_model_ridge', gen_random_uuid()), tests.id('ws_a'), tests.id('a_account'), 'ridge', 1, 'active', now(), 60, '{}', '{}'),
       (tests.remember('a_model_other_account', gen_random_uuid()), tests.id('ws_a'), tests.id('a_account2'), 'baseline_bucket', 1, 'active', now(), 60, '{}', '{}');

select is(tests.run_as(u, $$select public.promote_prediction_model(tests.id('a_model2'))$$),
  'error:42501', format('promote_prediction_model: %s cannot call it', u))
from unnest(array['a_owner', 'a_editor', 'a_viewer', 'outsider', 'anon']) u;
select is((select status from public.prediction_models where id = tests.id('a_model2')), 'retired',
  'promote_prediction_model: a refused call changes nothing');

select is(tests.exec_as('service_role', $$select public.promote_prediction_model(tests.id('a_model2'))$$),
  'rows:1', 'promote_prediction_model: the server promotes a model');
select is(
  (select string_agg(pm.version::text || ':' || pm.status, ',' order by pm.version) from public.prediction_models pm
   where pm.social_account_id = tests.id('a_account') and pm.model_type = 'baseline_bucket'),
  '1:retired,2:active,3:insufficient_data', 'promote_prediction_model: the previous model is retired and the new one is active');
select is(
  (select count(*) from public.prediction_models pm
   where pm.social_account_id = tests.id('a_account') and pm.model_type = 'baseline_bucket' and pm.status = 'active'),
  1::bigint, 'promote_prediction_model: exactly one active model');
select is(
  (select string_agg(pm.status, ',' order by pm.id::text) from public.prediction_models pm
   where pm.id in (tests.id('a_model_ridge'), tests.id('a_model_other_account'), tests.id('b_model'))),
  'active,active,active', 'promote_prediction_model: other model types, accounts and workspaces are untouched');

select lives_ok($$select public.promote_prediction_model(tests.id('a_model2'))$$,
  'promote_prediction_model: promoting the active model again is a no-op');
select is(
  (select count(*) from public.prediction_models pm
   where pm.social_account_id = tests.id('a_account') and pm.model_type = 'baseline_bucket' and pm.status = 'active'),
  1::bigint, 'promote_prediction_model: still exactly one active model');

select lives_ok($$select public.promote_prediction_model(tests.id('a_model'))$$,
  'promote_prediction_model: an older version can be put back');
select is(
  (select string_agg(pm.version::text || ':' || pm.status, ',' order by pm.version) from public.prediction_models pm
   where pm.social_account_id = tests.id('a_account') and pm.model_type = 'baseline_bucket'),
  '1:active,2:retired,3:insufficient_data', 'promote_prediction_model: the roles are swapped back, one active model');

select is(tests.run_as_msg('service_role', $$select public.promote_prediction_model(tests.id('a_model3'))$$),
  'error:CONFLICT:model_not_promotable', 'promote_prediction_model: an insufficient_data row cannot become active');
select is(tests.run_as_msg('service_role', $$select public.promote_prediction_model(gen_random_uuid())$$),
  'error:NOT_FOUND:model_not_found', 'promote_prediction_model: an unknown model is refused');
select is(tests.run_as_msg('service_role', $$select public.promote_prediction_model(null)$$),
  'error:VALIDATION:model_id_missing', 'promote_prediction_model: the id is required');
select is(
  (select count(*) from public.prediction_models pm
   where pm.social_account_id = tests.id('a_account') and pm.model_type = 'baseline_bucket' and pm.status = 'active'),
  1::bigint, 'promote_prediction_model: failed calls leave exactly one active model');

-- An account whose model was retired (stale data) gets a model again.
update public.prediction_models set status = 'retired'
where social_account_id = tests.id('a_account') and model_type = 'baseline_bucket' and status = 'active';
select lives_ok($$select public.promote_prediction_model(tests.id('a_model2'))$$,
  'promote_prediction_model: works when the account has no active model');
select is(
  (select string_agg(pm.version::text, ',') from public.prediction_models pm
   where pm.social_account_id = tests.id('a_account') and pm.model_type = 'baseline_bucket' and pm.status = 'active'),
  '2', 'promote_prediction_model: that model is the only active one');

select * from finish();
rollback;
