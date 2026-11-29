-- check_rate_limit, usage counters.
begin;
select no_plan();

select tests.create_fixtures();

-- ===========================================================================
-- check_rate_limit
-- ===========================================================================
select is(tests.run_as_msg('a_owner', $$select public.check_rate_limit('ai:x', 3, 60)$$) like 'error:permission denied%',
  true, 'check_rate_limit: not callable with a user session');
select is(tests.run_as_msg('anon', $$select public.check_rate_limit('ai:x', 3, 60)$$) like 'error:permission denied%',
  true, 'check_rate_limit: not callable by anon');
select is(tests.run_as_msg('a_owner', $$select private.check_rate_limit('ai:x', 3, 60)$$) like 'error:permission denied%',
  true, 'check_rate_limit: the private function is not callable with a user session');

select tests.authenticate_as('service_role');
-- A one-hour window cannot roll over while this test runs.
select is(public.check_rate_limit('test:key', 3, 3600), true, 'check_rate_limit: call 1 of 3 allowed');
select is(public.check_rate_limit('test:key', 3, 3600), true, 'check_rate_limit: call 2 of 3 allowed');
select is(public.check_rate_limit('test:key', 3, 3600), true, 'check_rate_limit: call 3 of 3 allowed');
select is(public.check_rate_limit('test:key', 3, 3600), false, 'check_rate_limit: call 4 is refused');
select is(public.check_rate_limit('test:key', 3, 3600), false, 'check_rate_limit: still refused');
select is(public.check_rate_limit('test:other', 3, 3600), true, 'check_rate_limit: another key has its own counter');
select is(public.check_rate_limit('test:zero', 0, 3600), false, 'check_rate_limit: a limit of 0 refuses everything');
select tests.clear_authentication();

select is(
  (select row(count(*), max(count))::text from public.rate_limit_counters where key = 'test:key'),
  row(1, 5)::text, 'check_rate_limit: one row per key and window, counting every call');

-- The window resets: an old window does not count against the new one.
insert into public.rate_limit_counters (key, window_start, count)
values ('test:reset', to_timestamp(floor(extract(epoch from clock_timestamp()) / 3600) * 3600) - interval '1 hour', 100);
select is(private.check_rate_limit('test:reset', 3, 3600), true, 'check_rate_limit: a full earlier window does not block the current one');
select is((select count(*) from public.rate_limit_counters where key = 'test:reset'), 2::bigint,
  'check_rate_limit: the new window has its own row');

select throws_ok($$select private.check_rate_limit('', 3, 60)$$, '22023', 'VALIDATION', 'check_rate_limit: empty key rejected');
select throws_ok($$select private.check_rate_limit('k', 3, 0)$$, '22023', 'VALIDATION', 'check_rate_limit: window must be positive');
select throws_ok($$select private.check_rate_limit('k', -1, 60)$$, '22023', 'VALIDATION', 'check_rate_limit: negative limit rejected');

-- ===========================================================================
-- usage_counters
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.usage_counters$$), 'rows:1', format('usage_counters: %s reads the own workspace usage', u))
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor', 'a_viewer']) u;
select is(tests.run_as('a_owner', $$update public.usage_counters set value = 0$$), 'error:42501', 'usage_counters: no update with a user session');
select is(tests.run_as('a_owner', $$insert into public.usage_counters (workspace_id, period_start, metric, value)
  values (tests.id('ws_a'), current_date, 'ai_credits', 0)$$), 'error:42501', 'usage_counters: no insert with a user session');
select is(tests.run_as('a_owner', $$delete from public.usage_counters$$), 'error:42501', 'usage_counters: no delete with a user session');

select is(tests.run_as_msg('a_owner', $$select public.increment_usage(tests.id('ws_a'), 'ai_credits', -1000)$$) like 'error:permission denied%',
  true, 'increment_usage: not callable with a user session');

select tests.authenticate_as('service_role');
select is(public.increment_usage(tests.id('ws_a'), 'ai_credits', 2), 2::bigint, 'increment_usage: first call creates the counter');
select is(public.increment_usage(tests.id('ws_a'), 'ai_credits', 3), 5::bigint, 'increment_usage: returns the new value');
select is(public.increment_usage(tests.id('ws_b'), 'ai_credits', 1), 1::bigint, 'increment_usage: counters are per workspace');
select is(public.increment_usage(tests.id('ws_a'), 'scheduled_posts', 1), 1::bigint, 'increment_usage: counters are per metric');
select is(public.increment_usage(tests.id('ws_a'), 'ai_credits', -100), 0::bigint, 'increment_usage: never goes below zero');
select is(public.increment_usage(tests.id('ws_a'), 'storage_bytes', 5000), 5000::bigint, 'increment_usage: storage_bytes adds');
select is(public.increment_usage(tests.id('ws_a'), 'storage_bytes', -2000), 3000::bigint, 'increment_usage: storage_bytes can go down');
select tests.clear_authentication();

select is(
  (select period_start from public.usage_counters
   where workspace_id = tests.id('ws_a') and metric = 'ai_credits' and period_start <> date '2026-01-01'),
  (date_trunc('month', now() at time zone 'UTC'))::date,
  'increment_usage: monthly metrics use the first day of the current UTC month');
select is(
  (select period_start from public.usage_counters where workspace_id = tests.id('ws_a') and metric = 'storage_bytes'),
  date '1970-01-01', 'increment_usage: storage_bytes is a running total (fixed period)');

select throws_ok($$select private.increment_usage(tests.id('ws_a'), 'bitcoins', 1)$$, '22023', 'VALIDATION', 'increment_usage: unknown metric rejected');
select throws_ok($$select private.increment_usage(null, 'ai_credits', 1)$$, '22023', 'VALIDATION', 'increment_usage: workspace is required');
select throws_ok($$insert into public.usage_counters (workspace_id, period_start, metric, value)
  values (tests.id('ws_a'), date '2026-02-01', 'ai_credits', -1)$$, '23514', null, 'usage_counters: value cannot be negative');

select * from finish();
rollback;
