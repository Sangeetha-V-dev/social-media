-- 11 cron_jobs
-- pg_cron schedules that call the app through pg_net, and the job heartbeat
-- table behind the admin health view.
--
-- The base URL and the shared secret are NOT in this file. They are read from
-- Supabase Vault each time a job runs:
--   select vault.create_secret('https://app.example.com', 'app_base_url', '...');
--   select vault.create_secret('<CRON_SECRET>',           'cron_secret',  '...');
-- Until both secrets exist (for example on a fresh local stack) every job is a
-- no-op.

-- ---------------------------------------------------------------------------
-- private.invoke_cron_route
-- Returns the pg_net request id, or null when nothing was sent.
-- ---------------------------------------------------------------------------
create or replace function private.invoke_cron_route(p_path text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_base_url   text;
  v_secret     text;
  v_request_id bigint;
begin
  if p_path is null or p_path !~ '^/api/cron/[a-z0-9-]+$' then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'cron_path';
  end if;

  begin
    select ds.decrypted_secret into v_base_url
    from vault.decrypted_secrets ds
    where ds.name = 'app_base_url'
    limit 1;

    select ds.decrypted_secret into v_secret
    from vault.decrypted_secrets ds
    where ds.name = 'cron_secret'
    limit 1;
  exception when others then
    -- Vault not available: behave as "not configured".
    return null;
  end;

  if coalesce(v_base_url, '') = '' or coalesce(v_secret, '') = '' then
    return null;
  end if;
  if v_base_url !~ '^https?://' then
    return null;
  end if;

  select net.http_post(
    url := rtrim(v_base_url, '/') || p_path,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 5000
  ) into v_request_id;

  return v_request_id;
end;
$$;

revoke execute on function private.invoke_cron_route(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Schedules (UTC). cron.schedule() with a job name replaces a job of the same
-- name, so this migration can be re-applied safely.
-- ---------------------------------------------------------------------------
select cron.schedule('publish-due-posts', '* * * * *',   $$select private.invoke_cron_route('/api/cron/publish')$$);
select cron.schedule('run-automations',   '* * * * *',   $$select private.invoke_cron_route('/api/cron/run-automations')$$);
select cron.schedule('sync-engagement',   '*/5 * * * *', $$select private.invoke_cron_route('/api/cron/sync-engagement')$$);
select cron.schedule('refresh-tokens',    '7 * * * *',   $$select private.invoke_cron_route('/api/cron/refresh-tokens')$$);
select cron.schedule('sync-analytics',    '23 * * * *',  $$select private.invoke_cron_route('/api/cron/sync-analytics')$$);
select cron.schedule('train-predictions', '0 3 * * *',   $$select private.invoke_cron_route('/api/cron/train-predictions')$$);
select cron.schedule('cleanup',           '0 4 * * *',   $$select private.invoke_cron_route('/api/cron/cleanup')$$);

-- ---------------------------------------------------------------------------
-- private.job_heartbeats (server-only; the private schema is not exposed)
-- ---------------------------------------------------------------------------
create table private.job_heartbeats (
  id            uuid primary key default gen_random_uuid(),
  job_name      text not null,
  run_id        uuid not null unique,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  status        text not null default 'running' check (status in ('running', 'succeeded', 'failed')),
  stats         jsonb not null default '{}'::jsonb,
  error_message text
);

create index job_heartbeats_job_started_idx on private.job_heartbeats (job_name, started_at desc);

alter table private.job_heartbeats enable row level security;
revoke all on table private.job_heartbeats from public, anon, authenticated;

-- Heartbeat writers for the cron routes (secret key only).
create or replace function public.start_job_run(p_job_name text, p_run_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(p_job_name, '') = '' or p_run_id is null then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'job_run_arguments';
  end if;

  insert into private.job_heartbeats (job_name, run_id)
  values (p_job_name, p_run_id)
  on conflict (run_id) do nothing;
end;
$$;

create or replace function public.finish_job_run(
  p_run_id        uuid,
  p_status        text,
  p_stats         jsonb default '{}'::jsonb,
  p_error_message text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_status is null or p_status not in ('succeeded', 'failed') then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'job_status_unknown';
  end if;

  update private.job_heartbeats jh
  set status = p_status,
      finished_at = now(),
      stats = coalesce(p_stats, '{}'::jsonb),
      error_message = left(p_error_message, 2000)
  where jh.run_id = p_run_id;

  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'job_run_not_found';
  end if;
end;
$$;

revoke execute on function public.start_job_run(text, uuid) from public, anon, authenticated;
revoke execute on function public.finish_job_run(uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.start_job_run(text, uuid) to service_role;
grant execute on function public.finish_job_run(uuid, text, jsonb, text) to service_role;

-- Admin health view: the latest run of each job and when it last succeeded.
-- Job health is not tenant data, so the caller only has to be an owner or
-- admin of the workspace they are looking at.
create or replace function public.get_job_health(p_workspace_id uuid)
returns table (
  job_name          text,
  run_id            uuid,
  status            text,
  started_at        timestamptz,
  finished_at       timestamptz,
  stats             jsonb,
  error_message     text,
  last_succeeded_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;
  if not private.has_workspace_role(p_workspace_id, array['owner', 'admin']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;

  return query
  select latest.job_name, latest.run_id, latest.status, latest.started_at, latest.finished_at,
         latest.stats, latest.error_message,
         (
           select max(ok.finished_at)
           from private.job_heartbeats ok
           where ok.job_name = latest.job_name and ok.status = 'succeeded'
         )
  from (
    select distinct on (jh.job_name) jh.*
    from private.job_heartbeats jh
    order by jh.job_name, jh.started_at desc
  ) latest
  order by latest.job_name;
end;
$$;

revoke execute on function public.get_job_health(uuid) from public, anon;
grant execute on function public.get_job_health(uuid) to authenticated;
