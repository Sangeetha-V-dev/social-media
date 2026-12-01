-- Catalog-level checks: nothing in `public` can be added without RLS, grants
-- and a place in the test registry.
begin;
select no_plan();

-- 1. RLS on every table -----------------------------------------------------
select is(
  (select coalesce(string_agg(c.relname, ', ' order by c.relname), '')
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity),
  '',
  'every table in public has row level security enabled'
);

select is(
  (select c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'private' and c.relname = 'job_heartbeats'),
  true,
  'private.job_heartbeats has row level security enabled'
);

-- 2. Every table is known to the test suite ----------------------------------
select is(
  (select coalesce(string_agg(c.relname, ', ' order by c.relname), '')
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p')
     and c.relname not in (select table_name from tests.table_registry)),
  '',
  'every table in public is listed in tests.table_registry (and so covered by the isolation tests)'
);

select is(
  (select coalesce(string_agg(r.table_name, ', ' order by r.table_name), '')
   from tests.table_registry r
   where to_regclass('public.' || r.table_name) is null),
  '',
  'tests.table_registry lists no table that does not exist'
);

select is(
  (select count(*) from tests.table_registry),
  29::bigint,
  'public has the 29 documented tables (the 30th, job_heartbeats, is in private)'
);

-- 3. Tenant tables carry workspace_id ---------------------------------------
select is(
  (select coalesce(string_agg(r.table_name, ', ' order by r.table_name), '')
   from tests.table_registry r
   where r.kind = 'tenant' and r.table_name <> 'workspaces'
     and not exists (
       select 1 from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = r.table_name
         and c.column_name = 'workspace_id' and c.is_nullable = 'NO'
     )
     and r.table_name <> 'activity_logs'),
  '',
  'every tenant table has a NOT NULL workspace_id (activity_logs allows null for account-level events)'
);

-- 4. Nothing for anon ---------------------------------------------------------
select is(
  (select coalesce(string_agg(c.relname, ', ' order by c.relname), '')
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p')
     and (
       has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger')
       or has_any_column_privilege('anon', c.oid, 'select, insert, update, references')
     )),
  '',
  'anon holds no privilege on any table in public'
);

select is(
  (select coalesce(string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text), '')
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private')
     and has_function_privilege('anon', p.oid, 'execute')),
  '',
  'anon cannot execute any function in public or private'
);

select is(
  has_schema_privilege('anon', 'private', 'usage'),
  false,
  'anon has no usage on the private schema'
);

-- 5. Server-only tables ------------------------------------------------------
select is(
  (select coalesce(string_agg(r.table_name, ', ' order by r.table_name), '')
   from tests.table_registry r
   where r.kind = 'server'
     and (
       has_table_privilege('authenticated', ('public.' || r.table_name)::regclass,
                           'select, insert, update, delete, truncate, references, trigger')
       or has_any_column_privilege('authenticated', ('public.' || r.table_name)::regclass,
                                   'select, insert, update, references')
     )),
  '',
  'authenticated holds no privilege on the server-only tables'
);

select is(
  (select count(*) from pg_policies pol
   where pol.schemaname = 'public'
     and pol.tablename in (select table_name from tests.table_registry where kind = 'server')),
  0::bigint,
  'server-only tables have no policies'
);

select is(
  has_table_privilege('authenticated', 'private.job_heartbeats', 'select, insert, update, delete'),
  false,
  'authenticated holds no privilege on private.job_heartbeats'
);

select is(
  (select coalesce(string_agg(r.table_name, ', ' order by r.table_name), '')
   from tests.table_registry r
   where not has_table_privilege('service_role', ('public.' || r.table_name)::regclass, 'select, insert, update, delete')),
  '',
  'service_role can read and write every table'
);

-- 6. Policy shape ------------------------------------------------------------
select is(
  (select coalesce(string_agg(pol.tablename || '.' || pol.policyname, ', '), '')
   from pg_policies pol
   where pol.schemaname = 'public' and pol.roles <> '{authenticated}'::name[]),
  '',
  'every policy in public is "to authenticated" only'
);

select is(
  (select coalesce(string_agg(pol.tablename || '.' || pol.policyname, ', '), '')
   from pg_policies pol
   where pol.schemaname = 'public' and pol.cmd = 'ALL'),
  '',
  'policies are written per operation (no "for all")'
);

select is(
  (select coalesce(string_agg(pol.tablename || '.' || pol.policyname, ', '), '')
   from pg_policies pol
   cross join lateral (select coalesce(pol.qual, '') || ' ' || coalesce(pol.with_check, '') as body) b
   where pol.schemaname in ('public', 'storage', 'realtime')
     and (pol.policyname like 'media_%' or pol.policyname like 'avatars_%'
          or pol.policyname like 'socialflow_%' or pol.schemaname = 'public')
     -- number of "auth.uid()" <> number of "SELECT auth.uid()"
     and (length(b.body) - length(replace(b.body, 'auth.uid()', ''))) / length('auth.uid()')
         <> (length(b.body) - length(replace(b.body, 'SELECT auth.uid()', ''))) / length('SELECT auth.uid()')),
  '',
  'every auth.uid() inside a policy is wrapped as (select auth.uid())'
);

select is(
  (select coalesce(string_agg(pol.tablename || '.' || pol.policyname, ', '), '')
   from pg_policies pol
   where pol.schemaname = 'public' and pol.cmd = 'UPDATE'
     and (pol.qual is null or pol.with_check is null)),
  '',
  'every update policy has both using and with check'
);

select is(
  (select coalesce(string_agg(r.table_name, ', ' order by r.table_name), '')
   from tests.table_registry r
   where r.kind in ('tenant', 'global')
     and not exists (
       select 1 from pg_policies pol
       where pol.schemaname = 'public' and pol.tablename = r.table_name and pol.cmd = 'SELECT'
     )),
  '',
  'every browser-readable table has a select policy'
);

-- 7. Functions ----------------------------------------------------------------
select is(
  (select coalesce(string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text), '')
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private')
     and not exists (
       select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) cfg
       where cfg in ('search_path=""', 'search_path=')
     )),
  '',
  'every function in public and private pins search_path to empty'
);

select is(
  (select coalesce(string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text), '')
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in (
       'claim_due_publish_jobs', 'complete_publish_job', 'fail_publish_job', 'continue_publish_job',
       'mark_publish_job_needs_verification', 'release_publish_jobs', 'fail_missed_publish_jobs',
       'claim_automation_runs', 'finish_automation_run', 'increment_usage', 'check_rate_limit',
       'start_job_run', 'finish_job_run', 'run_retention_cleanup')
     and (has_function_privilege('authenticated', p.oid, 'execute')
          or not has_function_privilege('service_role', p.oid, 'execute'))),
  '',
  'worker wrappers are executable by service_role and not by authenticated'
);

select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in (
       'claim_due_publish_jobs', 'complete_publish_job', 'fail_publish_job', 'continue_publish_job',
       'mark_publish_job_needs_verification', 'release_publish_jobs', 'fail_missed_publish_jobs',
       'claim_automation_runs', 'finish_automation_run', 'increment_usage', 'check_rate_limit',
       'start_job_run', 'finish_job_run', 'run_retention_cleanup')),
  14::bigint,
  'all 14 worker wrappers exist'
);

-- Only the helpers that policies, constraints and triggers need are callable.
select is(
  (select coalesce(string_agg(p.proname, ', ' order by p.proname), '')
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'private' and has_function_privilege('authenticated', p.oid, 'execute')),
  'actions_send_externally, ai_reply_suggestions_guard, assert_automation_slot, assert_member_seat, '
    || 'audit_user_write, has_workspace_role, media_upload_reserved, plan_limit, posts_guard_status, '
    || 'realtime_topic_allowed, try_uuid, user_can_edit_post, user_workspace_ids, user_workspace_ids_with_role',
  'authenticated can execute only the policy helpers in private'
);

select is(
  (select coalesce(string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text), '')
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in (
       'create_workspace', 'accept_invitation', 'set_member_role', 'remove_member', 'delete_workspace',
       'get_workspace_members', 'create_post_with_variants', 'schedule_post', 'reschedule_post',
       'cancel_scheduled_post', 'retry_post_variant', 'resolve_variant_verification',
       'dashboard_summary', 'analytics_timeseries', 'enable_workflow_auto_send',
       'disable_workflow_auto_send', 'get_job_health', 'approve_post', 'reject_post')
     and not has_function_privilege('authenticated', p.oid, 'execute')),
  '',
  'user RPCs are executable by authenticated'
);

-- 8. Indexes -----------------------------------------------------------------
-- Every foreign key has a full (non-partial) index that starts with one of its
-- columns. For the composite (workspace_id, x) keys the index must start with x.
select is(
  (select coalesce(string_agg(con.conrelid::regclass::text || '.' || con.conname, ', ' order by con.conname), '')
   from pg_constraint con
   join pg_namespace n on n.oid = con.connamespace
   where n.nspname = 'public' and con.contype = 'f'
     and not exists (
       select 1
       from pg_index i
       join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
       where i.indrelid = con.conrelid
         and i.indpred is null
         and i.indkey[0] = any (con.conkey)
         and (cardinality(con.conkey) = 1 or a.attname <> 'workspace_id')
     )),
  '',
  'every foreign key is backed by an index'
);

select is(
  (select coalesce(string_agg(r.table_name, ', ' order by r.table_name), '')
   from tests.table_registry r
   where r.ws_col = 'workspace_id'
     and not exists (
       select 1
       from pg_index i
       join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
       where i.indrelid = ('public.' || r.table_name)::regclass
         and i.indpred is null
         and a.attname = 'workspace_id'
     )),
  '',
  'every table with a workspace_id policy column has an index that starts with workspace_id'
);

-- 9. Storage and cron --------------------------------------------------------
select is((select public from storage.buckets where id = 'media'), false, 'bucket media is private');
select is((select public from storage.buckets where id = 'avatars'), true, 'bucket avatars is public');
select isnt((select file_size_limit from storage.buckets where id = 'media'), null, 'bucket media has a size limit');
select isnt((select allowed_mime_types from storage.buckets where id = 'avatars'), null, 'bucket avatars restricts MIME types');

select is(
  (select string_agg(j.jobname, ', ' order by j.jobname) from cron.job j),
  'cleanup, publish-due-posts, refresh-tokens, run-automations, sync-analytics, sync-engagement, train-predictions',
  'the seven cron jobs are scheduled'
);

select is(
  (select count(*) from cron.job j
   where j.command ~* '(bearer|secret|https?://)'),
  0::bigint,
  'no cron job command contains a URL or a secret'
);

select * from finish();
rollback;
