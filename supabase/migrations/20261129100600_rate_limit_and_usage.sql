-- 06 rate_limit_and_usage
-- Fixed-window rate limiting without Redis, and plan usage counters.

-- ---------------------------------------------------------------------------
-- rate_limit_counters (server-only)
-- ---------------------------------------------------------------------------
create table public.rate_limit_counters (
  key          text not null,
  window_start timestamptz not null,
  count        integer not null default 0,
  primary key (key, window_start)
);

create index rate_limit_counters_window_start_idx on public.rate_limit_counters (window_start);

alter table public.rate_limit_counters enable row level security;
-- No policies: closed to browsers.
revoke all on table public.rate_limit_counters from anon, authenticated;
grant all on table public.rate_limit_counters to service_role;

-- One atomic statement per call. Returns true when the call is allowed.
create or replace function private.check_rate_limit(p_key text, p_max_count integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_window_start timestamptz;
  v_count        integer;
begin
  if coalesce(p_key, '') = '' or p_max_count is null or p_max_count < 0
     or p_window_seconds is null or p_window_seconds < 1 then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'rate_limit_arguments';
  end if;

  v_window_start := to_timestamp(
    floor(extract(epoch from clock_timestamp()) / p_window_seconds) * p_window_seconds
  );

  insert into public.rate_limit_counters as rlc (key, window_start, count)
  values (p_key, v_window_start, 1)
  on conflict (key, window_start) do update set count = rlc.count + 1
  returning rlc.count into v_count;

  return v_count <= p_max_count;
end;
$$;

revoke execute on function private.check_rate_limit(text, integer, integer) from public, anon, authenticated;

-- Server entry point (secret key only).
create or replace function public.check_rate_limit(p_key text, p_max integer, p_window_seconds integer)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select private.check_rate_limit(p_key, p_max, p_window_seconds);
$$;

revoke execute on function public.check_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_rate_limit(text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- usage_counters
-- Monthly metrics use the first day of the current UTC month as period_start.
-- storage_bytes is a running total, not a monthly one, so it always uses the
-- fixed period 1970-01-01 and may be decremented (never below zero).
-- ---------------------------------------------------------------------------
create table public.usage_counters (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  period_start date not null,
  metric       text not null check (metric in ('scheduled_posts', 'ai_credits', 'storage_bytes', 'x_spend_microusd')),
  value        bigint not null default 0 check (value >= 0),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (workspace_id, period_start, metric)
);

alter table public.usage_counters enable row level security;

create trigger usage_counters_set_updated_at
before update on public.usage_counters
for each row execute function public.set_updated_at();

revoke all on table public.usage_counters from anon, authenticated;
grant select on table public.usage_counters to authenticated;
grant all on table public.usage_counters to service_role;

create policy "usage_counters_select_members"
on public.usage_counters for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

create or replace function private.usage_period_start(p_metric text)
returns date
language sql
stable
set search_path = ''
as $$
  select case
    when p_metric = 'storage_bytes' then date '1970-01-01'
    else (date_trunc('month', now() at time zone 'UTC'))::date
  end;
$$;

revoke execute on function private.usage_period_start(text) from public, anon, authenticated;

-- Atomic counter update. Returns the new value.
create or replace function private.increment_usage(p_workspace_id uuid, p_metric text, p_amount bigint)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_value bigint;
begin
  if p_workspace_id is null or p_amount is null
     or p_metric is null
     or p_metric not in ('scheduled_posts', 'ai_credits', 'storage_bytes', 'x_spend_microusd') then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'usage_arguments';
  end if;

  insert into public.usage_counters as uc (workspace_id, period_start, metric, value)
  values (p_workspace_id, private.usage_period_start(p_metric), p_metric, greatest(p_amount, 0))
  on conflict (workspace_id, period_start, metric)
  do update set value = greatest(uc.value + p_amount, 0)
  returning uc.value into v_value;

  return v_value;
end;
$$;

revoke execute on function private.increment_usage(uuid, text, bigint) from public, anon, authenticated;

create or replace function public.increment_usage(p_workspace_id uuid, p_metric text, p_amount bigint)
returns bigint
language sql
security definer
set search_path = ''
as $$
  select private.increment_usage(p_workspace_id, p_metric, p_amount);
$$;

revoke execute on function public.increment_usage(uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.increment_usage(uuid, text, bigint) to service_role;
