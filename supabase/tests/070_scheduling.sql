-- scheduled_posts, publishing_attempts, the scheduling RPCs and the worker
-- functions (claim, complete, fail, continue, verify, release, missed window).
--
-- Note on concurrency: pgTAP runs in one session, so "two workers at the same
-- time" is covered here as two claims in a row (the second must not see what
-- the first took). Real parallel calls are an integration test
-- (TESTING_STRATEGY.md 3.2: cron route called 10 times in parallel).
begin;
select no_plan();

select tests.create_fixtures();

-- ===========================================================================
-- Direct writes are closed
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.scheduled_posts$$), 'rows:1', format('scheduled_posts: %s reads the queue', u))
from unnest(array['a_owner', 'a_viewer']) u;
select is(tests.run_as('a_owner', $$insert into public.scheduled_posts
    (workspace_id, post_id, post_variant_id, social_account_id, scheduled_at, timezone, next_attempt_at)
  values (tests.id('ws_a'), tests.id('a_post_editor'), tests.id('a_variant_editor'), tests.id('a_account'), now(), 'UTC', now())$$),
  'error:42501', 'scheduled_posts: no direct insert (schedule_post only)');
select is(tests.run_as('a_owner', $$update public.scheduled_posts set status = 'completed'$$), 'error:42501', 'scheduled_posts: no direct update');
select is(tests.run_as('a_owner', $$delete from public.scheduled_posts$$), 'error:42501', 'scheduled_posts: no direct delete');

select is(tests.run_as_msg(u, format('select public.%s', f)) like 'error:permission denied%', true,
  format('worker function is closed to %s: %s', u, f))
from unnest(array['a_owner', 'anon']) u,
     unnest(array[
       $$claim_due_publish_jobs(10, 'w', 360)$$,
       $$complete_publish_job(tests.id('a_job'), 'x', 'y')$$,
       $$fail_publish_job(tests.id('a_job'), 'network', 'x', null)$$,
       $$continue_publish_job(tests.id('a_job'), '{}'::jsonb, now())$$,
       $$mark_publish_job_needs_verification(tests.id('a_job'), 'x')$$,
       $$release_publish_jobs(array[tests.id('a_job')], 'w')$$,
       $$fail_missed_publish_jobs(24)$$]) f;

-- ===========================================================================
-- schedule_post: refusals
-- ===========================================================================
select is(tests.run_as_msg('anon', $$select public.schedule_post(tests.id('a_post_editor'), now() + interval '1 hour', 'UTC')$$) like 'error:permission denied%',
  true, 'schedule_post: anon cannot call it');
select is(tests.run_as_msg(u, $$select public.schedule_post(tests.id('a_post_editor'), now() + interval '1 hour', 'UTC')$$),
  expected, format('schedule_post: by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:1'),
             ('a_contributor', 'error:FORBIDDEN:role_not_allowed'),
             ('a_viewer', 'error:FORBIDDEN:role_not_allowed'),
             ('outsider', 'error:NOT_FOUND:post_not_found'),
             ('service_role', 'rows:1')) t (u, expected);
select is(tests.run_as_msg('a_contributor', $$select public.schedule_post(tests.id('a_post_contributor'), now() + interval '1 hour', 'UTC')$$),
  'error:FORBIDDEN:role_not_allowed', 'schedule_post: a contributor cannot schedule even the own post');
select is(tests.run_as_msg('a_editor', $$select public.schedule_post(gen_random_uuid(), now() + interval '1 hour', 'UTC')$$),
  'error:NOT_FOUND:post_not_found', 'schedule_post: unknown post');
select is(tests.run_as_msg('a_editor', $$select public.schedule_post(tests.id('a_post_editor'), now() - interval '1 hour', 'UTC')$$),
  'error:VALIDATION:scheduled_at_in_past', 'schedule_post: a time in the past is refused');
select is(tests.run_as_msg('a_editor', $$select public.schedule_post(tests.id('a_post_editor'), null, 'UTC')$$),
  'error:VALIDATION:scheduled_at_in_past', 'schedule_post: a time is required');
select is(tests.run_as_msg('a_editor', $$select public.schedule_post(tests.id('a_post_editor'), now() + interval '1 hour', 'Mars/Olympus')$$),
  'error:VALIDATION:timezone_unknown', 'schedule_post: unknown timezone');
select is(tests.run_as_msg('a_editor', $$select public.schedule_post(tests.id('a_post_scheduled'), now() + interval '1 hour', 'UTC')$$),
  'error:CONFLICT:post_not_schedulable', 'schedule_post: an already scheduled post is refused');

update public.posts set deleted_at = now() where id = tests.id('a_post_editor');
select is(tests.run_as_msg('a_editor', $$select public.schedule_post(tests.id('a_post_editor'), now() + interval '1 hour', 'UTC')$$),
  'error:NOT_FOUND:post_not_found', 'schedule_post: a deleted post is refused');
update public.posts set deleted_at = null where id = tests.id('a_post_editor');

update public.social_accounts set status = 'needs_reauth' where id = tests.id('a_account');
select is(tests.run_as_msg('a_editor', $$select public.schedule_post(tests.id('a_post_editor'), now() + interval '1 hour', 'UTC')$$),
  'error:CONFLICT:account_not_ready', 'schedule_post: refused while an account needs a reconnect');
update public.social_accounts set status = 'active' where id = tests.id('a_account');

insert into public.posts (id, workspace_id, author_id, content)
values (tests.remember('a_post_empty', gen_random_uuid()), tests.id('ws_a'), tests.id('a_editor'), 'no variants');
select is(tests.run_as_msg('a_editor', $$select public.schedule_post(tests.id('a_post_empty'), now() + interval '1 hour', 'UTC')$$),
  'error:VALIDATION:no_variants_to_schedule', 'schedule_post: a post without variants is refused');

-- Plan limit (free plan: 30 scheduled posts per month).
insert into public.usage_counters (workspace_id, period_start, metric, value)
values (tests.id('ws_a'), (date_trunc('month', now() at time zone 'UTC'))::date, 'scheduled_posts', 30);
select is(tests.run_as_msg('a_editor', $$select public.schedule_post(tests.id('a_post_editor'), now() + interval '1 hour', 'UTC')$$),
  'error:LIMIT_REACHED:max_scheduled_posts_per_month', 'schedule_post: the plan limit is enforced');
update public.usage_counters set value = 29 where workspace_id = tests.id('ws_a') and metric = 'scheduled_posts';
select is(tests.run_as_msg('a_editor', $$select public.schedule_post(tests.id('a_post_editor'), now() + interval '1 hour', 'UTC')$$),
  'rows:1', 'schedule_post: the last post inside the limit is accepted');
delete from public.usage_counters where workspace_id = tests.id('ws_a') and metric = 'scheduled_posts';

-- ===========================================================================
-- schedule_post: happy path
-- ===========================================================================
select is(tests.exec_as('a_editor', $$select public.schedule_post(tests.id('a_post_editor'), date_trunc('second', now()) + interval '1 hour', 'Europe/Berlin')$$),
  'rows:1', 'schedule_post: happy path');
select is(
  (select row(p.status, p.timezone, p.scheduled_at = date_trunc('second', now()) + interval '1 hour')::text
   from public.posts p where p.id = tests.id('a_post_editor')),
  row('scheduled', 'Europe/Berlin', true)::text, 'schedule_post: the post is scheduled with time and zone');
select is((select status from public.post_variants where id = tests.id('a_variant_editor')), 'scheduled',
  'schedule_post: the variant is scheduled');
select is(
  (select row(sp.status, sp.attempt_count, sp.max_attempts, sp.next_attempt_at = sp.scheduled_at, sp.timezone,
              sp.created_by, sp.social_account_id, sp.workspace_id)::text
   from public.scheduled_posts sp where sp.post_variant_id = tests.id('a_variant_editor')),
  row('pending', 0, 5, true, 'Europe/Berlin', tests.id('a_editor'), tests.id('a_account'), tests.id('ws_a'))::text,
  'schedule_post: one pending job per variant, next_attempt_at = scheduled_at');
select is(
  (select value from public.usage_counters where workspace_id = tests.id('ws_a') and metric = 'scheduled_posts'),
  1::bigint, 'schedule_post: counts one scheduled post against the plan');
select tests.remember('j1', (select id from public.scheduled_posts where post_variant_id = tests.id('a_variant_editor')));

-- One active job per variant (partial unique index)
select throws_ok($$insert into public.scheduled_posts
    (workspace_id, post_id, post_variant_id, social_account_id, scheduled_at, timezone, next_attempt_at)
  values (tests.id('ws_a'), tests.id('a_post_editor'), tests.id('a_variant_editor'), tests.id('a_account'), now(), 'UTC', now())$$,
  '23505', null, 'one active job per variant: a second pending job is rejected');
select throws_ok(format($$insert into public.scheduled_posts
    (workspace_id, post_id, post_variant_id, social_account_id, scheduled_at, timezone, next_attempt_at, status)
  values (tests.id('ws_a'), tests.id('a_post_editor'), tests.id('a_variant_editor'), tests.id('a_account'), now(), 'UTC', now(), %L)$$, s),
  '23505', null, format('one active job per variant: a second job in status %s is rejected', s))
from unnest(array['processing', 'retry_wait', 'needs_verification']) s;
select lives_ok(format($$insert into public.scheduled_posts
    (workspace_id, post_id, post_variant_id, social_account_id, scheduled_at, timezone, next_attempt_at, status)
  values (tests.id('ws_a'), tests.id('a_post_editor'), tests.id('a_variant_editor'), tests.id('a_account'), now(), 'UTC', now(), %L)$$, s),
  format('one active job per variant: closed jobs (%s) may pile up as history', s))
from unnest(array['completed', 'failed', 'cancelled']) s;
delete from public.scheduled_posts where post_variant_id = tests.id('a_variant_editor') and status in ('completed', 'failed', 'cancelled');
select throws_ok($$update public.scheduled_posts set idempotency_key = (select idempotency_key from public.scheduled_posts where id = tests.id('j1'))
  where id = tests.id('a_job')$$, '23505', null, 'idempotency_key is unique');

-- ===========================================================================
-- reschedule_post
-- ===========================================================================
select is(tests.run_as_msg(u, $$select public.reschedule_post(tests.id('a_post_editor'), now() + interval '3 hours', 'UTC')$$),
  expected, format('reschedule_post: by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:1'),
             ('a_contributor', 'error:FORBIDDEN:role_not_allowed'),
             ('a_viewer', 'error:FORBIDDEN:role_not_allowed')) t (u, expected);
select is(tests.run_as_msg('a_editor', $$select public.reschedule_post(tests.id('a_post_editor'), now() - interval '3 hours', 'UTC')$$),
  'error:VALIDATION:scheduled_at_in_past', 'reschedule_post: a time in the past is refused');
select is(tests.run_as_msg('a_editor', $$select public.reschedule_post(tests.id('a_post_contributor'), now() + interval '3 hours', 'UTC')$$),
  'error:CONFLICT:no_pending_jobs', 'reschedule_post: a post that is not scheduled is refused');
select is(tests.exec_as('a_editor', $$select public.reschedule_post(tests.id('a_post_editor'), date_trunc('second', now()) + interval '2 hours', 'Asia/Kolkata')$$),
  'rows:1', 'reschedule_post: happy path');
select is(
  (select row(sp.scheduled_at = date_trunc('second', now()) + interval '2 hours', sp.next_attempt_at = sp.scheduled_at, sp.timezone, sp.status)::text
   from public.scheduled_posts sp where sp.id = tests.id('j1')),
  row(true, true, 'Asia/Kolkata', 'pending')::text, 'reschedule_post: the pending job moved');
select is(
  (select row(p.scheduled_at = date_trunc('second', now()) + interval '2 hours', p.timezone)::text from public.posts p where p.id = tests.id('a_post_editor')),
  row(true, 'Asia/Kolkata')::text, 'reschedule_post: the post shows the new time');

-- ===========================================================================
-- cancel_scheduled_post (before claim)
-- ===========================================================================
select is(tests.run_as_msg(u, $$select public.cancel_scheduled_post(tests.id('a_post_scheduled'))$$),
  expected, format('cancel_scheduled_post: by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:1'),
             ('a_contributor', 'error:FORBIDDEN:role_not_allowed'),
             ('a_viewer', 'error:FORBIDDEN:role_not_allowed')) t (u, expected);
select is(tests.run_as_msg('a_editor', $$select public.cancel_scheduled_post(tests.id('a_post_contributor'))$$),
  'error:CONFLICT:nothing_to_cancel', 'cancel_scheduled_post: nothing to cancel on a draft');
select is(tests.exec_as('a_editor', $$select public.cancel_scheduled_post(tests.id('a_post_scheduled'))$$),
  'rows:1', 'cancel_scheduled_post: before claim -> cancelled');
select is((select status from public.scheduled_posts where id = tests.id('a_job')), 'cancelled', 'cancel: the job is cancelled');
select is((select status from public.post_variants where id = tests.id('a_variant_scheduled')), 'pending', 'cancel: the variant is pending again');
select is(
  (select row(p.status, p.scheduled_at)::text from public.posts p where p.id = tests.id('a_post_scheduled')),
  row('draft', null::timestamptz)::text, 'cancel: the post is a draft again');
select is(
  (select value from public.usage_counters where workspace_id = tests.id('ws_a') and metric = 'scheduled_posts'),
  0::bigint, 'cancel: an unattempted post gives its plan allowance back');

-- ===========================================================================
-- claim_due_publish_jobs
-- ===========================================================================
select is(tests.exec_as('a_editor', $$select public.schedule_post(tests.id('a_post_contributor'), now(), 'UTC')$$),
  'rows:1', 'schedule_post: "publish now" (scheduled_at = now()) is accepted');
select tests.remember('j2', (select id from public.scheduled_posts where post_variant_id = tests.id('a_variant_contributor')));

-- j1 is the oldest due job, j2 the next; the job of workspace B is due tomorrow.
update public.scheduled_posts set scheduled_at = now() - interval '10 minutes', next_attempt_at = now() - interval '10 minutes' where id = tests.id('j1');
update public.scheduled_posts set scheduled_at = now() - interval '5 minutes', next_attempt_at = now() - interval '5 minutes' where id = tests.id('j2');

create temporary table claim_1 on commit drop as select * from public.claim_due_publish_jobs(1, 'worker-1', 360);
create temporary table claim_2 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-2', 360);
create temporary table claim_3 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-3', 360);

select is((select count(*) from claim_1), 1::bigint, 'claim: the batch size is respected');
select is((select id from claim_1), tests.id('j1'), 'claim: the oldest due job comes first');
select is((select array_agg(id) from claim_2), array[tests.id('j2')], 'claim: the second worker gets the remaining due job');
select is((select count(*) from claim_1 c1 join claim_2 c2 on c2.id = c1.id), 0::bigint, 'claim: no job is handed out twice');
select is((select count(*) from claim_3), 0::bigint, 'claim: nothing is left for a third worker');
select is(
  (select row(c.status, c.locked_by, c.attempt_count, c.locked_at is not null,
              c.lock_expires_at between now() + interval '359 seconds' and now() + interval '361 seconds')::text
   from claim_1 c),
  row('processing', 'worker-1', 1, true, true)::text, 'claim: the returned job is processing, locked and counted');
select is(
  (select row(sp.status, sp.locked_by, sp.attempt_count)::text from public.scheduled_posts sp where sp.id = tests.id('j2')),
  row('processing', 'worker-2', 1)::text, 'claim: the lock is stored');
select is((select status from public.post_variants where id = tests.id('a_variant_editor')), 'publishing', 'claim: the variant is publishing');
select is((select status from public.posts where id = tests.id('a_post_editor')), 'publishing', 'claim: the post is publishing');
select is((select status from public.scheduled_posts where id = tests.id('b_job')), 'pending', 'claim: a job that is not due stays pending');

-- A job in processing cannot be cancelled or moved.
select is(tests.run_as_msg('a_editor', $$select public.cancel_scheduled_post(tests.id('a_post_editor'))$$),
  'error:CONFLICT:job_processing', 'cancel_scheduled_post: after claim -> CONFLICT');
select is(tests.run_as_msg('a_editor', $$select public.reschedule_post(tests.id('a_post_editor'), now() + interval '3 hours', 'UTC')$$),
  'error:CONFLICT:no_pending_jobs', 'reschedule_post: after claim -> CONFLICT');

-- Stuck job: reclaimed only after its lock expired.
update public.scheduled_posts set lock_expires_at = now() - interval '1 second' where id = tests.id('j1');
create temporary table claim_4 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-4', 360);
select is((select array_agg(id) from claim_4), array[tests.id('j1')], 'claim: a stuck job is reclaimed after lock expiry (and only that one)');
select is(
  (select row(c.status, c.locked_by, c.attempt_count, c.lock_expires_at > now())::text from claim_4 c),
  row('processing', 'worker-4', 2, true)::text, 'claim: the reclaimed job has a new lock and a higher attempt count');

-- Account pause: jobs of accounts that need a reconnect are skipped.
update public.scheduled_posts set scheduled_at = now() - interval '1 minute', next_attempt_at = now() - interval '1 minute' where id = tests.id('b_job');
update public.social_accounts set status = 'needs_reauth' where id = tests.id('b_account');
create temporary table claim_5 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-5', 360);
select is((select count(*) from claim_5), 0::bigint, 'claim: jobs of a needs_reauth account are skipped');
select is((select row(status, attempt_count)::text from public.scheduled_posts where id = tests.id('b_job')), row('pending', 0)::text,
  'claim: the skipped job is untouched');
update public.social_accounts set status = 'disconnected' where id = tests.id('b_account');
create temporary table claim_6 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-6', 360);
select is((select count(*) from claim_6), 0::bigint, 'claim: jobs of a disconnected account are skipped');
update public.social_accounts set status = 'expiring_soon' where id = tests.id('b_account');
create temporary table claim_7 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-7', 360);
select is((select array_agg(id) from claim_7), array[tests.id('b_job')], 'claim: the job resumes after the account is usable again');

select throws_ok($$select * from public.claim_due_publish_jobs(0, 'w', 360)$$, '22023', 'VALIDATION', 'claim: batch size must be positive');
select throws_ok($$select * from public.claim_due_publish_jobs(10, '', 360)$$, '22023', 'VALIDATION', 'claim: a worker id is required');

-- ===========================================================================
-- complete_publish_job
-- ===========================================================================
select lives_ok($$select public.complete_publish_job(tests.id('j1'), 'ext-post-1', 'https://example.test/p/1')$$, 'complete: happy path');
select is(
  (select row(sp.status, sp.completed_at is not null, sp.locked_by, sp.lock_expires_at)::text from public.scheduled_posts sp where sp.id = tests.id('j1')),
  row('completed', true, null::text, null::timestamptz)::text, 'complete: the job is completed and unlocked');
select is(
  (select row(pv.status, pv.external_post_id, pv.external_post_url, pv.published_at is not null)::text
   from public.post_variants pv where pv.id = tests.id('a_variant_editor')),
  row('published', 'ext-post-1', 'https://example.test/p/1', true)::text, 'complete: the variant is published with its external id');
select is(
  (select row(p.status, p.published_at is not null)::text from public.posts p where p.id = tests.id('a_post_editor')),
  row('published', true)::text, 'complete: the post is published');
select lives_ok($$select public.complete_publish_job(tests.id('j1'), 'ext-post-OTHER', null)$$, 'complete: calling it twice is harmless');
select is((select external_post_id from public.post_variants where id = tests.id('a_variant_editor')), 'ext-post-1',
  'complete: a second call does not overwrite the result');
select throws_ok($$select public.complete_publish_job(tests.id('a_job'), 'x', null)$$, 'SF409', 'CONFLICT', 'complete: a cancelled job cannot be completed');
select throws_ok($$select public.complete_publish_job(gen_random_uuid(), 'x', null)$$, 'P0002', 'NOT_FOUND', 'complete: unknown job');

-- ===========================================================================
-- fail_publish_job
-- ===========================================================================
select throws_ok($$select public.fail_publish_job(tests.id('j2'), 'cosmic_rays', 'x', null)$$, '22023', 'VALIDATION', 'fail: unknown category');
select is(public.fail_publish_job(tests.id('j2'), 'network', 'Connection reset', now() + interval '5 minutes'), 'retry_wait',
  'fail: a retryable error with a retry time -> retry_wait');
select is(
  (select row(sp.status, sp.next_attempt_at > now() + interval '4 minutes', sp.locked_by, sp.last_error_category, sp.last_error_message, sp.attempt_count)::text
   from public.scheduled_posts sp where sp.id = tests.id('j2')),
  row('retry_wait', true, null::text, 'network', 'Connection reset', 1)::text, 'fail: the retry is scheduled and the error is kept');
select is(
  (select row(pv.status, pv.error_code)::text from public.post_variants pv where pv.id = tests.id('a_variant_contributor')),
  row('scheduled', 'network')::text, 'fail: the variant waits for the retry');
select is((select status from public.posts where id = tests.id('a_post_contributor')), 'scheduled', 'fail: the post is scheduled again');

create temporary table claim_8 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-8', 360);
select is((select count(*) from claim_8), 0::bigint, 'claim: a retry_wait job is not due before next_attempt_at');
update public.scheduled_posts set next_attempt_at = now() - interval '1 second' where id = tests.id('j2');
create temporary table claim_9 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-9', 360);
select is((select row(c.id, c.attempt_count)::text from claim_9 c), row(tests.id('j2'), 2)::text, 'claim: a due retry_wait job is claimed again');

-- Attempts used up: a retry time no longer helps.
update public.scheduled_posts set attempt_count = 5 where id = tests.id('j2');
select is(public.fail_publish_job(tests.id('j2'), 'platform', 'Still failing', now() + interval '1 hour'), 'failed',
  'fail: attempts used up -> failed');
select is(
  (select row(sp.status, sp.completed_at is not null, sp.last_error_category)::text from public.scheduled_posts sp where sp.id = tests.id('j2')),
  row('failed', true, 'platform')::text, 'fail: the job is the dead letter');
select is(
  (select row(pv.status, pv.error_code, pv.error_message)::text from public.post_variants pv where pv.id = tests.id('a_variant_contributor')),
  row('failed', 'platform', 'Still failing')::text, 'fail: the variant failed with a reason');
select is((select status from public.posts where id = tests.id('a_post_contributor')), 'failed', 'fail: the post failed');
create temporary table claim_10 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-10', 360);
select is((select count(*) from claim_10), 0::bigint, 'claim: a failed job is never picked up again');
select throws_ok($$select public.fail_publish_job(tests.id('j2'), 'network', 'x', null)$$, 'SF409', 'CONFLICT', 'fail: a closed job cannot fail again');

-- ===========================================================================
-- retry_post_variant (user presses "Retry" on a failed variant)
-- ===========================================================================
select is(tests.run_as_msg(u, $$select public.retry_post_variant(tests.id('a_variant_contributor'))$$),
  expected, format('retry_post_variant: by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_editor', 'rows:1'),
             ('a_contributor', 'error:FORBIDDEN:role_not_allowed'),
             ('a_viewer', 'error:FORBIDDEN:role_not_allowed')) t (u, expected);
select is(tests.run_as_msg('a_editor', $$select public.retry_post_variant(tests.id('a_variant_editor'))$$),
  'error:CONFLICT:variant_not_failed', 'retry_post_variant: only failed variants');
select tests.authenticate_as('a_editor');
select tests.remember('j3', public.retry_post_variant(tests.id('a_variant_contributor')));
select tests.clear_authentication();
select is(
  (select row(sp.status, sp.attempt_count, sp.created_by)::text from public.scheduled_posts sp where sp.id = tests.id('j3')),
  row('pending', 0, tests.id('a_editor'))::text, 'retry_post_variant: creates a fresh pending job');
select isnt(
  (select idempotency_key from public.scheduled_posts where id = tests.id('j3')),
  (select idempotency_key from public.scheduled_posts where id = tests.id('j2')),
  'retry_post_variant: the new job has a new idempotency key');
select is(
  (select row(pv.status, pv.error_code)::text from public.post_variants pv where pv.id = tests.id('a_variant_contributor')),
  row('scheduled', null::text)::text, 'retry_post_variant: the variant is scheduled again, error cleared');
select is((select status from public.posts where id = tests.id('a_post_contributor')), 'scheduled', 'retry_post_variant: the post is scheduled again');

-- ===========================================================================
-- release_publish_jobs (worker ran out of time)
-- ===========================================================================
create temporary table claim_11 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-11', 360);
select is((select array_agg(id) from claim_11), array[tests.id('j3')], 'claim: the retry job is claimed');
select is(public.release_publish_jobs(array[tests.id('j3')], 'some-other-worker'), 0, 'release: a worker cannot release another worker''s job');
select is(public.release_publish_jobs(array[tests.id('j3')], 'worker-11'), 1, 'release: the claiming worker releases its job');
select is(
  (select row(sp.status, sp.attempt_count, sp.locked_by)::text from public.scheduled_posts sp where sp.id = tests.id('j3')),
  row('pending', 0, null::text)::text, 'release: back to pending, attempt not counted');
select is((select status from public.post_variants where id = tests.id('a_variant_contributor')), 'scheduled', 'release: the variant is scheduled again');

-- ===========================================================================
-- fail_missed_publish_jobs (reconciliation)
-- ===========================================================================
update public.scheduled_posts set scheduled_at = now() - interval '25 hours', next_attempt_at = now() - interval '25 hours' where id = tests.id('j3');
update public.workspaces set settings = '{"missed_window_hours": 48}'::jsonb where id = tests.id('ws_a');
select is((select count(*) from public.fail_missed_publish_jobs(24)), 0::bigint, 'missed window: the workspace setting (48 h) wins over the default');
update public.workspaces set settings = '{}'::jsonb where id = tests.id('ws_a');
select is((select array_agg(id) from public.fail_missed_publish_jobs(24)), array[tests.id('j3')],
  'missed window: a job pending for more than 24 h is returned');
select is(
  (select row(sp.status, sp.last_error_category, sp.attempt_count)::text from public.scheduled_posts sp where sp.id = tests.id('j3')),
  row('failed', 'missed_window', 0)::text, 'missed window: the job failed without being attempted');
select is(
  (select row(pv.status, pv.error_code)::text from public.post_variants pv where pv.id = tests.id('a_variant_contributor')),
  row('failed', 'missed_window')::text, 'missed window: the variant failed with the reason');
select is((select count(*) from public.fail_missed_publish_jobs(24)), 0::bigint, 'missed window: running it again changes nothing');

-- ===========================================================================
-- auth failure: no retry, account paused
-- ===========================================================================
select is(public.fail_publish_job(tests.id('b_job'), 'auth', 'Token expired', now() + interval '5 minutes'), 'failed',
  'fail: an auth error is never retried');
select is((select status from public.social_accounts where id = tests.id('b_account')), 'needs_reauth',
  'fail: an auth error moves the account to needs_reauth');
select is((select status from public.posts where id = tests.id('b_post_scheduled')), 'failed', 'fail: the post failed');

-- validation error: failed at once even with a retry time
update public.social_accounts set status = 'active' where id = tests.id('b_account');
select tests.authenticate_as('b_editor');
select tests.remember('b_j2', public.retry_post_variant(tests.id('b_variant_scheduled')));
select tests.clear_authentication();
create temporary table claim_12 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-12', 360);
select is(public.fail_publish_job(tests.id('b_j2'), 'validation', 'Text too long', now() + interval '5 minutes'), 'failed',
  'fail: a validation error fails at once');

-- ===========================================================================
-- continue_publish_job (multi-step) and needs_verification
-- ===========================================================================
select tests.authenticate_as('b_editor');
select tests.remember('b_j3', public.retry_post_variant(tests.id('b_variant_scheduled')));
select tests.clear_authentication();
create temporary table claim_13 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-13', 360);
select lives_ok($$select public.continue_publish_job(tests.id('b_j3'), '{"container_id": "c-1", "bytes_sent": 1024}'::jsonb, now() + interval '30 seconds')$$,
  'continue: happy path');
select is(
  (select row(sp.status, sp.attempt_count, sp.platform_state ->> 'container_id', sp.locked_by, sp.next_attempt_at > now())::text
   from public.scheduled_posts sp where sp.id = tests.id('b_j3')),
  row('retry_wait', 0, 'c-1', null::text, true)::text, 'continue: state saved, waiting, not counted as an attempt');
select is((select status from public.post_variants where id = tests.id('b_variant_scheduled')), 'publishing', 'continue: the variant stays publishing');
select throws_ok($$select public.continue_publish_job(tests.id('b_j3'), '{}'::jsonb, now())$$, 'SF409', 'CONFLICT', 'continue: only a processing job');

update public.scheduled_posts set next_attempt_at = now() - interval '1 second' where id = tests.id('b_j3');
create temporary table claim_14 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-14', 360);
select is((select platform_state ->> 'container_id' from claim_14), 'c-1', 'claim: the resume state comes back with the job');

select lives_ok($$select public.mark_publish_job_needs_verification(tests.id('b_j3'), 'No response after the publish request')$$,
  'needs_verification: happy path');
select is(
  (select row(sp.status, sp.locked_by)::text from public.scheduled_posts sp where sp.id = tests.id('b_j3')),
  row('needs_verification', null::text)::text, 'needs_verification: the job waits for a decision');
select is((select status from public.post_variants where id = tests.id('b_variant_scheduled')), 'needs_verification', 'needs_verification: the variant shows it');
create temporary table claim_15 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-15', 360);
select is((select count(*) from claim_15), 0::bigint, 'claim: a needs_verification job is never retried automatically');
select throws_ok($$insert into public.scheduled_posts
    (workspace_id, post_id, post_variant_id, social_account_id, scheduled_at, timezone, next_attempt_at)
  values (tests.id('ws_b'), tests.id('b_post_scheduled'), tests.id('b_variant_scheduled'), tests.id('b_account'), now(), 'UTC', now())$$,
  '23505', null, 'needs_verification: no second job can be queued while the outcome is unknown');

select is(tests.run_as_msg(u, $$select public.resolve_variant_verification(tests.id('b_variant_scheduled'), 'published', 'https://example.test/found')$$),
  expected, format('resolve_variant_verification: by %s -> %s', u, expected))
from (values ('b_owner', 'rows:1'), ('b_editor', 'rows:1'),
             ('b_contributor', 'error:FORBIDDEN:role_not_allowed'),
             ('b_viewer', 'error:FORBIDDEN:role_not_allowed'),
             ('a_owner', 'error:NOT_FOUND:variant_not_found')) t (u, expected);
select is(tests.run_as_msg('b_editor', $$select public.resolve_variant_verification(tests.id('b_variant_scheduled'), 'maybe')$$),
  'error:VALIDATION:resolution_unknown', 'resolve_variant_verification: unknown resolution');
select is(tests.run_as_msg('b_editor', $$select public.resolve_variant_verification(tests.id('b_variant_editor'), 'retry')$$),
  'error:CONFLICT:variant_not_awaiting_verification', 'resolve_variant_verification: only for needs_verification');

-- "Retry" (rolled back), then "Mark as published" (kept)
select is(tests.run_as('b_editor', $$select public.resolve_variant_verification(tests.id('b_variant_scheduled'), 'retry')$$),
  'rows:1', 'resolve_variant_verification: retry is accepted');
select is(tests.exec_as('b_editor', $$select public.resolve_variant_verification(tests.id('b_variant_scheduled'), 'published', 'https://example.test/found')$$),
  'rows:1', 'resolve_variant_verification: mark as published');
select is(
  (select row(pv.status, pv.external_post_url)::text from public.post_variants pv where pv.id = tests.id('b_variant_scheduled')),
  row('published', 'https://example.test/found')::text, 'resolve: the variant is published with the given link');
select is((select status from public.scheduled_posts where id = tests.id('b_j3')), 'completed', 'resolve: the job is closed');
select is((select status from public.posts where id = tests.id('b_post_scheduled')), 'published', 'resolve: the post is published');

-- ===========================================================================
-- partially_published
-- ===========================================================================
update public.social_accounts set status = 'active' where id in (tests.id('a_account'), tests.id('a_account2'));
select tests.authenticate_as('a_editor');
select tests.remember('a_post_two', public.create_post_with_variants(tests.id('ws_a'), jsonb_build_object(
  'content', 'Two accounts',
  'variants', jsonb_build_array(
    jsonb_build_object('social_account_id', tests.id('a_account')),
    jsonb_build_object('social_account_id', tests.id('a_account2'))))));
select public.schedule_post(tests.id('a_post_two'), now(), 'UTC');
select tests.clear_authentication();
select is((select count(*) from public.scheduled_posts where post_id = tests.id('a_post_two') and status = 'pending'), 2::bigint,
  'schedule_post: one job per variant');
create temporary table claim_16 on commit drop as select * from public.claim_due_publish_jobs(10, 'worker-16', 360);
select is((select count(*) from claim_16), 2::bigint, 'claim: both jobs of the post');
select public.complete_publish_job((select id from claim_16 where social_account_id = tests.id('a_account')), 'ext-2', null);
select is((select status from public.posts where id = tests.id('a_post_two')), 'publishing', 'post status: publishing while one variant is still in flight');
select public.fail_publish_job((select id from claim_16 where social_account_id = tests.id('a_account2')), 'validation', 'Rejected', null);
select is((select status from public.posts where id = tests.id('a_post_two')), 'partially_published',
  'post status: partially_published when one variant is out and one failed');
select is(tests.run_as_msg('a_editor', $$select public.cancel_scheduled_post(tests.id('a_post_two'))$$),
  'error:CONFLICT:nothing_to_cancel', 'cancel_scheduled_post: nothing to cancel once every job is closed');

-- ===========================================================================
-- publishing_attempts
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.publishing_attempts$$), 'rows:1', format('publishing_attempts: %s reads the history', u))
from unnest(array['a_owner', 'a_viewer']) u;
select is(tests.run_as('a_owner', $$insert into public.publishing_attempts
    (workspace_id, scheduled_post_id, post_variant_id, social_account_id, attempt_number, trigger)
  values (tests.id('ws_a'), tests.id('a_job'), tests.id('a_variant_scheduled'), tests.id('a_account'), 9, 'cron')$$),
  'error:42501', 'publishing_attempts: no insert with a user session');
select is(tests.run_as('a_owner', $$update public.publishing_attempts set status = 'succeeded'$$), 'error:42501', 'publishing_attempts: no update with a user session');
select is(tests.run_as('a_owner', $$delete from public.publishing_attempts$$), 'error:42501', 'publishing_attempts: no delete with a user session');
select throws_ok($$insert into public.publishing_attempts
    (workspace_id, scheduled_post_id, post_variant_id, social_account_id, attempt_number, trigger)
  values (tests.id('ws_a'), tests.id('a_job'), tests.id('a_variant_scheduled'), tests.id('a_account'), 1, 'cron')$$,
  '23505', null, 'publishing_attempts: one row per job and attempt number');
select throws_ok($$insert into public.publishing_attempts
    (workspace_id, scheduled_post_id, post_variant_id, social_account_id, attempt_number, trigger, error_category)
  values (tests.id('ws_a'), tests.id('a_job'), tests.id('a_variant_scheduled'), tests.id('a_account'), 2, 'cron', 'gremlins')$$,
  '23514', null, 'publishing_attempts: error_category is restricted');
select is(tests.run_as('service_role', $$update public.publishing_attempts set status = 'succeeded', finished_at = now(), duration_ms = 1200
  where id = tests.id('a_attempt')$$), 'rows:1', 'publishing_attempts: the server closes an open attempt');
update public.publishing_attempts set status = 'succeeded', finished_at = now() where id = tests.id('a_attempt');
select is(tests.run_as_msg('service_role', $$update public.publishing_attempts set status = 'failed_permanent' where id = tests.id('a_attempt')$$),
  'error:PUBLISHING_ATTEMPT_FINISHED:update_rejected', 'publishing_attempts: a finished attempt is never rewritten');

select * from finish();
rollback;
