-- 10 scheduling
-- scheduled_posts (publishing job queue), publishing_attempts (log), the
-- scheduling RPCs for users and the worker functions for the publisher.

-- ---------------------------------------------------------------------------
-- scheduled_posts
-- ---------------------------------------------------------------------------
create table public.scheduled_posts (
  id                  uuid primary key default gen_random_uuid(),
  workspace_id        uuid not null references public.workspaces (id) on delete cascade,
  post_id             uuid not null,
  post_variant_id     uuid not null,
  social_account_id   uuid not null,
  scheduled_at        timestamptz not null,
  timezone            text not null,
  status              text not null default 'pending' check (status in (
                        'pending', 'processing', 'retry_wait', 'completed', 'failed', 'cancelled',
                        'needs_verification')),
  attempt_count       integer not null default 0 check (attempt_count >= 0),
  max_attempts        integer not null default 5 check (max_attempts > 0),
  next_attempt_at     timestamptz not null,
  locked_by           text,
  locked_at           timestamptz,
  lock_expires_at     timestamptz,
  idempotency_key     uuid not null default gen_random_uuid() unique,
  platform_state      jsonb,
  last_error_category text,
  last_error_message  text,
  completed_at        timestamptz,
  created_by          uuid references public.profiles (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint scheduled_posts_workspace_id_id_key unique (workspace_id, id),
  constraint scheduled_posts_post_fkey
    foreign key (workspace_id, post_id) references public.posts (workspace_id, id) on delete cascade,
  constraint scheduled_posts_post_variant_fkey
    foreign key (workspace_id, post_variant_id) references public.post_variants (workspace_id, id) on delete cascade,
  constraint scheduled_posts_social_account_fkey
    foreign key (workspace_id, social_account_id) references public.social_accounts (workspace_id, id) on delete cascade
);

-- Due-job index
create index scheduled_posts_due_idx
  on public.scheduled_posts (next_attempt_at) where status in ('pending', 'retry_wait');
-- Stuck-job index
create index scheduled_posts_stuck_idx
  on public.scheduled_posts (lock_expires_at) where status = 'processing';
-- One active job per variant
create unique index scheduled_posts_one_active_per_variant_idx
  on public.scheduled_posts (post_variant_id)
  where status in ('pending', 'processing', 'retry_wait', 'needs_verification');
create index scheduled_posts_workspace_scheduled_idx on public.scheduled_posts (workspace_id, scheduled_at);
create index scheduled_posts_post_id_idx on public.scheduled_posts (post_id);
create index scheduled_posts_post_variant_id_idx on public.scheduled_posts (post_variant_id);
create index scheduled_posts_social_account_id_idx on public.scheduled_posts (social_account_id);
create index scheduled_posts_created_by_idx on public.scheduled_posts (created_by);

alter table public.scheduled_posts enable row level security;

create trigger scheduled_posts_set_updated_at
before update on public.scheduled_posts
for each row execute function public.set_updated_at();

-- Read-only for users. Rows are written by the RPCs below and by the worker.
revoke all on table public.scheduled_posts from anon, authenticated;
grant select on table public.scheduled_posts to authenticated;
grant all on table public.scheduled_posts to service_role;

create policy "scheduled_posts_select_members"
on public.scheduled_posts for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

-- ---------------------------------------------------------------------------
-- publishing_attempts (log; never updated after finished_at is set)
-- ---------------------------------------------------------------------------
create table public.publishing_attempts (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  scheduled_post_id uuid not null,
  post_variant_id   uuid not null,
  social_account_id uuid not null,
  attempt_number    integer not null check (attempt_number > 0),
  trigger           text not null check (trigger in ('cron', 'publish_now', 'manual_retry')),
  status            text not null default 'started' check (status in (
                      'started', 'succeeded', 'continued', 'failed_retryable', 'failed_permanent', 'unknown')),
  started_at        timestamptz not null default now(),
  finished_at       timestamptz,
  duration_ms       integer,
  http_status       integer,
  error_category    text check (error_category in (
                      'auth', 'rate_limit', 'validation', 'media', 'platform', 'network', 'quota', 'unknown')),
  error_code        text,
  error_message     text,
  request_summary   jsonb,
  response_summary  jsonb,
  external_post_id  text,
  created_at        timestamptz not null default now(),
  constraint publishing_attempts_job_attempt_key unique (scheduled_post_id, attempt_number),
  constraint publishing_attempts_scheduled_post_fkey
    foreign key (workspace_id, scheduled_post_id) references public.scheduled_posts (workspace_id, id) on delete cascade,
  constraint publishing_attempts_post_variant_fkey
    foreign key (workspace_id, post_variant_id) references public.post_variants (workspace_id, id) on delete cascade,
  constraint publishing_attempts_social_account_fkey
    foreign key (workspace_id, social_account_id) references public.social_accounts (workspace_id, id) on delete cascade
);

create index publishing_attempts_workspace_started_idx on public.publishing_attempts (workspace_id, started_at desc);
create index publishing_attempts_post_variant_id_idx on public.publishing_attempts (post_variant_id);
create index publishing_attempts_social_account_id_idx on public.publishing_attempts (social_account_id);
create index publishing_attempts_started_at_idx on public.publishing_attempts (started_at);

alter table public.publishing_attempts enable row level security;

-- A finished attempt is history.
create or replace function private.publishing_attempts_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.finished_at is not null then
    raise exception 'PUBLISHING_ATTEMPT_FINISHED' using errcode = 'SF001', detail = 'update_rejected';
  end if;
  return new;
end;
$$;

revoke execute on function private.publishing_attempts_guard() from public, anon, authenticated;

create trigger publishing_attempts_no_update_after_finish
before update on public.publishing_attempts
for each row execute function private.publishing_attempts_guard();

revoke all on table public.publishing_attempts from anon, authenticated;
grant select on table public.publishing_attempts to authenticated;
grant all on table public.publishing_attempts to service_role;

create policy "publishing_attempts_select_members"
on public.publishing_attempts for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

-- ---------------------------------------------------------------------------
-- private.recompute_post_status: posts.status is a summary of its variants.
-- ---------------------------------------------------------------------------
create or replace function private.recompute_post_status(p_post_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total        integer;
  v_publishing   integer;
  v_scheduled    integer;
  v_published    integer;
  v_failed       integer;
  v_last_publish timestamptz;
  v_status       text;
begin
  select
    count(*) filter (where pv.status <> 'cancelled'),
    count(*) filter (where pv.status in ('publishing', 'needs_verification')),
    count(*) filter (where pv.status = 'scheduled'),
    count(*) filter (where pv.status = 'published'),
    count(*) filter (where pv.status = 'failed'),
    max(pv.published_at)
  into v_total, v_publishing, v_scheduled, v_published, v_failed, v_last_publish
  from public.post_variants pv
  where pv.post_id = p_post_id;

  if v_total = 0 then
    return null;
  elsif v_publishing > 0 then
    v_status := 'publishing';
  elsif v_scheduled > 0 then
    v_status := case when v_published > 0 then 'publishing' else 'scheduled' end;
  elsif v_published = v_total then
    v_status := 'published';
  elsif v_published > 0 then
    v_status := 'partially_published';
  elsif v_failed > 0 then
    v_status := 'failed';
  else
    -- Only pending variants: the post is not in the publishing flow.
    return null;
  end if;

  update public.posts p
  set status = v_status,
      published_at = case
        when v_status in ('published', 'partially_published') then coalesce(v_last_publish, now())
        else p.published_at
      end
  where p.id = p_post_id
    and (p.status is distinct from v_status
         or (v_status in ('published', 'partially_published') and p.published_at is null));

  return v_status;
end;
$$;

revoke execute on function private.recompute_post_status(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- schedule_post
-- Publishers, or the server (secret key) after an approval.
-- Lead time and local-time rules are checked by the Server Action; the
-- function only refuses a time that is clearly in the past, so "publish now"
-- can use the same path with p_scheduled_at = now().
-- One call counts as one scheduled post against the plan limit.
-- ---------------------------------------------------------------------------
create or replace function public.schedule_post(p_post_id uuid, p_scheduled_at timestamptz, p_timezone text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_service boolean := private.is_service_role();
  v_post    public.posts;
  v_count   integer;
  v_limit   bigint;
  v_used    bigint;
begin
  if v_uid is null and not v_service then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;

  select p.* into v_post
  from public.posts p
  where p.id = p_post_id and p.deleted_at is null
  for update;

  if v_post.id is null
     or (not v_service
         and not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer'])) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'post_not_found';
  end if;
  if not v_service and not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;

  if v_post.status not in ('draft', 'approved') then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'post_not_schedulable';
  end if;
  if p_scheduled_at is null or p_scheduled_at < now() - interval '1 minute' then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'scheduled_at_in_past';
  end if;
  if p_timezone is null or not private.is_valid_timezone(p_timezone) then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'timezone_unknown';
  end if;

  select count(*) into v_count
  from public.post_variants pv
  where pv.post_id = v_post.id and pv.status in ('pending', 'failed', 'cancelled');
  if v_count = 0 then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'no_variants_to_schedule';
  end if;

  if exists (
    select 1
    from public.post_variants pv
    join public.social_accounts sa on sa.id = pv.social_account_id
    where pv.post_id = v_post.id
      and pv.status in ('pending', 'failed', 'cancelled')
      and sa.status not in ('active', 'expiring_soon')
  ) then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'account_not_ready';
  end if;

  -- Plan limit (null = no limit).
  select nullif(sp.limits ->> 'max_scheduled_posts_per_month', '')::bigint into v_limit
  from public.workspaces w
  join public.subscription_plans sp on sp.id = w.plan_id
  where w.id = v_post.workspace_id;

  if v_limit is not null then
    select coalesce(max(uc.value), 0) into v_used
    from public.usage_counters uc
    where uc.workspace_id = v_post.workspace_id
      and uc.metric = 'scheduled_posts'
      and uc.period_start = private.usage_period_start('scheduled_posts');
    if v_used + 1 > v_limit then
      raise exception 'LIMIT_REACHED' using errcode = 'SF429', detail = 'max_scheduled_posts_per_month';
    end if;
  end if;

  insert into public.scheduled_posts
    (workspace_id, post_id, post_variant_id, social_account_id, scheduled_at, timezone, next_attempt_at, created_by)
  select pv.workspace_id, pv.post_id, pv.id, pv.social_account_id, p_scheduled_at, p_timezone, p_scheduled_at, v_uid
  from public.post_variants pv
  where pv.post_id = v_post.id and pv.status in ('pending', 'failed', 'cancelled');

  update public.post_variants pv
  set status = 'scheduled', error_code = null, error_message = null
  where pv.post_id = v_post.id and pv.status in ('pending', 'failed', 'cancelled');

  update public.posts p
  set status = 'scheduled', scheduled_at = p_scheduled_at, timezone = p_timezone
  where p.id = v_post.id;

  perform private.increment_usage(v_post.workspace_id, 'scheduled_posts', 1);
end;
$$;

-- ---------------------------------------------------------------------------
-- reschedule_post: moves jobs that are still pending and not yet attempted.
-- ---------------------------------------------------------------------------
create or replace function public.reschedule_post(p_post_id uuid, p_scheduled_at timestamptz, p_timezone text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_service boolean := private.is_service_role();
  v_post    public.posts;
  v_moved   integer;
begin
  if v_uid is null and not v_service then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;

  select p.* into v_post
  from public.posts p
  where p.id = p_post_id and p.deleted_at is null
  for update;

  if v_post.id is null
     or (not v_service
         and not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer'])) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'post_not_found';
  end if;
  if not v_service and not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;
  if p_scheduled_at is null or p_scheduled_at < now() - interval '1 minute' then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'scheduled_at_in_past';
  end if;
  if p_timezone is null or not private.is_valid_timezone(p_timezone) then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'timezone_unknown';
  end if;

  update public.scheduled_posts sp
  set scheduled_at = p_scheduled_at,
      next_attempt_at = p_scheduled_at,
      timezone = p_timezone
  where sp.post_id = v_post.id and sp.status = 'pending';
  get diagnostics v_moved = row_count;

  if v_moved = 0 then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'no_pending_jobs';
  end if;

  update public.posts p
  set scheduled_at = p_scheduled_at, timezone = p_timezone
  where p.id = v_post.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- cancel_scheduled_post: cancels pending / retry_wait jobs and returns the
-- post to draft. Refused while any job of the post is being processed.
-- ---------------------------------------------------------------------------
create or replace function public.cancel_scheduled_post(p_post_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := (select auth.uid());
  v_service   boolean := private.is_service_role();
  v_post      public.posts;
  v_cancelled integer;
  v_attempted integer;
begin
  if v_uid is null and not v_service then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;

  select p.* into v_post
  from public.posts p
  where p.id = p_post_id
  for update;

  if v_post.id is null
     or (not v_service
         and not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer'])) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'post_not_found';
  end if;
  if not v_service and not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;

  -- Lock the post's open jobs so a concurrent claim cannot slip in between.
  perform 1
  from public.scheduled_posts sp
  where sp.post_id = v_post.id
    and sp.status in ('pending', 'retry_wait', 'processing', 'needs_verification')
  for update;

  if exists (
    select 1 from public.scheduled_posts sp
    where sp.post_id = v_post.id and sp.status = 'processing'
  ) then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'job_processing';
  end if;

  select count(*), count(*) filter (where sp.attempt_count > 0)
  into v_cancelled, v_attempted
  from public.scheduled_posts sp
  where sp.post_id = v_post.id and sp.status in ('pending', 'retry_wait');

  if v_cancelled = 0 then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'nothing_to_cancel';
  end if;

  update public.post_variants pv
  set status = 'pending'
  from public.scheduled_posts sp
  where sp.post_variant_id = pv.id
    and sp.post_id = v_post.id
    and sp.status in ('pending', 'retry_wait')
    and pv.status = 'scheduled';

  update public.scheduled_posts sp
  set status = 'cancelled', completed_at = now(), locked_by = null, locked_at = null, lock_expires_at = null
  where sp.post_id = v_post.id and sp.status in ('pending', 'retry_wait');

  -- Back to draft unless part of the post is already out or still in flight.
  if not exists (
    select 1 from public.post_variants pv
    where pv.post_id = v_post.id
      and pv.status in ('publishing', 'published', 'needs_verification', 'scheduled')
  ) then
    update public.posts p
    set status = 'draft', scheduled_at = null
    where p.id = v_post.id;
  else
    perform private.recompute_post_status(v_post.id);
  end if;

  -- Give the plan allowance back when nothing was attempted yet.
  if v_attempted = 0 then
    perform private.increment_usage(v_post.workspace_id, 'scheduled_posts', -1);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- retry_post_variant: "Retry" on a failed variant. New job, new idempotency key.
-- ---------------------------------------------------------------------------
create or replace function public.retry_post_variant(p_variant_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_service boolean := private.is_service_role();
  v_variant public.post_variants;
  v_post    public.posts;
  v_tz      text;
  v_job_id  uuid;
begin
  if v_uid is null and not v_service then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;

  select pv.* into v_variant
  from public.post_variants pv
  where pv.id = p_variant_id
  for update;

  if v_variant.id is null
     or (not v_service
         and not private.has_workspace_role(v_variant.workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer'])) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'variant_not_found';
  end if;
  if not v_service and not private.has_workspace_role(v_variant.workspace_id, array['owner', 'admin', 'editor']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;
  if v_variant.status <> 'failed' then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'variant_not_failed';
  end if;
  if not exists (
    select 1 from public.social_accounts sa
    where sa.id = v_variant.social_account_id and sa.status in ('active', 'expiring_soon')
  ) then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'account_not_ready';
  end if;

  select p.* into v_post from public.posts p where p.id = v_variant.post_id;
  if v_post.deleted_at is not null then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'post_deleted';
  end if;

  select coalesce(v_post.timezone, w.timezone, 'UTC') into v_tz
  from public.workspaces w
  where w.id = v_variant.workspace_id;

  insert into public.scheduled_posts
    (workspace_id, post_id, post_variant_id, social_account_id, scheduled_at, timezone, next_attempt_at, created_by)
  values
    (v_variant.workspace_id, v_variant.post_id, v_variant.id, v_variant.social_account_id, now(), v_tz, now(), v_uid)
  returning id into v_job_id;

  update public.post_variants pv
  set status = 'scheduled', error_code = null, error_message = null
  where pv.id = v_variant.id;

  perform private.recompute_post_status(v_variant.post_id);
  return v_job_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- resolve_variant_verification: the user settles a job whose outcome is
-- unknown. 'published' records it as published; 'retry' closes the old job
-- and queues a fresh one.
-- ---------------------------------------------------------------------------
create or replace function public.resolve_variant_verification(
  p_variant_id        uuid,
  p_resolution        text,
  p_external_post_url text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_service boolean := private.is_service_role();
  v_variant public.post_variants;
  v_job     public.scheduled_posts;
begin
  if v_uid is null and not v_service then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;
  if p_resolution is null or p_resolution not in ('published', 'retry') then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'resolution_unknown';
  end if;

  select pv.* into v_variant
  from public.post_variants pv
  where pv.id = p_variant_id
  for update;

  if v_variant.id is null
     or (not v_service
         and not private.has_workspace_role(v_variant.workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer'])) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'variant_not_found';
  end if;
  if not v_service and not private.has_workspace_role(v_variant.workspace_id, array['owner', 'admin', 'editor']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;

  select sp.* into v_job
  from public.scheduled_posts sp
  where sp.post_variant_id = v_variant.id and sp.status = 'needs_verification'
  for update;

  if v_job.id is null or v_variant.status <> 'needs_verification' then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'variant_not_awaiting_verification';
  end if;

  if p_resolution = 'published' then
    update public.scheduled_posts sp
    set status = 'completed', completed_at = now(), last_error_category = null, last_error_message = null
    where sp.id = v_job.id;

    update public.post_variants pv
    set status = 'published',
        external_post_url = coalesce(nullif(p_external_post_url, ''), pv.external_post_url),
        published_at = coalesce(pv.published_at, now()),
        error_code = null,
        error_message = null
    where pv.id = v_variant.id;
  else
    update public.scheduled_posts sp
    set status = 'failed', completed_at = now(),
        last_error_category = 'unknown',
        last_error_message = 'Outcome could not be verified; retried by a user.'
    where sp.id = v_job.id;

    insert into public.scheduled_posts
      (workspace_id, post_id, post_variant_id, social_account_id, scheduled_at, timezone, next_attempt_at, created_by)
    values
      (v_job.workspace_id, v_job.post_id, v_job.post_variant_id, v_job.social_account_id, now(), v_job.timezone, now(), v_uid);

    update public.post_variants pv
    set status = 'scheduled', error_code = null, error_message = null
    where pv.id = v_variant.id;
  end if;

  perform private.recompute_post_status(v_variant.post_id);
end;
$$;

revoke execute on function public.schedule_post(uuid, timestamptz, text) from public, anon;
revoke execute on function public.reschedule_post(uuid, timestamptz, text) from public, anon;
revoke execute on function public.cancel_scheduled_post(uuid) from public, anon;
revoke execute on function public.retry_post_variant(uuid) from public, anon;
revoke execute on function public.resolve_variant_verification(uuid, text, text) from public, anon;
grant execute on function public.schedule_post(uuid, timestamptz, text) to authenticated, service_role;
grant execute on function public.reschedule_post(uuid, timestamptz, text) to authenticated, service_role;
grant execute on function public.cancel_scheduled_post(uuid) to authenticated, service_role;
grant execute on function public.retry_post_variant(uuid) to authenticated, service_role;
grant execute on function public.resolve_variant_verification(uuid, text, text) to authenticated, service_role;

-- ===========================================================================
-- Worker functions (private) and their service-role-only wrappers (public).
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- claim_due_publish_jobs
-- Due jobs, plus stuck 'processing' jobs whose lock expired. Jobs of accounts
-- that need a reconnect (or are disconnected) are skipped; they resume after
-- reconnect. "for update of sp skip locked": overlapping runs never get the
-- same job.
-- ---------------------------------------------------------------------------
create or replace function private.claim_due_publish_jobs(
  p_batch_size   integer,
  p_worker_id    text,
  p_lock_seconds integer
)
returns setof public.scheduled_posts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if coalesce(p_batch_size, 0) < 1 or coalesce(p_lock_seconds, 0) < 1 or coalesce(p_worker_id, '') = '' then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'claim_arguments';
  end if;

  with due as (
    select sp.id
    from public.scheduled_posts sp
    join public.social_accounts sa on sa.id = sp.social_account_id
    where (
            (sp.status in ('pending', 'retry_wait') and sp.next_attempt_at <= now())
            or (sp.status = 'processing' and sp.lock_expires_at < now())
          )
      and sa.status not in ('needs_reauth', 'disconnected')
    order by sp.next_attempt_at
    limit p_batch_size
    for update of sp skip locked
  ),
  claimed as (
    update public.scheduled_posts sp
    set status = 'processing',
        locked_by = p_worker_id,
        locked_at = now(),
        lock_expires_at = now() + make_interval(secs => p_lock_seconds),
        attempt_count = sp.attempt_count + 1
    from due
    where sp.id = due.id
    returning sp.id
  )
  select coalesce(array_agg(claimed.id), '{}'::uuid[]) into v_ids from claimed;

  if cardinality(v_ids) = 0 then
    return;
  end if;

  update public.post_variants pv
  set status = 'publishing'
  from public.scheduled_posts sp
  where sp.id = any (v_ids)
    and pv.id = sp.post_variant_id
    and pv.status in ('pending', 'scheduled', 'failed');

  perform private.recompute_post_status(q.post_id)
  from (select distinct sp.post_id from public.scheduled_posts sp where sp.id = any (v_ids)) q;

  return query
  select sp.*
  from public.scheduled_posts sp
  where sp.id = any (v_ids)
  order by sp.next_attempt_at;
end;
$$;

-- ---------------------------------------------------------------------------
-- complete_publish_job
-- ---------------------------------------------------------------------------
create or replace function private.complete_publish_job(
  p_job_id            uuid,
  p_external_post_id  text,
  p_external_post_url text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.scheduled_posts;
begin
  select sp.* into v_job from public.scheduled_posts sp where sp.id = p_job_id for update;

  if v_job.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'job_not_found';
  end if;
  if v_job.status = 'completed' then
    return;
  end if;
  if v_job.status not in ('processing', 'needs_verification') then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'job_not_open';
  end if;

  update public.scheduled_posts sp
  set status = 'completed', completed_at = now(),
      locked_by = null, locked_at = null, lock_expires_at = null,
      last_error_category = null, last_error_message = null
  where sp.id = v_job.id;

  update public.post_variants pv
  set status = 'published',
      external_post_id = coalesce(p_external_post_id, pv.external_post_id),
      external_post_url = coalesce(p_external_post_url, pv.external_post_url),
      published_at = coalesce(pv.published_at, now()),
      error_code = null,
      error_message = null
  where pv.id = v_job.post_variant_id;

  perform private.recompute_post_status(v_job.post_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- fail_publish_job
-- p_retry_at not null, a retryable category and attempts left -> 'retry_wait'.
-- Otherwise -> 'failed'. Category 'auth' also moves the account to
-- 'needs_reauth'. Returns the job's new status.
-- ---------------------------------------------------------------------------
create or replace function private.fail_publish_job(
  p_job_id   uuid,
  p_category text,
  p_message  text,
  p_retry_at timestamptz
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job    public.scheduled_posts;
  v_status text;
begin
  if p_category is null or p_category not in (
    'auth', 'rate_limit', 'validation', 'media', 'platform', 'network', 'quota', 'unknown') then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'category_unknown';
  end if;

  select sp.* into v_job from public.scheduled_posts sp where sp.id = p_job_id for update;

  if v_job.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'job_not_found';
  end if;
  if v_job.status not in ('processing', 'needs_verification') then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'job_not_open';
  end if;

  if p_retry_at is not null
     and p_category not in ('auth', 'validation')
     and v_job.attempt_count < v_job.max_attempts then
    v_status := 'retry_wait';

    update public.scheduled_posts sp
    set status = 'retry_wait',
        next_attempt_at = greatest(p_retry_at, now()),
        locked_by = null, locked_at = null, lock_expires_at = null,
        last_error_category = p_category,
        last_error_message = left(p_message, 1000)
    where sp.id = v_job.id;

    update public.post_variants pv
    set status = 'scheduled', error_code = p_category, error_message = left(p_message, 1000)
    where pv.id = v_job.post_variant_id;
  else
    v_status := 'failed';

    update public.scheduled_posts sp
    set status = 'failed', completed_at = now(),
        locked_by = null, locked_at = null, lock_expires_at = null,
        last_error_category = p_category,
        last_error_message = left(p_message, 1000)
    where sp.id = v_job.id;

    update public.post_variants pv
    set status = 'failed', error_code = p_category, error_message = left(p_message, 1000)
    where pv.id = v_job.post_variant_id;
  end if;

  if p_category = 'auth' then
    update public.social_accounts sa
    set status = 'needs_reauth', last_error = 'Reconnect this account to continue publishing.'
    where sa.id = v_job.social_account_id
      and sa.status in ('active', 'expiring_soon', 'error');
  end if;

  perform private.recompute_post_status(v_job.post_id);
  return v_status;
end;
$$;

-- ---------------------------------------------------------------------------
-- continue_publish_job: a multi-step publish needs another run. Saves the
-- resume state; does not count as an attempt.
-- ---------------------------------------------------------------------------
create or replace function private.continue_publish_job(
  p_job_id          uuid,
  p_platform_state  jsonb,
  p_next_attempt_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.scheduled_posts;
begin
  select sp.* into v_job from public.scheduled_posts sp where sp.id = p_job_id for update;

  if v_job.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'job_not_found';
  end if;
  if v_job.status <> 'processing' then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'job_not_processing';
  end if;

  update public.scheduled_posts sp
  set status = 'retry_wait',
      platform_state = p_platform_state,
      next_attempt_at = greatest(coalesce(p_next_attempt_at, now()), now()),
      attempt_count = greatest(sp.attempt_count - 1, 0),
      locked_by = null, locked_at = null, lock_expires_at = null
  where sp.id = v_job.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- mark_publish_job_needs_verification: the outcome is unknown; stop and ask.
-- ---------------------------------------------------------------------------
create or replace function private.mark_publish_job_needs_verification(p_job_id uuid, p_message text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.scheduled_posts;
begin
  select sp.* into v_job from public.scheduled_posts sp where sp.id = p_job_id for update;

  if v_job.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'job_not_found';
  end if;
  if v_job.status <> 'processing' then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'job_not_processing';
  end if;

  update public.scheduled_posts sp
  set status = 'needs_verification',
      locked_by = null, locked_at = null, lock_expires_at = null,
      last_error_category = 'unknown',
      last_error_message = left(p_message, 1000)
  where sp.id = v_job.id;

  update public.post_variants pv
  set status = 'needs_verification', error_code = 'unknown', error_message = left(p_message, 1000)
  where pv.id = v_job.post_variant_id;

  perform private.recompute_post_status(v_job.post_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- release_publish_jobs: the worker ran out of time before starting these.
-- Returns how many jobs went back to the queue.
-- ---------------------------------------------------------------------------
create or replace function private.release_publish_jobs(p_job_ids uuid[], p_worker_id text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  with released as (
    update public.scheduled_posts sp
    set status = case when sp.attempt_count > 1 then 'retry_wait' else 'pending' end,
        attempt_count = greatest(sp.attempt_count - 1, 0),
        locked_by = null, locked_at = null, lock_expires_at = null
    where sp.id = any (coalesce(p_job_ids, '{}'::uuid[]))
      and sp.status = 'processing'
      and sp.locked_by = p_worker_id
    returning sp.id
  )
  select coalesce(array_agg(released.id), '{}'::uuid[]) into v_ids from released;

  if cardinality(v_ids) = 0 then
    return 0;
  end if;

  update public.post_variants pv
  set status = 'scheduled'
  from public.scheduled_posts sp
  where sp.id = any (v_ids)
    and pv.id = sp.post_variant_id
    and pv.status = 'publishing';

  perform private.recompute_post_status(q.post_id)
  from (select distinct sp.post_id from public.scheduled_posts sp where sp.id = any (v_ids)) q;

  return cardinality(v_ids);
end;
$$;

-- ---------------------------------------------------------------------------
-- fail_missed_publish_jobs: reconciliation. A job still 'pending' long after
-- its time is failed ("missed window") instead of being published very late.
-- The threshold is workspaces.settings.missed_window_hours, else p_default_hours.
-- ---------------------------------------------------------------------------
create or replace function private.fail_missed_publish_jobs(p_default_hours integer default 24)
returns setof public.scheduled_posts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  with missed as (
    select sp.id
    from public.scheduled_posts sp
    join public.workspaces w on w.id = sp.workspace_id
    where sp.status = 'pending'
      and sp.scheduled_at < now() - make_interval(hours => greatest(
            case
              when (w.settings ->> 'missed_window_hours') ~ '^[0-9]{1,4}$'
                then (w.settings ->> 'missed_window_hours')::integer
              else coalesce(p_default_hours, 24)
            end, 1))
    for update of sp skip locked
  ),
  failed as (
    update public.scheduled_posts sp
    set status = 'failed', completed_at = now(),
        last_error_category = 'missed_window',
        last_error_message = 'The scheduled time passed before the post could be published.'
    from missed
    where sp.id = missed.id
    returning sp.id
  )
  select coalesce(array_agg(failed.id), '{}'::uuid[]) into v_ids from failed;

  if cardinality(v_ids) = 0 then
    return;
  end if;

  update public.post_variants pv
  set status = 'failed',
      error_code = 'missed_window',
      error_message = 'The scheduled time passed before the post could be published.'
  from public.scheduled_posts sp
  where sp.id = any (v_ids)
    and pv.id = sp.post_variant_id
    and pv.status in ('scheduled', 'pending');

  perform private.recompute_post_status(q.post_id)
  from (select distinct sp.post_id from public.scheduled_posts sp where sp.id = any (v_ids)) q;

  return query
  select sp.* from public.scheduled_posts sp where sp.id = any (v_ids);
end;
$$;

revoke execute on function private.claim_due_publish_jobs(integer, text, integer) from public, anon, authenticated;
revoke execute on function private.complete_publish_job(uuid, text, text) from public, anon, authenticated;
revoke execute on function private.fail_publish_job(uuid, text, text, timestamptz) from public, anon, authenticated;
revoke execute on function private.continue_publish_job(uuid, jsonb, timestamptz) from public, anon, authenticated;
revoke execute on function private.mark_publish_job_needs_verification(uuid, text) from public, anon, authenticated;
revoke execute on function private.release_publish_jobs(uuid[], text) from public, anon, authenticated;
revoke execute on function private.fail_missed_publish_jobs(integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Public wrappers: executable only with the secret key (service_role).
-- ---------------------------------------------------------------------------
create or replace function public.claim_due_publish_jobs(p_batch_size integer, p_worker_id text, p_lock_seconds integer)
returns setof public.scheduled_posts
language sql
security definer
set search_path = ''
as $$
  select * from private.claim_due_publish_jobs(p_batch_size, p_worker_id, p_lock_seconds);
$$;

create or replace function public.complete_publish_job(p_job_id uuid, p_external_post_id text, p_external_post_url text)
returns void
language sql
security definer
set search_path = ''
as $$
  select private.complete_publish_job(p_job_id, p_external_post_id, p_external_post_url);
$$;

create or replace function public.fail_publish_job(p_job_id uuid, p_category text, p_message text, p_retry_at timestamptz)
returns text
language sql
security definer
set search_path = ''
as $$
  select private.fail_publish_job(p_job_id, p_category, p_message, p_retry_at);
$$;

create or replace function public.continue_publish_job(p_job_id uuid, p_platform_state jsonb, p_next_attempt_at timestamptz)
returns void
language sql
security definer
set search_path = ''
as $$
  select private.continue_publish_job(p_job_id, p_platform_state, p_next_attempt_at);
$$;

create or replace function public.mark_publish_job_needs_verification(p_job_id uuid, p_message text)
returns void
language sql
security definer
set search_path = ''
as $$
  select private.mark_publish_job_needs_verification(p_job_id, p_message);
$$;

create or replace function public.release_publish_jobs(p_job_ids uuid[], p_worker_id text)
returns integer
language sql
security definer
set search_path = ''
as $$
  select private.release_publish_jobs(p_job_ids, p_worker_id);
$$;

create or replace function public.fail_missed_publish_jobs(p_default_hours integer default 24)
returns setof public.scheduled_posts
language sql
security definer
set search_path = ''
as $$
  select * from private.fail_missed_publish_jobs(p_default_hours);
$$;

revoke execute on function public.claim_due_publish_jobs(integer, text, integer) from public, anon, authenticated;
revoke execute on function public.complete_publish_job(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.fail_publish_job(uuid, text, text, timestamptz) from public, anon, authenticated;
revoke execute on function public.continue_publish_job(uuid, jsonb, timestamptz) from public, anon, authenticated;
revoke execute on function public.mark_publish_job_needs_verification(uuid, text) from public, anon, authenticated;
revoke execute on function public.release_publish_jobs(uuid[], text) from public, anon, authenticated;
revoke execute on function public.fail_missed_publish_jobs(integer) from public, anon, authenticated;
grant execute on function public.claim_due_publish_jobs(integer, text, integer) to service_role;
grant execute on function public.complete_publish_job(uuid, text, text) to service_role;
grant execute on function public.fail_publish_job(uuid, text, text, timestamptz) to service_role;
grant execute on function public.continue_publish_job(uuid, jsonb, timestamptz) to service_role;
grant execute on function public.mark_publish_job_needs_verification(uuid, text) to service_role;
grant execute on function public.release_publish_jobs(uuid[], text) to service_role;
grant execute on function public.fail_missed_publish_jobs(integer) to service_role;
