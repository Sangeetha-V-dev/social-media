-- Migration 18 (security_hardening): every control is tested with the DIRECT
-- write a signed-in member could send to the Data API, and with the happy path
-- through the new function.
begin;
select no_plan();

select tests.create_fixtures();
select tests.remember(k, gen_random_uuid()) from unnest(array['a_upload', 'a_workflow_direct', 'a_invitation_direct']) k;

create function pg_temp.audit_count(p_action text, p_entity uuid, p_actor text default null)
returns bigint
language sql
as $f$
  select count(*)
  from public.activity_logs al
  where al.action = p_action
    and al.entity_id = p_entity
    and (p_actor is null or al.actor_id = tests.id(p_actor));
$f$;

create function pg_temp.audit_meta(p_action text, p_entity uuid)
returns jsonb
language sql
as $f$
  select al.metadata
  from public.activity_logs al
  where al.action = p_action and al.entity_id = p_entity
  -- One transaction: created_at is the same for every row, the physical order is not.
  order by al.ctid desc
  limit 1;
$f$;

-- Runs one statement that returns a single text value as the given user and
-- rolls it back.
create function pg_temp.flags_after(p_key text, p_sql text)
returns text
language plpgsql
as $f$
declare
  v_value text;
begin
  begin
    perform tests.authenticate_as(p_key);
    execute p_sql into v_value;
    raise exception using errcode = 'TR0LL', message = 'undo';
  exception
    when sqlstate 'TR0LL' then null;
    when others then v_value := 'error:' || sqlerrm;
  end;
  perform tests.clear_authentication();
  return v_value;
end;
$f$;

-- ===========================================================================
-- 0. Helpers and grants
-- ===========================================================================
select is(private.plan_limit(tests.id('ws_a'), 'max_members'), 25::bigint, 'plan_limit: reads a number of the plan');
select is(private.plan_limit(tests.id('ws_a'), 'no_such_limit'), null, 'plan_limit: a missing key is "no limit"');
update public.subscription_plans set is_active = false where code = 'free';
select is(tests.run_as('a_owner', $$select 1 from public.subscription_plans where code = 'free'$$), 'rows:0',
  'plan_limit: an inactive plan is not visible to a member');
select is(private.plan_limit(tests.id('ws_a'), 'max_members'), 25::bigint,
  'plan_limit: the limit of an inactive plan is still enforced');
update public.subscription_plans set is_active = true where code = 'free';

select is(has_function_privilege('authenticated', 'public.approve_post(uuid, timestamptz)', 'execute'), true,
  'approve_post: executable by authenticated');
select is(has_function_privilege('anon', 'public.approve_post(uuid, timestamptz)', 'execute'), false,
  'approve_post: not executable by anon');
select is(has_function_privilege('anon', 'public.reject_post(uuid, text, timestamptz)', 'execute'), false,
  'reject_post: not executable by anon');
select is(has_function_privilege('authenticated', 'public.defer_automation_run(uuid, timestamptz)', 'execute'), false,
  'defer_automation_run: not executable by authenticated');
select is(has_function_privilege('service_role', 'public.defer_automation_run(uuid, timestamptz)', 'execute'), true,
  'defer_automation_run: executable by service_role');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = 'reject_post'), 1::bigint,
  'reject_post: one function, no ambiguous overload');

-- A direct audit write is only possible for the caller's own workspace.
select tests.authenticate_as('b_owner');
select private.audit_user_write(tests.id('ws_a'), 'test.forged', 'workspace', tests.id('ws_a'), '{}'::jsonb);
select private.audit_user_write(tests.id('ws_b'), 'test.own', 'workspace', tests.id('ws_b'), '{}'::jsonb);
select tests.clear_authentication();
select is(pg_temp.audit_count('test.forged', tests.id('ws_a')), 0::bigint,
  'audit_user_write: nothing is written for a workspace the caller is not in');
select is(pg_temp.audit_count('test.own', tests.id('ws_b'), 'b_owner'), 1::bigint,
  'audit_user_write: an entry for the own workspace has the caller as actor');

-- ===========================================================================
-- 1. Media
-- ===========================================================================
select is(tests.run_as(u, format($$update public.media_assets set %s where id = tests.id('a_media_contributor')$$, c)),
  'error:42501', format('media_assets: %s cannot write %s', u, c))
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor']) u,
     unnest(array[$$size_bytes = 1$$, $$status = 'ready'$$, $$status = 'uploading'$$,
                  $$mime_type = 'video/mp4'$$, $$kind = 'video'$$]) c;

select is(tests.run_as('a_contributor', format($$update public.media_assets set %s where id = tests.id('a_media_contributor')$$, c)),
  'rows:1', format('media_assets: a contributor still edits the own asset: %s', c))
from unnest(array[$$alt_text = 'A photo'$$, $$tags = array['x']$$, $$folder = '/campaign'$$,
                  $$file_name = 'renamed.png'$$, $$deleted_at = now()$$]) c;

select is(tests.run_as('service_role', $$update public.media_assets set size_bytes = 2048, status = 'ready'
                                         where id = tests.id('a_media_contributor')$$),
  'rows:1', 'media_assets: the server writes size and status');

-- A reserved upload of the contributor, as createUploadAction inserts it.
select is(tests.exec_as('a_contributor', format(
  $$insert into public.media_assets (id, workspace_id, uploaded_by, storage_path, file_name, mime_type, kind, size_bytes)
    values (%L, %L, %L, %L, 'new.png', 'image/png', 'image', 10)$$,
  tests.id('a_upload'), tests.id('ws_a'), tests.id('a_contributor'),
  tests.id('ws_a')::text || '/' || tests.id('a_upload')::text || '/new.png')),
  'rows:1', 'media_assets: a contributor reserves an upload');
select is((select status from public.media_assets where id = tests.id('a_upload')), 'uploading',
  'media_assets: a reserved row is always "uploading"');
select is(tests.run_as('a_contributor', format(
  $$insert into public.media_assets (workspace_id, uploaded_by, storage_path, file_name, mime_type, kind, size_bytes, status)
    values (%L, %L, %L, 'x.png', 'image/png', 'image', 1, 'ready')$$,
  tests.id('ws_a'), tests.id('a_contributor'), tests.id('ws_a')::text || '/forged/x.png')),
  'error:42501', 'media_assets: a row cannot be inserted as "ready"');
select is(tests.run_as('a_contributor', $$update public.media_assets set size_bytes = 0 where id = tests.id('a_upload')$$),
  'error:42501', 'media_assets: a contributor cannot change the size of the own upload');

-- Storage: the object needs a reserved row of the caller at exactly its path.
select is(tests.run_as('a_contributor', format($$insert into storage.objects (bucket_id, name) values ('media', %L)$$,
    tests.id('ws_a')::text || '/' || tests.id('a_upload')::text || '/new.png')),
  'rows:1', 'storage media: the reserved object can be uploaded by the user who reserved it');
select is(tests.run_as(u, format($$insert into storage.objects (bucket_id, name) values ('media', %L)$$,
    tests.id('ws_a')::text || '/' || tests.id('a_upload')::text || '/new.png')),
  'error:42501', format('storage media: %s cannot upload into a reservation of somebody else', u))
from unnest(array['a_owner', 'a_editor', 'a_viewer', 'b_owner', 'outsider']) u;
select is(tests.run_as('a_contributor', format($$insert into storage.objects (bucket_id, name) values ('media', %L)$$, name)),
  'error:42501', format('storage media: no upload without a reservation (%s)', label))
from (values
  ('free path in the workspace folder', tests.id('ws_a')::text || '/no-row/file.png'),
  ('other file name in the reserved folder', tests.id('ws_a')::text || '/' || tests.id('a_upload')::text || '/other.png'),
  ('path of a finished asset', (select storage_path from public.media_assets where id = tests.id('a_media_contributor')))
) t (label, name);

update public.media_assets set status = 'ready' where id = tests.id('a_upload');
select is(tests.run_as('a_contributor', format($$insert into storage.objects (bucket_id, name) values ('media', %L)$$,
    tests.id('ws_a')::text || '/' || tests.id('a_upload')::text || '/new.png')),
  'error:42501', 'storage media: a finished upload cannot be written again');
update public.media_assets set status = 'failed' where id = tests.id('a_upload');
select is(tests.run_as('a_contributor', format($$insert into storage.objects (bucket_id, name) values ('media', %L)$$,
    tests.id('ws_a')::text || '/' || tests.id('a_upload')::text || '/new.png')),
  'error:42501', 'storage media: a refused upload cannot be written again');
update public.media_assets set status = 'uploading', deleted_at = now() where id = tests.id('a_upload');
select is(tests.run_as('a_contributor', format($$insert into storage.objects (bucket_id, name) values ('media', %L)$$,
    tests.id('ws_a')::text || '/' || tests.id('a_upload')::text || '/new.png')),
  'error:42501', 'storage media: a deleted reservation cannot be used');

-- ===========================================================================
-- 2. Scheduling
-- ===========================================================================
-- The month's counter row is created and locked by the check itself.
delete from public.usage_counters where workspace_id = tests.id('ws_a') and metric = 'scheduled_posts';
update public.subscription_plans set limits = limits || '{"max_scheduled_posts_per_month": 1}'::jsonb where code = 'free';

select is(tests.exec_as('a_editor', $$select public.schedule_post(tests.id('a_post_editor'), now() + interval '2 days', 'UTC')$$),
  'rows:1', 'schedule_post: an editor schedules a draft (no approval required)');
select is(
  (select uc.value from public.usage_counters uc
   where uc.workspace_id = tests.id('ws_a') and uc.metric = 'scheduled_posts'
     and uc.period_start = (date_trunc('month', now() at time zone 'UTC'))::date),
  1::bigint, 'schedule_post: the counter row is created and counted once');
select is(pg_temp.audit_count('post.scheduled', tests.id('a_post_editor'), 'a_editor'), 1::bigint,
  'schedule_post: writes the audit entry itself, with the caller as actor');
select is(pg_temp.audit_meta('post.scheduled', tests.id('a_post_editor')) ->> 'timezone', 'UTC',
  'schedule_post: the audit entry carries the time zone');
select is(tests.run_as_msg('a_editor', $$select public.schedule_post(tests.id('a_post_contributor'), now() + interval '2 days', 'UTC')$$),
  'error:LIMIT_REACHED:max_scheduled_posts_per_month', 'schedule_post: the plan limit is checked on the locked counter');
select is(pg_temp.audit_count('post.scheduled', tests.id('a_post_contributor')), 0::bigint,
  'schedule_post: a refused call leaves no audit entry');

select is(tests.exec_as('a_editor', $$select public.reschedule_post(tests.id('a_post_editor'), now() + interval '3 days', 'Europe/Berlin')$$),
  'rows:1', 'reschedule_post: an editor moves the post');
select is(pg_temp.audit_count('post.rescheduled', tests.id('a_post_editor'), 'a_editor'), 1::bigint,
  'reschedule_post: writes the audit entry itself');
select is(tests.exec_as('a_editor', $$select public.cancel_scheduled_post(tests.id('a_post_editor'))$$),
  'rows:1', 'cancel_scheduled_post: an editor cancels');
select is(pg_temp.audit_count('post.schedule_cancelled', tests.id('a_post_editor'), 'a_editor'), 1::bigint,
  'cancel_scheduled_post: writes the audit entry itself');
select is(pg_temp.audit_meta('post.schedule_cancelled', tests.id('a_post_editor')) ->> 'status_before', 'scheduled',
  'cancel_scheduled_post: the audit entry says what the post was');
select is((select status from public.posts where id = tests.id('a_post_editor')), 'draft',
  'cancel_scheduled_post: the post is a draft again');

update public.subscription_plans set limits = limits || '{"max_scheduled_posts_per_month": 30}'::jsonb where code = 'free';

-- Approval required: a user session schedules only an approved post.
update public.workspaces set approval_required = true where id = tests.id('ws_a');

select is(tests.run_as_msg(u, $$select public.schedule_post(tests.id('a_post_editor'), now() + interval '2 days', 'UTC')$$),
  'error:FORBIDDEN:approval_required', format('schedule_post: %s cannot schedule a draft when approval is required', u))
from unnest(array['a_owner', 'a_admin', 'a_editor']) u;
select is(tests.run_as_msg('a_contributor', $$select public.schedule_post(tests.id('a_post_contributor'), now() + interval '2 days', 'UTC')$$),
  'error:FORBIDDEN:role_not_allowed', 'schedule_post: a contributor can never schedule');
select is(tests.run_as_msg('a_viewer', $$select public.schedule_post(tests.id('a_post_contributor'), now() + interval '2 days', 'UTC')$$),
  'error:FORBIDDEN:role_not_allowed', 'schedule_post: a viewer can never schedule');
select is(tests.run_as_msg('b_owner', $$select public.schedule_post(tests.id('a_post_contributor'), now() + interval '2 days', 'UTC')$$),
  'error:NOT_FOUND:post_not_found', 'schedule_post: a post of another workspace is not found');
select is(tests.run_as('service_role', $$select public.schedule_post(tests.id('a_post_editor'), now() + interval '2 days', 'UTC')$$),
  'rows:1', 'schedule_post: the server is not held to the approval rule');

select is(tests.exec_as('a_contributor', $$update public.posts set status = 'pending_approval' where id = tests.id('a_post_contributor')$$),
  'rows:1', 'posts: the contributor submits');
select is(tests.run_as_msg('a_editor', $$select public.schedule_post(tests.id('a_post_contributor'), now() + interval '2 days', 'UTC')$$),
  'error:CONFLICT:post_not_schedulable', 'schedule_post: a post that waits for approval cannot be scheduled');

-- ===========================================================================
-- 3. Posts: approval
-- ===========================================================================
select is(tests.run_as_msg(u, $$update public.posts set status = 'approved' where id = tests.id('a_post_contributor')$$),
  'error:FORBIDDEN:post_status_transition', format('posts: %s cannot approve a pending post with a table update', u))
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor']) u;
select is(tests.run_as_msg(u, $$update public.posts set status = 'approved' where id = tests.id('a_post_editor')$$),
  'error:FORBIDDEN:post_status_transition', format('posts: %s cannot move a draft to approved with a table update', u))
from unnest(array['a_owner', 'a_admin', 'a_editor']) u;
select is(tests.run_as('a_editor', $$update public.posts set approved_by = author_id where id = tests.id('a_post_contributor')$$),
  'error:42501', 'posts: approved_by is not writable with a user session');

select is(tests.run_as_msg(u, $$select public.approve_post(tests.id('a_post_contributor'))$$), expected,
  format('approve_post: by %s -> %s', u, expected))
from (values
  ('anon', 'error:permission denied for function approve_post'),
  ('outsider', 'error:NOT_FOUND:post_not_found'),
  ('b_owner', 'error:NOT_FOUND:post_not_found'),
  ('a_viewer', 'error:FORBIDDEN:role_not_allowed'),
  ('a_contributor', 'error:FORBIDDEN:role_not_allowed'),
  ('a_editor', 'rows:1'), ('a_admin', 'rows:1'), ('a_owner', 'rows:1')) t (u, expected);
select is(tests.run_as_msg('a_editor', $$select public.approve_post(tests.id('a_post_editor'))$$),
  'error:CONFLICT:post_not_pending_approval', 'approve_post: a draft cannot be approved (it was never submitted)');
select is(tests.run_as_msg('a_editor', $$select public.approve_post(gen_random_uuid())$$),
  'error:NOT_FOUND:post_not_found', 'approve_post: unknown post');

-- The version. All of this file runs in one transaction, where now() never
-- moves, so the post is first given an older version with the updated_at
-- trigger switched off.
alter table public.posts disable trigger posts_set_updated_at;
update public.posts set updated_at = now() - interval '1 hour' where id = tests.id('a_post_contributor');
alter table public.posts enable trigger posts_set_updated_at;

select is(tests.run_as_msg('a_editor', format($$select public.approve_post(tests.id('a_post_contributor'), %L)$$,
    now() - interval '2 hours')),
  'error:CONFLICT:stale_version', 'approve_post: refused when the post changed since the reviewer loaded it');
select is(tests.run_as_msg('a_editor', format($$select public.reject_post(tests.id('a_post_contributor'), 'Why', %L)$$,
    now() - interval '2 hours')),
  'error:CONFLICT:stale_version', 'reject_post: refused when the post changed since the reviewer loaded it');
select is(tests.run_as('a_editor', format($$select public.approve_post(tests.id('a_post_contributor'), %L)$$,
    now() - interval '1 hour')),
  'rows:1', 'approve_post: accepted with the version the reviewer saw');
select is(tests.run_as('a_editor', format($$select public.reject_post(tests.id('a_post_contributor'), 'Why', %L)$$,
    now() - interval '1 hour')),
  'rows:1', 'reject_post: accepted with the version the reviewer saw');
select is(tests.run_as('a_editor', $$select public.reject_post(tests.id('a_post_contributor'), 'Why')$$),
  'rows:1', 'reject_post: still callable without a version');

-- The author changes the post behind the reviewer's back, with plain table
-- writes on the variant and the media: each one moves the version.
select is(tests.exec_as('a_contributor', $$update public.post_variants set content = 'Changed after the review started'
                                           where id = tests.id('a_variant_contributor')$$),
  'rows:1', 'post_variants: the author edits the variant of the pending post directly');
select is((select updated_at = now() from public.posts where id = tests.id('a_post_contributor')), true,
  'post_variants: a content change moves the version of the post');
select is(tests.run_as_msg('a_editor', format($$select public.approve_post(tests.id('a_post_contributor'), %L)$$,
    now() - interval '1 hour')),
  'error:CONFLICT:stale_version', 'approve_post: the version the reviewer saw is stale after a direct variant edit');

alter table public.posts disable trigger posts_set_updated_at;
update public.posts set updated_at = now() - interval '1 hour' where id = tests.id('a_post_contributor');
alter table public.posts enable trigger posts_set_updated_at;
select is(tests.exec_as('a_contributor', $$update public.post_media set alt_text = 'Changed' where id = tests.id('a_post_media_contributor')$$),
  'rows:1', 'post_media: the author edits the media of the pending post directly');
select is((select updated_at = now() from public.posts where id = tests.id('a_post_contributor')), true,
  'post_media: a change moves the version of the post');

alter table public.posts disable trigger posts_set_updated_at;
update public.posts set updated_at = now() - interval '1 hour' where id = tests.id('a_post_contributor');
alter table public.posts enable trigger posts_set_updated_at;
select is(tests.exec_as('a_contributor', $$delete from public.post_media where id = tests.id('a_post_media_contributor')$$),
  'rows:1', 'post_media: the author removes the media of the pending post directly');
select is((select updated_at = now() from public.posts where id = tests.id('a_post_contributor')), true,
  'post_media: a removal moves the version of the post');

-- A result column of a variant (written by the publisher) does not move it.
alter table public.posts disable trigger posts_set_updated_at;
update public.posts set updated_at = now() - interval '1 hour' where id = tests.id('a_post_contributor');
alter table public.posts enable trigger posts_set_updated_at;
update public.post_variants set error_message = 'x' where id = tests.id('a_variant_contributor');
select is((select updated_at = now() - interval '1 hour' from public.posts where id = tests.id('a_post_contributor')), true,
  'post_variants: a result column does not move the version of the post');

-- The happy path, kept.
select is(tests.exec_as('a_editor', format($$select public.approve_post(tests.id('a_post_contributor'), %L)$$,
    now() - interval '1 hour')),
  'rows:1', 'approve_post: an editor approves the version they saw');
select is(
  (select row(p.status, p.approved_by, p.approved_at is not null)::text from public.posts p where p.id = tests.id('a_post_contributor')),
  row('approved', tests.id('a_editor'), true)::text, 'approve_post: records who approved and when');
select is(pg_temp.audit_count('post.approved', tests.id('a_post_contributor'), 'a_editor'), 1::bigint,
  'approve_post: writes the audit entry itself, with the reviewer as actor');
select is(pg_temp.audit_meta('post.approved', tests.id('a_post_contributor')) ->> 'author_id', tests.id('a_contributor')::text,
  'approve_post: the audit entry names the author');
select is(tests.run_as_msg('a_editor', $$select public.approve_post(tests.id('a_post_contributor'))$$),
  'error:CONFLICT:post_not_pending_approval', 'approve_post: works once');

select is(tests.exec_as('a_editor', $$select public.schedule_post(tests.id('a_post_contributor'), now() + interval '2 days', 'UTC')$$),
  'rows:1', 'schedule_post: the approved post is scheduled in a workspace that requires approval');
select is(pg_temp.audit_meta('post.scheduled', tests.id('a_post_contributor')) ->> 'status_before', 'approved',
  'schedule_post: the audit entry says the post was approved');

-- reject_post writes its audit entry too.
select is(tests.exec_as('a_editor', $$update public.posts set status = 'pending_approval' where id = tests.id('a_post_editor')$$),
  'rows:1', 'posts: an editor submits the own draft');
select is(tests.exec_as('a_admin', $$select public.reject_post(tests.id('a_post_editor'), 'Wrong image')$$),
  'rows:1', 'reject_post: an admin rejects');
select is(pg_temp.audit_count('post.rejected', tests.id('a_post_editor'), 'a_admin'), 1::bigint,
  'reject_post: writes the audit entry itself');
select is(tests.run_as_msg('a_contributor', $$select public.reject_post(tests.id('a_post_editor'), 'No')$$),
  'error:FORBIDDEN:role_not_allowed', 'reject_post: a contributor cannot reject');

update public.workspaces set approval_required = false where id = tests.id('ws_a');

-- ===========================================================================
-- 4. Automations
-- ===========================================================================
select is(tests.exec_as('a_admin', format(
  $$insert into public.automation_workflows (id, workspace_id, name, trigger_type, created_by, actions)
    values (%L, %L, 'Direct insert', 'comment_received', %L, '[{"type": "notify"}, {"type": "send_reply"}]'::jsonb)$$,
  tests.id('a_workflow_direct'), tests.id('ws_a'), tests.id('a_admin'))),
  'rows:1', 'automation_workflows: an admin inserts a draft directly');
select is(pg_temp.audit_count('automation.created', tests.id('a_workflow_direct'), 'a_admin'), 1::bigint,
  'automation_workflows: a direct insert is audited');
select is(pg_temp.audit_meta('automation.created', tests.id('a_workflow_direct')) -> 'actions', '["notify", "send_reply"]'::jsonb,
  'automation_workflows: the audit entry lists the action types');

select is(tests.exec_as('a_admin', $$update public.automation_workflows set name = 'Renamed directly' where id = tests.id('a_workflow_direct')$$),
  'rows:1', 'automation_workflows: an admin renames directly');
select is(pg_temp.audit_meta('automation.updated', tests.id('a_workflow_direct')),
  '{"renamed": true, "definition_changed": false, "version": 1, "trigger": "comment_received", "actions": ["notify", "send_reply"], "requires_approval": true, "auto_send_disabled": false}'::jsonb,
  'automation_workflows: a direct rename is audited');
select is(tests.exec_as('a_admin', $$update public.automation_workflows set conditions = '[{"type": "keyword"}]'::jsonb, definition_version = 2
                                     where id = tests.id('a_workflow_direct')$$),
  'rows:1', 'automation_workflows: an admin changes the conditions directly');
select is(pg_temp.audit_meta('automation.updated', tests.id('a_workflow_direct')) ->> 'definition_changed', 'true',
  'automation_workflows: a direct definition change is audited');
select is(pg_temp.audit_count('automation.updated', tests.id('a_workflow_direct'), 'a_admin'), 2::bigint,
  'automation_workflows: one audit entry per change');
select is(tests.exec_as('a_admin', $$update public.automation_workflows set name = 'Renamed directly' where id = tests.id('a_workflow_direct')$$),
  'rows:1', 'automation_workflows: an update that changes nothing');
select is(pg_temp.audit_count('automation.updated', tests.id('a_workflow_direct')), 2::bigint,
  'automation_workflows: an update that changes nothing is not audited');

-- A member who may not manage workflows: refused by the policy, nothing audited.
select is(tests.run_as(u, format(
  $$insert into public.automation_workflows (workspace_id, name, trigger_type, created_by, status)
    values (%L, 'Nope', 'comment_received', %L, 'active')$$, tests.id('ws_a'), tests.id(u))),
  'error:42501', format('automation_workflows: %s is refused by the policy, not by the plan limit', u))
from unnest(array['a_editor', 'a_viewer', 'b_owner']) u;

-- Plan limit on activation (the fixture workflow of A is active).
update public.subscription_plans set limits = limits || '{"max_automations": 1}'::jsonb where code = 'free';
select is(tests.run_as_msg('a_admin', $$update public.automation_workflows set status = 'active' where id = tests.id('a_workflow_direct')$$),
  'error:LIMIT_REACHED:max_automations', 'automation_workflows: a direct activation over the plan limit is refused');
select is(tests.run_as_msg('a_owner', format(
  $$insert into public.automation_workflows (workspace_id, name, trigger_type, created_by, status)
    values (%L, 'Born active', 'comment_received', %L, 'active')$$, tests.id('ws_a'), tests.id('a_owner'))),
  'error:LIMIT_REACHED:max_automations', 'automation_workflows: a direct insert as active over the plan limit is refused');
select is(tests.run_as('a_admin', format(
  $$insert into public.automation_workflows (workspace_id, name, trigger_type, created_by)
    values (%L, 'Another draft', 'comment_received', %L)$$, tests.id('ws_a'), tests.id('a_admin'))),
  'rows:1', 'automation_workflows: a draft does not need a slot');
select is(tests.run_as('a_admin', $$update public.automation_workflows set name = 'Still active' where id = tests.id('a_workflow')$$),
  'rows:1', 'automation_workflows: an active workflow can be changed at the limit');

select is(tests.exec_as('a_admin', $$update public.automation_workflows set status = 'paused' where id = tests.id('a_workflow')$$),
  'rows:1', 'automation_workflows: an admin pauses the active workflow');
select is(pg_temp.audit_meta('automation.paused', tests.id('a_workflow')), '{"from": "active", "to": "paused"}'::jsonb,
  'automation_workflows: a direct pause is audited');
select is(tests.exec_as('a_admin', $$update public.automation_workflows set status = 'active' where id = tests.id('a_workflow_direct')$$),
  'rows:1', 'automation_workflows: with a free slot the workflow is activated');
select is(pg_temp.audit_count('automation.activated', tests.id('a_workflow_direct'), 'a_admin'), 1::bigint,
  'automation_workflows: a direct activation is audited');
select is(tests.run_as_msg('a_admin', $$update public.automation_workflows set status = 'active' where id = tests.id('a_workflow')$$),
  'error:LIMIT_REACHED:max_automations', 'automation_workflows: the paused workflow cannot come back over the limit');
update public.subscription_plans set limits = limits - 'max_automations' where code = 'free';
select is(tests.run_as('a_admin', $$update public.automation_workflows set status = 'active' where id = tests.id('a_workflow')$$),
  'rows:1', 'automation_workflows: a plan without the limit allows any number');
update public.subscription_plans set limits = limits || '{"max_automations": 5}'::jsonb where code = 'free';

-- Auto-send is switched off when the steps change.
select is(tests.exec_as('a_admin', $$select public.enable_workflow_auto_send(tests.id('a_workflow_direct'), 25)$$),
  'rows:1', 'automation_workflows: an admin enables auto-send');
select is(tests.exec_as('a_admin', $$update public.automation_workflows set name = 'Name only', description = 'Text only'
                                     where id = tests.id('a_workflow_direct')$$),
  'rows:1', 'automation_workflows: a rename with auto-send on');
select is((select auto_send_enabled from public.automation_workflows where id = tests.id('a_workflow_direct')), true,
  'automation_workflows: a rename keeps auto-send');

select is(pg_temp.flags_after(u, format($$update public.automation_workflows set %s where id = tests.id('a_workflow_direct')
                                         returning auto_send_enabled::text || '/' || requires_approval::text$$, c)),
  'false/true', format('automation_workflows: auto-send is off after %s changes %s', u, c))
from unnest(array['a_admin', 'service_role']) u,
     unnest(array[$$actions = '[{"type": "send_message"}]'::jsonb$$, $$conditions = '[]'::jsonb$$,
                  $$trigger_type = 'message_received'$$, $$trigger_config = '{"a": 1}'::jsonb$$]) c;

select is(tests.exec_as('a_admin', $$update public.automation_workflows set actions = '[{"type": "send_message"}]'::jsonb
                                     where id = tests.id('a_workflow_direct')$$),
  'rows:1', 'automation_workflows: an admin changes the actions with auto-send on (kept)');
select is(
  (select row(aw.auto_send_enabled, aw.auto_send_daily_cap, aw.auto_send_enabled_by, aw.auto_send_enabled_at, aw.requires_approval)::text
   from public.automation_workflows aw where aw.id = tests.id('a_workflow_direct')),
  row(false, null::integer, null::uuid, null::timestamptz, true)::text,
  'automation_workflows: the opt-in is cleared completely and approval is required again');
select is(pg_temp.audit_meta('automation.updated', tests.id('a_workflow_direct')) ->> 'auto_send_disabled', 'true',
  'automation_workflows: the audit entry records that auto-send was switched off');

select is(tests.exec_as('a_admin', $$select public.enable_workflow_auto_send(tests.id('a_workflow_direct'), 25)$$),
  'rows:1', 'automation_workflows: auto-send can be enabled again for the new steps');
select is(tests.exec_as('service_role', $$update public.automation_workflows set conditions = '[{"type": "platform"}]'::jsonb
                                          where id = tests.id('a_workflow_direct')$$),
  'rows:1', 'automation_workflows: the server changes the conditions');
select is((select auto_send_enabled from public.automation_workflows where id = tests.id('a_workflow_direct')), false,
  'automation_workflows: auto-send is switched off for a server write too');
select is(
  (select row(al.actor_type, al.actor_id, al.metadata ->> 'reason')::text from public.activity_logs al
   where al.action = 'automation.auto_send_disabled' and al.entity_id = tests.id('a_workflow_direct')
     and al.metadata ? 'reason'),
  row('system', null::uuid, 'definition_changed')::text,
  'automation_workflows: the switch-off by a server write is audited as system');

select is(tests.exec_as('a_admin', $$delete from public.automation_workflows where id = tests.id('a_workflow_direct')$$),
  'rows:1', 'automation_workflows: an admin deletes directly');
select is(pg_temp.audit_count('automation.deleted', tests.id('a_workflow_direct'), 'a_admin'), 1::bigint,
  'automation_workflows: a direct delete is audited');

-- ===========================================================================
-- 5. Invitations
-- ===========================================================================
-- Workspace A: 5 members + 1 pending invitation = 6 seats in use.
select is(tests.exec_as('a_admin', format(
  $$insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by)
    values (%L, 'direct@test.local', 'viewer', 'hash-direct', %L)$$,
  tests.id('ws_a'), tests.id('a_admin'))),
  'rows:1', 'invitations: an admin invites directly');
select tests.remember('a_invitation_direct', wi.id) from public.workspace_invitations wi where wi.email = 'direct@test.local';
select is(pg_temp.audit_count('member.invited', tests.id('a_invitation_direct'), 'a_admin'), 1::bigint,
  'invitations: a direct insert is audited');
select is(pg_temp.audit_meta('member.invited', tests.id('a_invitation_direct')) ->> 'role', 'viewer',
  'invitations: the audit entry carries the role');

-- 7 seats in use now.
update public.subscription_plans set limits = limits || '{"max_members": 7}'::jsonb where code = 'free';
select is(tests.run_as_msg(u, format(
  $$insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by)
    values (%L, 'over@test.local', 'viewer', 'hash-over', %L)$$, tests.id('ws_a'), tests.id(u))),
  'error:LIMIT_REACHED:max_members', format('invitations: a direct insert by %s over the seat limit is refused', u))
from unnest(array['a_owner', 'a_admin']) u;
select is(tests.run_as(u, format(
  $$insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by)
    values (%L, 'over@test.local', 'viewer', 'hash-over', %L)$$, tests.id('ws_a'), tests.id(u))),
  'error:42501', format('invitations: %s is refused by the policy, not by the seat limit', u))
from unnest(array['a_editor', 'a_viewer', 'b_owner', 'outsider']) u;
update public.subscription_plans set limits = limits || '{"max_members": 8}'::jsonb where code = 'free';
select is(tests.run_as('a_owner', format(
  $$insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by)
    values (%L, 'over@test.local', 'viewer', 'hash-over', %L)$$, tests.id('ws_a'), tests.id('a_owner'))),
  'rows:1', 'invitations: with a free seat the insert passes');
select is(tests.run_as_msg('a_owner', format(
  $$insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by, expires_at)
    values (%L, 'far@test.local', 'viewer', 'hash-far', %L, now() + interval '1 year')$$, tests.id('ws_a'), tests.id('a_owner'))),
  'error:VALIDATION:expires_at_range', 'invitations: an expiry far in the future is refused');
select is(tests.run_as_msg('a_owner', $$update public.workspace_invitations set expires_at = now() + interval '1 year'
                                        where id = tests.id('a_invitation_direct')$$),
  'error:VALIDATION:expires_at_range', 'invitations: the expiry of a pending invitation cannot be pushed out');

-- Re-send: a still-pending invitation gets a new token and a new expiry.
select is(tests.exec_as('a_owner', $$update public.workspace_invitations set token_hash = 'hash-direct-2', expires_at = now() + interval '7 days'
                                     where id = tests.id('a_invitation_direct') and status = 'pending'$$),
  'rows:1', 'invitations: a pending invitation is re-sent with a new token');
select is(pg_temp.audit_count('invitation.resent', tests.id('a_invitation_direct'), 'a_owner'), 1::bigint,
  'invitations: a direct re-send is audited');
select is(pg_temp.audit_meta('invitation.resent', tests.id('a_invitation_direct')) ? 'token_hash', false,
  'invitations: the token hash is never in the audit entry');

-- A lapsed invitation holds no seat; re-sending it needs one again.
update public.workspace_invitations set expires_at = now() - interval '1 hour' where id = tests.id('a_invitation_direct');
update public.subscription_plans set limits = limits || '{"max_members": 6}'::jsonb where code = 'free';
select is(tests.run_as_msg('a_owner', $$update public.workspace_invitations set token_hash = 'hash-direct-3', expires_at = now() + interval '7 days'
                                        where id = tests.id('a_invitation_direct')$$),
  'error:LIMIT_REACHED:max_members', 'invitations: a lapsed invitation cannot be re-sent over the seat limit');
update public.subscription_plans set limits = limits || '{"max_members": 7}'::jsonb where code = 'free';
select is(tests.exec_as('a_owner', $$update public.workspace_invitations set token_hash = 'hash-direct-3', expires_at = now() + interval '7 days'
                                     where id = tests.id('a_invitation_direct')$$),
  'rows:1', 'invitations: a lapsed invitation is re-sent when a seat is free');

select is(tests.exec_as('a_admin', $$update public.workspace_invitations set role = 'editor' where id = tests.id('a_invitation_direct')$$),
  'rows:1', 'invitations: an admin changes the role of a pending invitation');
select is(pg_temp.audit_meta('invitation.role_changed', tests.id('a_invitation_direct')),
  '{"email": "direct@test.local", "before": "viewer", "after": "editor"}'::jsonb,
  'invitations: a direct role change is audited');

-- Revoke, and then it stays closed.
select is(tests.exec_as('a_admin', $$update public.workspace_invitations set status = 'revoked' where id = tests.id('a_invitation_direct')$$),
  'rows:1', 'invitations: an admin revokes directly');
select is(pg_temp.audit_count('invitation.revoked', tests.id('a_invitation_direct'), 'a_admin'), 1::bigint,
  'invitations: a direct revoke is audited');

select is(tests.run_as_msg(u, format($$update public.workspace_invitations set %s where id = tests.id('a_invitation_direct')$$, c)),
  'error:CONFLICT:invitation_revoked', format('invitations: %s cannot reopen a revoked invitation (%s)', u, c))
from unnest(array['a_owner', 'a_admin', 'service_role']) u,
     unnest(array[$$status = 'pending'$$, $$token_hash = 'hash-reopened'$$,
                  $$status = 'pending', token_hash = 'hash-reopened', expires_at = now() + interval '7 days'$$]) c;
select is(tests.run_as_msg('a_owner', format($$update public.workspace_invitations set %s where id = tests.id('a_invitation_direct')$$, c)),
  'error:CONFLICT:invitation_revoked', format('invitations: a revoked invitation cannot be changed with a user session (%s)', c))
from unnest(array[$$role = 'admin'$$, $$expires_at = now() + interval '1 day'$$]) c;

update public.workspace_invitations set status = 'expired' where id = tests.id('b_invitation');
select is(tests.run_as_msg(u, $$update public.workspace_invitations set status = 'pending', token_hash = 'hash-b-2',
                                expires_at = now() + interval '7 days' where id = tests.id('b_invitation')$$),
  'error:CONFLICT:invitation_expired', format('invitations: %s cannot reopen an expired invitation', u))
from unnest(array['b_owner', 'service_role']) u;
select is(tests.run_as('b_owner', $$update public.workspace_invitations set token_hash = 'hash-b-2', expires_at = now() + interval '7 days'
                                    where id = tests.id('b_invitation') and status = 'pending'$$),
  'rows:0', 'invitations: the re-send statement of the application finds no pending row');

-- accept_invitation: seat limit and audit.
select tests.create_user('invitee-a');
update public.subscription_plans set limits = limits || '{"max_members": 5}'::jsonb where code = 'free';
select is(tests.run_as_msg('invitee-a', $$select public.accept_invitation('token-a')$$),
  'error:LIMIT_REACHED:max_members', 'accept_invitation: refused when the plan has no free seat');
select is((select status from public.workspace_invitations where id = tests.id('a_invitation')), 'pending',
  'accept_invitation: a refused invitation stays pending');
update public.subscription_plans set limits = limits || '{"max_members": 6}'::jsonb where code = 'free';
select is(tests.exec_as('invitee-a', $$select public.accept_invitation('token-a')$$),
  'rows:1', 'accept_invitation: accepted when a seat is free');
select is(
  (select count(*) from public.activity_logs al
   join public.workspace_members wm on wm.id = al.entity_id
   where al.action = 'member.joined' and al.actor_id = tests.id('invitee-a')
     and al.workspace_id = tests.id('ws_a') and wm.user_id = tests.id('invitee-a')),
  1::bigint, 'accept_invitation: writes member.joined itself, with the new member as actor');
select is(tests.run_as_msg(u, $$update public.workspace_invitations set status = 'pending', token_hash = 'hash-a-2'
                                where id = tests.id('a_invitation')$$),
  'error:CONFLICT:invitation_accepted', format('invitations: %s cannot reopen an accepted invitation', u))
from unnest(array['a_owner', 'service_role']) u;

-- Somebody who is a member already takes no seat.
insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by)
values (tests.id('ws_a'), 'a_viewer@test.local', 'admin',
        encode(sha256(convert_to('token-member', 'UTF8')), 'hex'), tests.id('a_owner'));
update public.subscription_plans set limits = limits || '{"max_members": 1}'::jsonb where code = 'free';
select is(tests.exec_as('a_viewer', $$select public.accept_invitation('token-member')$$),
  'rows:1', 'accept_invitation: an existing member closes the invitation without needing a seat');
select is((select role from public.workspace_members where id = tests.id('a_member_viewer')), 'viewer',
  'accept_invitation: an existing member keeps the role');
update public.subscription_plans set limits = limits || '{"max_members": 25}'::jsonb where code = 'free';

-- ===========================================================================
-- 6. Automation runs: defer
-- ===========================================================================
update public.automation_workflows set status = 'active' where id = tests.id('a_workflow');
select tests.authenticate_as('service_role');
select is((select count(*) from public.claim_automation_runs(5, 'worker-1') r where r.id = tests.id('a_run')), 1::bigint,
  'claim_automation_runs: the queued run is claimed');
select lives_ok($$select public.defer_automation_run(tests.id('a_run'), now() + interval '10 minutes')$$,
  'defer_automation_run: a running run is put back');
select tests.clear_authentication();

select is(
  (select row(ar.status, ar.locked_by, ar.started_at, ar.available_at = now() + interval '10 minutes')::text
   from public.automation_runs ar where ar.id = tests.id('a_run')),
  row('queued', null::text, null::timestamptz, true)::text,
  'defer_automation_run: queued again, unlocked, not started, available later');
select is(tests.run_as('service_role', $$select * from public.claim_automation_runs(5, 'worker-2') r where r.id = tests.id('a_run')$$),
  'rows:0', 'claim_automation_runs: a deferred run is not claimed before its time');
select is(tests.run_as_msg('service_role', $$select public.defer_automation_run(tests.id('a_run'), now() + interval '1 minute')$$),
  'error:CONFLICT:run_not_running', 'defer_automation_run: only a running run can be deferred');
select is(tests.run_as_msg('service_role', $$select public.defer_automation_run(gen_random_uuid(), now())$$),
  'error:NOT_FOUND:run_not_found', 'defer_automation_run: unknown run');
select is(tests.run_as_msg('service_role', $$select public.defer_automation_run(tests.id('a_run'), null)$$),
  'error:VALIDATION:defer_arguments', 'defer_automation_run: a time is required');
select is(tests.run_as(u, $$select public.defer_automation_run(tests.id('a_run'), now())$$),
  'error:42501', format('defer_automation_run: %s cannot call it', u))
from unnest(array['a_owner', 'anon']) u;

update public.automation_runs set available_at = now() - interval '1 second' where id = tests.id('a_run');
select is(tests.exec_as('service_role', $$select * from public.claim_automation_runs(5, 'worker-3') r where r.id = tests.id('a_run')$$),
  'rows:1', 'claim_automation_runs: the run is claimed when its time has come');
select is(tests.exec_as('service_role', $$select public.defer_automation_run(tests.id('a_run'), now() + interval '3 days')$$),
  'rows:1', 'defer_automation_run: a far time is accepted');
select is((select available_at = now() + interval '1 hour' from public.automation_runs where id = tests.id('a_run')), true,
  'defer_automation_run: a run waits at most one hour');
select is(tests.run_as('a_owner', $$update public.automation_runs set available_at = null where id = tests.id('a_run')$$),
  'error:42501', 'automation_runs: available_at is not writable with a user session');

-- ===========================================================================
-- 7. release_rate_limit
-- ===========================================================================
select is(has_function_privilege('authenticated', 'public.release_rate_limit(text, integer)', 'execute'), false,
  'release_rate_limit: not executable by authenticated');
select is(tests.run_as(u, $$select public.release_rate_limit('automationAutoSend:workflow:x', 86400)$$),
  'error:42501', format('release_rate_limit: %s cannot call it', u))
from unnest(array['a_owner', 'anon']) u;

select tests.authenticate_as('service_role');
select is(public.release_rate_limit('cap:test', 86400), null, 'release_rate_limit: nothing to give back when the window has no counter');
select is(public.check_rate_limit('cap:test', 2, 86400), true, 'check_rate_limit: first slot of two');
select is(public.check_rate_limit('cap:test', 2, 86400), true, 'check_rate_limit: second slot of two');
select is(public.check_rate_limit('cap:test', 2, 86400), false, 'check_rate_limit: the cap is reached');
select is(public.release_rate_limit('cap:test', 86400), 2, 'release_rate_limit: gives one slot back (the refused call counted too)');
select is(public.release_rate_limit('cap:test', 86400), 1, 'release_rate_limit: and another');
select is(public.check_rate_limit('cap:test', 2, 86400), true, 'check_rate_limit: a returned slot can be used again');
select is(public.release_rate_limit('cap:test', 86400), 1, 'release_rate_limit: back to one');
select is(public.release_rate_limit('cap:test', 86400), 0, 'release_rate_limit: down to zero');
select is(public.release_rate_limit('cap:test', 86400), 0, 'release_rate_limit: never below zero');
select is(public.release_rate_limit('cap:other', 86400), null, 'release_rate_limit: another key is not touched');
select tests.clear_authentication();
select is(tests.run_as_msg('service_role', $$select public.release_rate_limit('', 60)$$),
  'error:VALIDATION:rate_limit_arguments', 'release_rate_limit: a key is required');
select is(tests.run_as_msg('service_role', $$select public.release_rate_limit('cap:test', 0)$$),
  'error:VALIDATION:rate_limit_arguments', 'release_rate_limit: a window is required');

select * from finish();
rollback;
