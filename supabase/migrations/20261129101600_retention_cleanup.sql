-- 16 retention_cleanup
-- The database part of the daily cleanup job (/api/cron/cleanup). It is the
-- last migration because it touches tables from every earlier one.
--
-- Not done here, because it needs the Storage API: removing the files of
-- soft-deleted media assets and of deleted workspaces. The cleanup route does
-- that first and then deletes those rows itself.

create or replace function private.run_retention_cleanup()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb := '{}'::jsonb;
  v_count  bigint;
begin
  -- State changes that are due.
  update public.workspace_invitations
  set status = 'expired'
  where status = 'pending' and expires_at <= now();
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('invitations_expired', v_count);

  update public.ai_reply_suggestions
  set status = 'expired'
  where status = 'pending_approval' and expires_at is not null and expires_at <= now();
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('ai_suggestions_expired', v_count);

  -- Retention (DATABASE_SCHEMA.md section 10).
  delete from public.oauth_states where expires_at < now() - interval '1 day';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('oauth_states_deleted', v_count);

  delete from public.rate_limit_counters where window_start < now() - interval '1 day';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('rate_limit_counters_deleted', v_count);

  delete from public.webhook_events where received_at < now() - interval '30 days';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('webhook_events_deleted', v_count);

  delete from public.publishing_attempts where started_at < now() - interval '12 months';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('publishing_attempts_deleted', v_count);

  delete from public.automation_runs where created_at < now() - interval '12 months';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('automation_runs_deleted', v_count);

  delete from private.job_heartbeats where started_at < now() - interval '14 days';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('job_heartbeats_deleted', v_count);

  v_result := v_result || jsonb_build_object('activity_logs_deleted', private.purge_activity_logs());

  -- Extension tables: skip quietly where they are missing or not permitted.
  begin
    delete from cron.job_run_details where end_time < now() - interval '7 days';
    get diagnostics v_count = row_count;
    v_result := v_result || jsonb_build_object('cron_job_run_details_deleted', v_count);
  exception when others then
    v_result := v_result || jsonb_build_object('cron_job_run_details_deleted', null);
  end;

  begin
    delete from net._http_response where created < now() - interval '7 days';
    get diagnostics v_count = row_count;
    v_result := v_result || jsonb_build_object('net_http_responses_deleted', v_count);
  exception when others then
    v_result := v_result || jsonb_build_object('net_http_responses_deleted', null);
  end;

  return v_result;
end;
$$;

revoke execute on function private.run_retention_cleanup() from public, anon, authenticated;

create or replace function public.run_retention_cleanup()
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.run_retention_cleanup();
$$;

revoke execute on function public.run_retention_cleanup() from public, anon, authenticated;
grant execute on function public.run_retention_cleanup() to service_role;
