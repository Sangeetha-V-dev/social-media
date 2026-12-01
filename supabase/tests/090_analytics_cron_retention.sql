-- analytics_snapshots, prediction_models, prediction_results, the read RPCs,
-- cron invocation, job heartbeats and the retention cleanup.
begin;
select no_plan();

select tests.create_fixtures();

-- ===========================================================================
-- analytics_snapshots / prediction_models / prediction_results: read-only
-- ===========================================================================
select is(tests.run_as(u, format('select 1 from public.%I', t)), 'rows:1', format('%s: %s reads', t, u))
from unnest(array['analytics_snapshots', 'prediction_models', 'prediction_results']) t,
     unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor', 'a_viewer']) u;
select is(tests.run_as('a_owner', format('delete from public.%I', t)), 'error:42501', format('%s: no delete with a user session', t))
from unnest(array['analytics_snapshots', 'prediction_models', 'prediction_results']) t;
select is(tests.run_as('a_owner', $$update public.analytics_snapshots set impressions = 999999$$), 'error:42501',
  'analytics_snapshots: metrics cannot be changed with a user session');
select is(tests.run_as('a_owner', $$update public.prediction_models set evaluation = '{"mae": 0}'$$), 'error:42501',
  'prediction_models: measured quality cannot be changed with a user session');
select is(tests.run_as('a_owner', $$update public.prediction_results set confidence_label = 'high'$$), 'error:42501',
  'prediction_results: confidence cannot be changed with a user session');
select is(tests.run_as('a_owner', $$insert into public.analytics_snapshots (workspace_id, social_account_id, scope, platform, snapshot_date, impressions)
  values (tests.id('ws_a'), tests.id('a_account'), 'account', 'facebook', date '2026-11-02', 1000000)$$), 'error:42501',
  'analytics_snapshots: no insert with a user session');

-- One row per account (or post) per day; later captures update it.
select throws_ok($$insert into public.analytics_snapshots (workspace_id, social_account_id, scope, platform, snapshot_date, impressions)
  values (tests.id('ws_a'), tests.id('a_account'), 'account', 'facebook', date '2026-11-01', 150)$$,
  '23505', null, 'analytics_snapshots: a second account row for the same day is rejected (null post_variant_id is not distinct)');
select is(tests.run_as('service_role', $$insert into public.analytics_snapshots (workspace_id, social_account_id, scope, platform, snapshot_date, impressions)
  values (tests.id('ws_a'), tests.id('a_account'), 'account', 'facebook', date '2026-11-01', 150)
  on conflict (social_account_id, scope, post_variant_id, snapshot_date) do update set impressions = excluded.impressions, captured_at = now()$$),
  'rows:1', 'analytics_snapshots: the server upserts the daily row');
select lives_ok($$insert into public.analytics_snapshots (workspace_id, social_account_id, post_variant_id, scope, platform, snapshot_date, likes)
  values (tests.id('ws_a'), tests.id('a_account'), tests.id('a_variant_editor'), 'post', 'facebook', date '2026-11-01', 7)$$,
  'analytics_snapshots: a post row for the same day is separate');
select throws_ok($$insert into public.analytics_snapshots (workspace_id, social_account_id, scope, platform, snapshot_date)
  values (tests.id('ws_a'), tests.id('a_account'), 'post', 'facebook', date '2026-11-03')$$,
  '23514', null, 'analytics_snapshots: a post row needs a post variant');
select is((select views from public.analytics_snapshots where id = tests.id('a_snapshot')), null,
  'analytics_snapshots: a metric that was not provided stays null (not zero)');

select throws_ok($$insert into public.prediction_models (workspace_id, social_account_id, model_type, version, status, trained_at, training_sample_size, parameters, evaluation)
  values (tests.id('ws_a'), tests.id('a_account'), 'baseline_bucket', 2, 'active', now(), 50, '{}', '{}')$$,
  '23505', null, 'prediction_models: only one active model per account and type');
select lives_ok($$insert into public.prediction_models (workspace_id, social_account_id, model_type, version, status, trained_at, training_sample_size, parameters, evaluation)
  values (tests.id('ws_a'), tests.id('a_account'), 'baseline_bucket', 2, 'retired', now(), 50, '{}', '{}')$$,
  'prediction_models: older versions are kept as retired');
select throws_ok($$insert into public.prediction_models (workspace_id, social_account_id, model_type, version, status, trained_at, training_sample_size, parameters, evaluation)
  values (tests.id('ws_a'), tests.id('a_account'), 'baseline_bucket', 1, 'insufficient_data', now(), 5, '{}', '{}')$$,
  '23505', null, 'prediction_models: version numbers are unique per account and type');
select throws_ok($$delete from public.prediction_models where id = tests.id('a_model')$$,
  '23503', null, 'prediction_models: a model with stored predictions cannot be deleted');
select throws_ok($$insert into public.prediction_results (workspace_id, social_account_id, model_id, features, intervals, sample_size, confidence_label)
  values (tests.id('ws_a'), tests.id('a_account'), tests.id('a_model'), '{}', '{}', 40, 'certain')$$,
  '23514', null, 'prediction_results: confidence_label is low, medium or high');
select throws_ok($$insert into public.prediction_results (workspace_id, social_account_id, model_id, features, intervals, sample_size, confidence_label, high_engagement_probability)
  values (tests.id('ws_a'), tests.id('a_account'), tests.id('a_model'), '{}', '{}', 40, 'low', 1.5)$$,
  '23514', null, 'prediction_results: a probability is between 0 and 1');

-- ===========================================================================
-- analytics_timeseries / dashboard_summary (security invoker)
-- ===========================================================================
insert into public.analytics_snapshots (workspace_id, social_account_id, scope, platform, snapshot_date, impressions, likes, followers, engagement_rate)
values
  (tests.id('ws_a'), tests.id('a_account2'), 'account', 'linkedin', date '2026-11-01', 50, 5, 200, 0.10000),
  (tests.id('ws_a'), tests.id('a_account'),  'account', 'facebook', date '2026-11-02', null, null, 1010, null),
  (tests.id('ws_b'), tests.id('b_account'),  'account', 'facebook', date '2026-11-02', 777, 77, 7, null);

select tests.authenticate_as('a_viewer');
select is(
  (select row(t.accounts_reporting, t.impressions, t.likes, t.followers, t.views, t.avg_engagement_rate)::text
   from public.analytics_timeseries(tests.id('ws_a'), date '2026-11-01', date '2026-11-30', null) t
   where t.snapshot_date = date '2026-11-01'),
  row(2, 150, 5, 1200, null::bigint, 0.10000)::text,
  'analytics_timeseries: sums the accounts per day; a metric nobody reported stays null');
select is(
  (select row(t.impressions, t.followers)::text
   from public.analytics_timeseries(tests.id('ws_a'), date '2026-11-01', date '2026-11-30', null) t
   where t.snapshot_date = date '2026-11-02'),
  row(null::bigint, 1010)::text, 'analytics_timeseries: missing impressions are null, never zero, and B''s rows are not mixed in');
select is(
  (select count(*) from public.analytics_timeseries(tests.id('ws_a'), date '2026-11-01', date '2026-11-30', null)),
  2::bigint, 'analytics_timeseries: only days that have data');
select is(
  (select t.impressions from public.analytics_timeseries(tests.id('ws_a'), date '2026-11-01', date '2026-11-01', array[tests.id('a_account2')]) t),
  50::bigint, 'analytics_timeseries: filters by account');
select is(
  (select count(*) from public.analytics_timeseries(tests.id('ws_a'), date '2026-11-01', date '2026-11-30', array[tests.id('b_account')])),
  0::bigint, 'analytics_timeseries: an account id of another workspace returns nothing');
select is(
  (select count(*) from public.analytics_timeseries(tests.id('ws_b'), date '2026-11-01', date '2026-11-30', null)),
  0::bigint, 'analytics_timeseries: another workspace returns nothing');

select is(
  (select jsonb_object_agg(k, public.dashboard_summary(tests.id('ws_a')) -> k)
   from unnest(array['posts_draft', 'posts_scheduled', 'accounts_connected', 'comments_new', 'conversations_open',
                     'ai_replies_pending_approval', 'notifications_unread', 'posts_failed']) k),
  '{"posts_draft": 2, "posts_scheduled": 1, "accounts_connected": 2, "comments_new": 1, "conversations_open": 1,
    "ai_replies_pending_approval": 1, "notifications_unread": 1, "posts_failed": 0}'::jsonb,
  'dashboard_summary: counts for the stat cards');
select is(public.dashboard_summary(tests.id('ws_b')), null, 'dashboard_summary: null for a workspace the caller is not in');
select tests.clear_authentication();
select is(tests.run_as_msg('anon', $$select public.dashboard_summary(tests.id('ws_a'))$$) like 'error:permission denied%',
  true, 'dashboard_summary: anon cannot call it');
select is(tests.run_as_msg('anon', $$select * from public.analytics_timeseries(tests.id('ws_a'), current_date, current_date, null)$$) like 'error:permission denied%',
  true, 'analytics_timeseries: anon cannot call it');

-- ===========================================================================
-- Cron invocation: URL and secret come from Vault at run time
-- ===========================================================================
delete from vault.secrets where name in ('app_base_url', 'cron_secret');
select is(private.invoke_cron_route('/api/cron/publish'), null, 'cron: without Vault secrets the job is a safe no-op');
select vault.create_secret('http://127.0.0.1:9', 'app_base_url', 'pgTAP only');
select is(private.invoke_cron_route('/api/cron/publish'), null, 'cron: still a no-op with only the URL');
select vault.create_secret('pgtap-not-a-real-secret', 'cron_secret', 'pgTAP only');
select isnt(private.invoke_cron_route('/api/cron/publish'), null, 'cron: with both secrets a request is queued');
select is(
  (select row(q.method, q.url, q.headers ->> 'Authorization', q.timeout_milliseconds)::text
   from net.http_request_queue q order by q.id desc limit 1),
  row('POST', 'http://127.0.0.1:9/api/cron/publish', 'Bearer pgtap-not-a-real-secret', 5000)::text,
  'cron: POST <base>/api/cron/publish with the bearer secret and a 5 s timeout');
select throws_ok($$select private.invoke_cron_route('https://evil.example/steal')$$, '22023', 'VALIDATION',
  'cron: only /api/cron/* paths can be called');
select throws_ok($$select private.invoke_cron_route('/api/other')$$, '22023', 'VALIDATION', 'cron: other paths are refused');
select is(tests.run_as_msg('a_owner', $$select private.invoke_cron_route('/api/cron/publish')$$) like 'error:permission denied%',
  true, 'cron: not callable with a user session');
select is(
  (select count(*) from cron.job j where j.command not like '%private.invoke_cron_route(''/api/cron/%'),
  0::bigint, 'cron: every job goes through private.invoke_cron_route');

-- ===========================================================================
-- Job heartbeats and the admin health view
-- ===========================================================================
select is(tests.run_as_msg('a_owner', $$select public.start_job_run('publish', gen_random_uuid())$$) like 'error:permission denied%',
  true, 'heartbeats: start_job_run is not callable with a user session');
select is(tests.run_as_msg('a_owner', $$select 1 from private.job_heartbeats$$) like 'error:permission denied%',
  true, 'heartbeats: the table is not readable with a user session');

select tests.authenticate_as('service_role');
select public.start_job_run('publish', '11111111-1111-4111-8111-111111111111');
select public.finish_job_run('11111111-1111-4111-8111-111111111111', 'succeeded', '{"claimed": 3, "succeeded": 3, "failed": 0}'::jsonb);
select public.start_job_run('publish', '22222222-2222-4222-8222-222222222222');
select public.start_job_run('publish', '22222222-2222-4222-8222-222222222222');
select public.start_job_run('cleanup', '33333333-3333-4333-8333-333333333333');
select public.finish_job_run('33333333-3333-4333-8333-333333333333', 'failed', '{}'::jsonb, 'boom');
select tests.clear_authentication();
update private.job_heartbeats set started_at = now() - interval '5 minutes', finished_at = now() - interval '5 minutes'
where run_id = '11111111-1111-4111-8111-111111111111';

select is((select count(*) from private.job_heartbeats), 3::bigint, 'heartbeats: a run id is recorded once');
select throws_ok($$select public.finish_job_run(gen_random_uuid(), 'succeeded')$$, 'P0002', 'NOT_FOUND', 'heartbeats: unknown run');
select throws_ok($$select public.finish_job_run('22222222-2222-4222-8222-222222222222', 'exploded')$$, '22023', 'VALIDATION', 'heartbeats: unknown status');

select is(tests.run_as_msg(u, $$select * from public.get_job_health(tests.id('ws_a'))$$), expected, format('get_job_health: by %s -> %s', u, expected))
from (values ('a_owner', 'rows:2'), ('a_admin', 'rows:2'),
             ('a_editor', 'error:FORBIDDEN:role_not_allowed'), ('a_viewer', 'error:FORBIDDEN:role_not_allowed')) t (u, expected);
select tests.authenticate_as('a_admin');
select is(
  (select row(h.status, h.run_id, h.last_succeeded_at is not null)::text from public.get_job_health(tests.id('ws_a')) h where h.job_name = 'publish'),
  row('running', '22222222-2222-4222-8222-222222222222'::uuid, true)::text,
  'get_job_health: latest run per job, plus when it last succeeded');
select is(
  (select row(h.status, h.error_message, h.last_succeeded_at)::text from public.get_job_health(tests.id('ws_a')) h where h.job_name = 'cleanup'),
  row('failed', 'boom', null::timestamptz)::text, 'get_job_health: a job that never succeeded shows no success time');
select tests.clear_authentication();

-- ===========================================================================
-- Retention cleanup
-- ===========================================================================
select is(tests.run_as_msg('a_owner', $$select public.run_retention_cleanup()$$) like 'error:permission denied%',
  true, 'cleanup: not callable with a user session');

update public.workspace_invitations set expires_at = now() - interval '1 hour' where id = tests.id('a_invitation');
update public.ai_reply_suggestions set expires_at = now() - interval '1 hour' where id = tests.id('a_suggestion');
update public.oauth_states set expires_at = now() - interval '2 days' where id = tests.id('a_oauth_state');
insert into public.rate_limit_counters (key, window_start, count) values ('old', now() - interval '2 days', 1), ('fresh', now(), 1);
update public.webhook_events set received_at = now() - interval '31 days' where id = tests.id('a_webhook_event');
update public.publishing_attempts set started_at = now() - interval '13 months' where id = tests.id('a_attempt');
update public.automation_runs set created_at = now() - interval '13 months' where id = tests.id('a_run');
update private.job_heartbeats set started_at = now() - interval '15 days' where run_id = '33333333-3333-4333-8333-333333333333';
insert into public.activity_logs (workspace_id, actor_type, action, created_at)
values (tests.id('ws_a'), 'system', 'old.entry', now() - interval '25 months');

select tests.authenticate_as('service_role');
create temporary table cleanup_result on commit drop as select public.run_retention_cleanup() as result;
select tests.clear_authentication();

select is(
  (select result - 'cron_job_run_details_deleted' - 'net_http_responses_deleted' from cleanup_result),
  '{"invitations_expired": 1, "ai_suggestions_expired": 1, "oauth_states_deleted": 1, "rate_limit_counters_deleted": 1,
    "webhook_events_deleted": 1, "publishing_attempts_deleted": 1, "automation_runs_deleted": 1,
    "job_heartbeats_deleted": 1, "activity_logs_deleted": 1}'::jsonb,
  'cleanup: applies every retention rule and reports the counts');
select is((select status from public.workspace_invitations where id = tests.id('a_invitation')), 'expired', 'cleanup: overdue invitations expire');
select is((select status from public.ai_reply_suggestions where id = tests.id('a_suggestion')), 'expired', 'cleanup: overdue AI suggestions expire');
select is((select status from public.workspace_invitations where id = tests.id('b_invitation')), 'pending', 'cleanup: valid invitations are untouched');
select is((select count(*) from public.oauth_states), 1::bigint, 'cleanup: fresh OAuth states are kept');
select is((select count(*) from public.rate_limit_counters where key = 'fresh'), 1::bigint, 'cleanup: current rate-limit windows are kept');
select is((select count(*) from public.activity_logs where workspace_id = tests.id('ws_a') and action = 'workspace.created'), 1::bigint,
  'cleanup: audit rows younger than 24 months are kept');
select is((select count(*) from public.publishing_attempts where id = tests.id('b_attempt')), 1::bigint, 'cleanup: recent publishing attempts are kept');

select * from finish();
rollback;
