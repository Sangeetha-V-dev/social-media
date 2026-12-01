-- Tenant isolation, table by table, driven by tests.table_registry.
-- For every tenant table: the owner of workspace B (the most powerful role a
-- foreign tenant can have) and the anonymous role try select, insert, update
-- and delete on workspace A's rows.
begin;
select no_plan();

select tests.create_fixtures();

-- Row copies are prepared as the table owner, before switching roles.
create temporary table row_copies on commit drop as
select r.table_name, r.kind, r.ws_col, r.upd_col, r.can_delete,
       tests.row_copy(r.table_name, r.ws_col, tests.id('ws_a')) as row_json
from tests.table_registry r
where r.ws_col is not null;
grant select on row_copies to anon, authenticated, service_role;

-- Control: the rows exist and their own owner can see them -------------------
select is(
  tests.run_as('a_owner', format('select 1 from public.%I where %I = %L', rc.table_name, rc.ws_col, tests.id('ws_a'))) <> 'rows:0'
    and tests.run_as('a_owner', format('select 1 from public.%I where %I = %L', rc.table_name, rc.ws_col, tests.id('ws_a'))) like 'rows:%',
  true,
  format('control: owner of A sees rows of A in %s', rc.table_name)
)
from row_copies rc
where rc.kind = 'tenant'
order by rc.table_name;

-- SELECT ----------------------------------------------------------------------
select is(
  tests.run_as('b_owner', format('select 1 from public.%I where %I = %L', rc.table_name, rc.ws_col, tests.id('ws_a'))),
  'rows:0',
  format('select: owner of B sees no rows of A in %s', rc.table_name)
)
from row_copies rc
where rc.kind = 'tenant'
order by rc.table_name;

select is(
  tests.run_as('outsider', format('select 1 from public.%I', rc.table_name)),
  'rows:0',
  format('select: a user without any workspace sees nothing in %s', rc.table_name)
)
from row_copies rc
where rc.kind = 'tenant'
order by rc.table_name;

-- INSERT: a full copy of A's row --------------------------------------------
select is(
  tests.run_as('b_owner', format(
    'insert into public.%1$I select * from jsonb_populate_record(null::public.%1$I, %2$L::jsonb)',
    rc.table_name, rc.row_json)),
  'error:42501',
  format('insert: owner of B cannot insert a row for A into %s', rc.table_name)
)
from row_copies rc
where rc.kind = 'tenant'
order by rc.table_name;

-- UPDATE ----------------------------------------------------------------------
-- Where the role may update a column, RLS must leave 0 rows. Elsewhere the
-- statement is refused outright.
select is(
  tests.run_as('b_owner', format('update public.%1$I set %2$I = %2$I where %3$I = %4$L',
    rc.table_name, coalesce(rc.upd_col, rc.ws_col), rc.ws_col, tests.id('ws_a'))),
  case when rc.upd_col is null then 'error:42501' else 'rows:0' end,
  format('update: owner of B changes no row of A in %s', rc.table_name)
)
from row_copies rc
where rc.kind = 'tenant'
order by rc.table_name;

-- DELETE ----------------------------------------------------------------------
select is(
  tests.run_as('b_owner', format('delete from public.%I where %I = %L', rc.table_name, rc.ws_col, tests.id('ws_a'))),
  case when rc.can_delete then 'rows:0' else 'error:42501' end,
  format('delete: owner of B deletes no row of A in %s', rc.table_name)
)
from row_copies rc
where rc.kind = 'tenant'
order by rc.table_name;

-- Anonymous role: every statement is refused ---------------------------------
select is(
  tests.run_as('anon', format('select 1 from public.%I', r.table_name)),
  'error:42501',
  format('anon cannot select from %s', r.table_name)
)
from tests.table_registry r
order by r.table_name;

select is(
  tests.run_as('anon', format('delete from public.%I', r.table_name)),
  'error:42501',
  format('anon cannot delete from %s', r.table_name)
)
from tests.table_registry r
order by r.table_name;

select is(
  tests.run_as('anon', format(
    'insert into public.%1$I select * from jsonb_populate_record(null::public.%1$I, %2$L::jsonb)',
    rc.table_name, rc.row_json)),
  'error:42501',
  format('anon cannot insert into %s', rc.table_name)
)
from row_copies rc
order by rc.table_name;

select is(
  tests.run_as('anon', format('update public.%1$I set %2$I = %2$I', rc.table_name, rc.ws_col)),
  'error:42501',
  format('anon cannot update %s', rc.table_name)
)
from row_copies rc
order by rc.table_name;

-- Server-only tables: closed to every signed-in user, even the workspace owner
select is(
  tests.run_as('a_owner', format('select 1 from public.%I', r.table_name)),
  'error:42501',
  format('server-only: owner of A cannot select from %s', r.table_name)
)
from tests.table_registry r
where r.kind = 'server'
order by r.table_name;

select is(
  tests.run_as('a_owner', format('delete from public.%I', r.table_name)),
  'error:42501',
  format('server-only: owner of A cannot delete from %s', r.table_name)
)
from tests.table_registry r
where r.kind = 'server'
order by r.table_name;

select is(
  tests.run_as('a_owner', format(
    'insert into public.%1$I select * from jsonb_populate_record(null::public.%1$I, %2$L::jsonb)',
    rc.table_name, rc.row_json)),
  'error:42501',
  format('server-only: owner of A cannot insert into %s', rc.table_name)
)
from row_copies rc
where rc.kind = 'server'
order by rc.table_name;

select is(
  tests.run_as('a_owner', format('update public.%1$I set %2$I = %2$I', rc.table_name, rc.ws_col)),
  'error:42501',
  format('server-only: owner of A cannot update %s', rc.table_name)
)
from row_copies rc
where rc.kind = 'server'
order by rc.table_name;

select is(
  tests.run_as('a_owner', $$insert into public.rate_limit_counters (key, window_start, count) values ('k', now(), 1)$$),
  'error:42501',
  'server-only: owner of A cannot insert into rate_limit_counters'
);

select is(
  tests.run_as('service_role', format('select 1 from public.%I', r.table_name)) like 'rows:%',
  true,
  format('service_role can read %s', r.table_name)
)
from tests.table_registry r
where r.kind = 'server'
order by r.table_name;

-- Targeted inserts with only the columns the role is allowed to write: here
-- the refusal comes from the RLS policy itself, not from a column grant.
select is(
  tests.run_as('b_owner', $$insert into public.posts (workspace_id, author_id, content)
    values (tests.id('ws_a'), tests.id('b_owner'), 'x')$$),
  'error:42501', 'policy: owner of B cannot insert a post into A');

select is(
  tests.run_as('b_owner', $$insert into public.media_assets (workspace_id, uploaded_by, storage_path, file_name, mime_type, kind, size_bytes)
    values (tests.id('ws_a'), tests.id('b_owner'), tests.id('ws_a')::text || '/x/y.png', 'y.png', 'image/png', 'image', 1)$$),
  'error:42501', 'policy: owner of B cannot insert a media asset into A');

select is(
  tests.run_as('b_owner', $$insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by)
    values (tests.id('ws_a'), 'x@test.local', 'viewer', 'hash-x', tests.id('b_owner'))$$),
  'error:42501', 'policy: owner of B cannot invite into A');

select is(
  tests.run_as('b_owner', $$insert into public.automation_workflows (workspace_id, name, trigger_type, created_by)
    values (tests.id('ws_a'), 'x', 'schedule', tests.id('b_owner'))$$),
  'error:42501', 'policy: owner of B cannot create a workflow in A');

select is(
  tests.run_as('b_owner', $$insert into public.post_variants (workspace_id, post_id, social_account_id)
    values (tests.id('ws_a'), tests.id('a_post_editor'), tests.id('a_account2'))$$),
  'error:42501', 'policy: owner of B cannot add a variant to a post of A');

select is(
  tests.run_as('b_owner', $$insert into public.post_media (workspace_id, post_id, media_asset_id, position)
    values (tests.id('ws_a'), tests.id('a_post_editor'), tests.id('a_media_editor'), 5)$$),
  'error:42501', 'policy: owner of B cannot attach media to a post of A');

-- Mixed-tenant rows: own workspace_id, somebody else's parent ---------------
select is(
  tests.run_as('b_owner', $$insert into public.post_variants (workspace_id, post_id, social_account_id)
    values (tests.id('ws_b'), tests.id('a_post_editor'), tests.id('b_account2'))$$) like 'error:%',
  true, 'owner of B cannot hang a variant of workspace B on a post of A');

select is(
  tests.run_as('b_owner', $$insert into public.post_variants (workspace_id, post_id, social_account_id)
    values (tests.id('ws_b'), tests.id('b_post_editor'), tests.id('a_account2'))$$) like 'error:%',
  true, 'owner of B cannot target a social account of A from a post of B');

select is(
  tests.run_as('b_owner', $$insert into public.post_media (workspace_id, post_id, media_asset_id, position)
    values (tests.id('ws_b'), tests.id('b_post_editor'), tests.id('a_media_editor'), 7)$$),
  'error:23503', 'owner of B cannot attach a media asset of A to a post of B (composite foreign key)');

select is(
  tests.run_as('service_role', $$insert into public.scheduled_posts
      (workspace_id, post_id, post_variant_id, social_account_id, scheduled_at, timezone, next_attempt_at)
    values (tests.id('ws_b'), tests.id('a_post_editor'), tests.id('a_variant_editor'), tests.id('a_account'), now(), 'UTC', now())$$),
  'error:23503', 'even the server cannot create a job whose workspace differs from its post (composite foreign key)');

-- A workspace id passed to an RPC is checked inside the function -------------
select is(
  tests.run_as_msg('b_owner', $$select public.create_post_with_variants(tests.id('ws_a'), '{"content": "x"}'::jsonb)$$),
  'error:NOT_FOUND:workspace_not_found', 'rpc: create_post_with_variants hides workspace A from B');
select is(
  tests.run_as_msg('b_owner', $$select public.schedule_post(tests.id('a_post_editor'), now() + interval '1 hour', 'UTC')$$),
  'error:NOT_FOUND:post_not_found', 'rpc: schedule_post hides posts of A from B');
select is(
  tests.run_as_msg('b_owner', $$select public.cancel_scheduled_post(tests.id('a_post_scheduled'))$$),
  'error:NOT_FOUND:post_not_found', 'rpc: cancel_scheduled_post hides posts of A from B');
select is(
  tests.run_as_msg('b_owner', $$select public.set_member_role(tests.id('a_member_viewer'), 'admin')$$),
  'error:NOT_FOUND:member_not_found', 'rpc: set_member_role hides members of A from B');
select is(
  tests.run_as_msg('b_owner', $$select public.remove_member(tests.id('a_member_viewer'))$$),
  'error:NOT_FOUND:member_not_found', 'rpc: remove_member hides members of A from B');
select is(
  tests.run_as_msg('b_owner', $$select public.delete_workspace(tests.id('ws_a'))$$),
  'error:NOT_FOUND:workspace_not_found', 'rpc: delete_workspace hides workspace A from B');
select is(
  tests.run_as_msg('b_owner', $$select * from public.get_workspace_members(tests.id('ws_a'))$$),
  'error:NOT_FOUND:workspace_not_found', 'rpc: get_workspace_members hides workspace A from B');
select is(
  tests.run_as_msg('b_owner', $$select public.retry_post_variant(tests.id('a_variant_editor'))$$),
  'error:NOT_FOUND:variant_not_found', 'rpc: retry_post_variant hides variants of A from B');
select is(
  tests.run_as_msg('b_owner', $$select public.enable_workflow_auto_send(tests.id('a_workflow'), 10)$$),
  'error:NOT_FOUND:workflow_not_found', 'rpc: enable_workflow_auto_send hides workflows of A from B');
select is(
  tests.run_as_msg('b_owner', $$select * from public.get_job_health(tests.id('ws_a'))$$),
  'error:FORBIDDEN:role_not_allowed', 'rpc: get_job_health refuses a workspace the caller does not administer');

select tests.authenticate_as('b_owner');
select is(public.dashboard_summary(tests.id('ws_a')), null, 'rpc: dashboard_summary returns null for workspace A when called by B');
select is(
  (select count(*) from public.analytics_timeseries(tests.id('ws_a'), date '2026-01-01', date '2026-12-31', null)),
  0::bigint, 'rpc: analytics_timeseries returns no rows of A to B');
select tests.clear_authentication();

select * from finish();
rollback;
