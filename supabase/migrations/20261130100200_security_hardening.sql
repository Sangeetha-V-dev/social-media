-- 18 security_hardening
-- Controls that lived only in Server Actions are moved into the database, so
-- they hold for every write, also one sent straight to the Data API with a
-- member's own session:
--   1. media: the server-written columns of media_assets are closed, and an
--      object can only be uploaded for a reserved row of the caller;
--      social_accounts can no longer be hard-deleted with a user session
--   2. scheduling: the approval rule and the audit entries are inside
--      schedule_post / reschedule_post / cancel_scheduled_post, and the
--      monthly limit is checked on a locked counter row
--   3. posts: approval only through approve_post (audited, version checked);
--      reject_post takes the same version; a change of a post's variants or
--      media moves posts.updated_at, so the version covers the whole post
--   4. automations: audit, plan limit on activation, auto-send switched off
--      when the steps change
--   5. invitations: audit, seat limit, closed invitations stay closed
--   6. automation runs: a run can be put back in the queue until a later time
--   7. rate limit: one slot of a counter can be given back
-- Expand-only: new columns are nullable, new parameters have defaults, and the
-- code that is deployed now keeps working.

-- ===========================================================================
-- 0. Helpers
-- ===========================================================================

-- A numeric plan limit of the workspace's plan, or null for "no limit".
-- Security definer: an inactive plan is not visible through RLS, and a limit
-- that cannot be read must not become "no limit".
create or replace function private.plan_limit(p_workspace_id uuid, p_key text)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when (sp.limits ->> p_key) ~ '^[0-9]{1,15}$' then (sp.limits ->> p_key)::bigint
    else null
  end
  from public.workspaces w
  join public.subscription_plans sp on sp.id = w.plan_id
  where w.id = p_workspace_id;
$$;

revoke execute on function private.plan_limit(uuid, text) from public, anon;
grant execute on function private.plan_limit(uuid, text) to authenticated;

-- Audit entry written from a trigger that runs with the caller's own role
-- (private.log_activity is not executable by `authenticated`). A signed-in
-- caller can only produce entries for a workspace they are an active member
-- of, with themselves as the actor; anything else is silently not written
-- (the statement that fired the trigger is refused by RLS anyway).
create or replace function private.audit_user_write(
  p_workspace_id uuid,
  p_action       text,
  p_entity_type  text,
  p_entity_id    uuid,
  p_metadata     jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is not null and not exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id = v_uid
      and wm.status = 'active'
  ) then
    return;
  end if;
  perform private.log_activity(p_workspace_id, p_action, p_entity_type, p_entity_id, p_metadata);
end;
$$;

revoke execute on function private.audit_user_write(uuid, text, text, uuid, jsonb) from public, anon;
grant execute on function private.audit_user_write(uuid, text, text, uuid, jsonb) to authenticated;

-- Member seats. The workspace row is locked ("for no key update": foreign key
-- checks of other writes are not blocked), so two writers cannot take the last
-- seat together.
--   p_count_invitations true  (a new or re-armed invitation): members plus the
--     pending, unexpired invitations (without p_ignore_invitation_id) plus one
--     must fit the plan. The same count as the Server Action.
--   p_count_invitations false (an invitation is accepted): members plus one.
create or replace function private.assert_member_seat(
  p_workspace_id         uuid,
  p_ignore_invitation_id uuid,
  p_count_invitations    boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit bigint;
  v_used  bigint;
begin
  perform 1 from public.workspaces w where w.id = p_workspace_id for no key update;

  v_limit := private.plan_limit(p_workspace_id, 'max_members');
  if v_limit is null then
    return;
  end if;

  select count(*) into v_used
  from public.workspace_members wm
  where wm.workspace_id = p_workspace_id;

  if p_count_invitations then
    v_used := v_used + (
      select count(*)
      from public.workspace_invitations wi
      where wi.workspace_id = p_workspace_id
        and wi.status = 'pending'
        and wi.expires_at > now()
        and wi.id is distinct from p_ignore_invitation_id
    );
  end if;

  if v_used + 1 > v_limit then
    raise exception 'LIMIT_REACHED' using errcode = 'SF429', detail = 'max_members';
  end if;
end;
$$;

revoke execute on function private.assert_member_seat(uuid, uuid, boolean) from public, anon;
grant execute on function private.assert_member_seat(uuid, uuid, boolean) to authenticated;

-- Automations: the number of ACTIVE workflows may not pass the plan limit.
create or replace function private.assert_automation_slot(p_workspace_id uuid, p_workflow_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit  bigint;
  v_active bigint;
begin
  perform 1 from public.workspaces w where w.id = p_workspace_id for no key update;

  v_limit := private.plan_limit(p_workspace_id, 'max_automations');
  if v_limit is null then
    return;
  end if;

  select count(*) into v_active
  from public.automation_workflows aw
  where aw.workspace_id = p_workspace_id
    and aw.status = 'active'
    and aw.id is distinct from p_workflow_id;

  if v_active + 1 > v_limit then
    raise exception 'LIMIT_REACHED' using errcode = 'SF429', detail = 'max_automations';
  end if;
end;
$$;

revoke execute on function private.assert_automation_slot(uuid, uuid) from public, anon;
grant execute on function private.assert_automation_slot(uuid, uuid) to authenticated;

-- ===========================================================================
-- 1. Media
-- ===========================================================================

-- status, size_bytes, mime_type and kind describe what Storage really holds.
-- They are written when the row is reserved (insert, as the browser's claim)
-- and afterwards only by the server, which reads the object's metadata first.
-- A user session keeps: file_name, width, height, duration_ms, alt_text,
-- folder, tags, checksum_sha256, deleted_at.
revoke update (status, size_bytes, mime_type, kind) on table public.media_assets from authenticated;

-- Is there an upload reserved by the caller for exactly this object?
-- Security definer so the answer does not depend on the select policy.
create or replace function private.media_upload_reserved(p_object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.media_assets ma
    where ma.storage_path = p_object_name
      and ma.bucket = 'media'
      and ma.status = 'uploading'
      and ma.deleted_at is null
      and ma.uploaded_by = (select auth.uid())
  );
$$;

revoke execute on function private.media_upload_reserved(text) from public, anon;
grant execute on function private.media_upload_reserved(text) to authenticated, service_role;

-- An object may be created in the media bucket only at the path of a row that
-- the caller reserved and that is still 'uploading'. Without this a member
-- could fill the workspace folder with objects no row (and no quota) knows.
alter policy "media_insert_writers"
on storage.objects
with check (
  bucket_id = 'media'
  and private.try_uuid((storage.foldername(name))[1]) in
      (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor', 'contributor']))
  and private.media_upload_reserved(name)
);

-- ---------------------------------------------------------------------------
-- social_accounts: no hard delete with a user session. A deleted row cascades
-- to the credentials, comments, conversations, analytics and jobs of the
-- account, without revoking the token at the platform and without an audit
-- entry. Disconnecting keeps the row (status 'disconnected'); the server
-- removes a row only when a connection attempt is rolled back.
-- ---------------------------------------------------------------------------
revoke delete on table public.social_accounts from authenticated;
drop policy "social_accounts_delete_admins" on public.social_accounts;

-- ===========================================================================
-- 2. Scheduling
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- schedule_post: as in 10, plus
--   * a workspace that requires approval: a user session can schedule only an
--     approved post (the server, with the secret key, is not restricted)
--   * the audit entry is written here, in the same transaction
-- ---------------------------------------------------------------------------
create or replace function public.schedule_post(p_post_id uuid, p_scheduled_at timestamptz, p_timezone text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_service  boolean := private.is_service_role();
  v_post     public.posts;
  v_approval boolean;
  v_count    integer;
  v_limit    bigint;
  v_used     bigint;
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

  if not v_service and v_post.status <> 'approved' then
    select w.approval_required into v_approval
    from public.workspaces w
    where w.id = v_post.workspace_id;
    if coalesce(v_approval, true) then
      raise exception 'FORBIDDEN' using errcode = '42501', detail = 'approval_required';
    end if;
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
    -- The counter row of the month is created if missing and then locked, so
    -- two calls at limit - 1 cannot both pass (as consume_ai_credits does).
    insert into public.usage_counters (workspace_id, period_start, metric, value)
    values (v_post.workspace_id, private.usage_period_start('scheduled_posts'), 'scheduled_posts', 0)
    on conflict (workspace_id, period_start, metric) do nothing;

    select uc.value into v_used
    from public.usage_counters uc
    where uc.workspace_id = v_post.workspace_id
      and uc.metric = 'scheduled_posts'
      and uc.period_start = private.usage_period_start('scheduled_posts')
    for update;
    if coalesce(v_used, 0) + 1 > v_limit then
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

  perform private.log_activity(
    v_post.workspace_id, 'post.scheduled', 'post', v_post.id,
    jsonb_build_object(
      'title', v_post.title,
      'scheduled_at', p_scheduled_at,
      'timezone', p_timezone,
      'targets', v_count,
      'status_before', v_post.status
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- reschedule_post: as in 10, plus the audit entry. No approval rule: the jobs
-- it moves exist only because schedule_post accepted the post, and moving the
-- time changes nothing a reviewer approved.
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

  perform private.log_activity(
    v_post.workspace_id, 'post.rescheduled', 'post', v_post.id,
    jsonb_build_object(
      'title', v_post.title,
      'scheduled_at', p_scheduled_at,
      'timezone', p_timezone,
      'scheduled_at_before', v_post.scheduled_at,
      'jobs', v_moved
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- cancel_scheduled_post: as in 10, plus the audit entry.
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

  perform private.log_activity(
    v_post.workspace_id, 'post.schedule_cancelled', 'post', v_post.id,
    jsonb_build_object(
      'title', v_post.title,
      'status_before', v_post.status,
      'scheduled_at_before', v_post.scheduled_at,
      'jobs', v_cancelled
    )
  );
end;
$$;

-- ===========================================================================
-- 3. Posts
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Status guard for writes made with a user session (replaces the one of 17).
-- 'approved' can no longer be set by a table update: it is reached only
-- through approve_post(), which runs as the function owner, checks the role
-- and the version, and writes the audit entry. What a user session may still
-- do directly:
--   draft            -> pending_approval   submit
--   pending_approval -> draft              withdraw
--   approved         -> draft              a publisher takes the approval back
-- Leaving draft clears the rejection, for every caller (as before).
-- ---------------------------------------------------------------------------
create or replace function private.posts_guard_status()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  if old.status = 'draft' then
    new.rejection_reason := null;
    new.rejected_by := null;
    new.rejected_at := null;
  end if;

  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if old.status = 'draft' and new.status = 'pending_approval' then
    return new;
  elsif old.status = 'pending_approval' and new.status = 'draft' then
    return new;
  elsif old.status = 'approved' and new.status = 'draft'
        and private.has_workspace_role(new.workspace_id, array['owner', 'admin', 'editor']) then
    new.approved_by := null;
    new.approved_at := null;
    return new;
  end if;

  raise exception 'FORBIDDEN' using errcode = '42501', detail = 'post_status_transition';
end;
$$;

-- ---------------------------------------------------------------------------
-- The version of a post covers its variants and its media.
-- posts.updated_at is the version token of update_post_with_variants,
-- approve_post and reject_post. A contributor may change the variants and the
-- media of an own post that waits for approval with plain table writes, which
-- did not move the token; a reviewer could then approve text they never saw.
-- Now every such change moves it. Result columns of a variant (status,
-- external ids, errors) are written by the publisher and do not count.
-- Security definer: the writer has no update grant on posts.updated_at.
-- ---------------------------------------------------------------------------
create or replace function private.touch_parent_post()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_post_id uuid;
begin
  if tg_op = 'DELETE' then
    v_post_id := old.post_id;
  else
    v_post_id := new.post_id;
  end if;

  -- now() is the transaction time: several changes in one transaction move the
  -- post once, and to the same value update_post_with_variants returned.
  update public.posts p
  set updated_at = now()
  where p.id = v_post_id
    and p.updated_at is distinct from now();

  return null;
end;
$$;

revoke execute on function private.touch_parent_post() from public, anon, authenticated;

create trigger post_variants_touch_post
after insert or delete or update of content, platform_options, social_account_id on public.post_variants
for each row execute function private.touch_parent_post();

create trigger post_media_touch_post
after insert or update or delete on public.post_media
for each row execute function private.touch_parent_post();

-- ---------------------------------------------------------------------------
-- approve_post: a publisher approves a post that waits for approval.
-- p_expected_updated_at is the posts.updated_at the reviewer saw; when the
-- post (or its variants or media) changed since, the call is refused with
-- CONFLICT / stale_version. Null skips the comparison.
-- ---------------------------------------------------------------------------
create or replace function public.approve_post(p_post_id uuid, p_expected_updated_at timestamptz default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_post public.posts;
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;

  select p.* into v_post
  from public.posts p
  where p.id = p_post_id and p.deleted_at is null
  for update;

  if v_post.id is null
     or not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer']) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'post_not_found';
  end if;
  if not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;
  if v_post.status <> 'pending_approval' then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'post_not_pending_approval';
  end if;
  if p_expected_updated_at is not null and v_post.updated_at is distinct from p_expected_updated_at then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'stale_version';
  end if;

  update public.posts p
  set status      = 'approved',
      approved_by = v_uid,
      approved_at = now()
  where p.id = v_post.id;

  perform private.log_activity(
    v_post.workspace_id, 'post.approved', 'post', v_post.id,
    jsonb_build_object('title', v_post.title, 'author_id', v_post.author_id, 'version', v_post.updated_at)
  );
end;
$$;

revoke execute on function public.approve_post(uuid, timestamptz) from public, anon;
grant execute on function public.approve_post(uuid, timestamptz) to authenticated;

-- ---------------------------------------------------------------------------
-- reject_post: as in 17, plus the optional version and the audit entry.
-- The two-argument function is replaced (two overloads would make a call with
-- named arguments ambiguous); a call without the new argument still works.
-- ---------------------------------------------------------------------------
drop function public.reject_post(uuid, text);

create or replace function public.reject_post(
  p_post_id             uuid,
  p_reason              text,
  p_expected_updated_at timestamptz default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_post   public.posts;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;

  select p.* into v_post
  from public.posts p
  where p.id = p_post_id and p.deleted_at is null
  for update;

  if v_post.id is null
     or not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer']) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'post_not_found';
  end if;
  if not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;
  if v_post.status <> 'pending_approval' then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'post_not_pending_approval';
  end if;
  if p_expected_updated_at is not null and v_post.updated_at is distinct from p_expected_updated_at then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'stale_version';
  end if;
  if v_reason = '' then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'reason_required';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'reason_too_long';
  end if;

  update public.posts p
  set status           = 'draft',
      rejection_reason = v_reason,
      rejected_by      = v_uid,
      rejected_at      = now()
  where p.id = v_post.id;

  perform private.log_activity(
    v_post.workspace_id, 'post.rejected', 'post', v_post.id,
    jsonb_build_object('title', v_post.title, 'author_id', v_post.author_id, 'reason', v_reason)
  );
end;
$$;

revoke execute on function public.reject_post(uuid, text, timestamptz) from public, anon;
grant execute on function public.reject_post(uuid, text, timestamptz) to authenticated;

-- ===========================================================================
-- 4. Automations
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- One trigger for every write of a workflow. Security invoker, so
-- current_user tells a user session from the server and from the database
-- functions (which run as their owner).
--   every caller:  a change of the trigger, the conditions or the actions
--                  switches auto-send off. The opt-in was given for the steps
--                  of that moment; it has to be given again for the new ones.
--   user session:  activating a workflow needs a free slot of the plan;
--                  create, change, status change and delete are audited.
-- The platform capability check stays in the Server Action: it needs the
-- adapters' capability data, which the database does not have.
-- ---------------------------------------------------------------------------
create or replace function private.automation_workflows_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_user               boolean := current_user in ('authenticated', 'anon');
  v_definition_changed boolean := false;
  v_auto_send_off      boolean := false;
  v_action_types       jsonb;
begin
  if tg_op = 'DELETE' then
    if v_user then
      perform private.audit_user_write(
        old.workspace_id, 'automation.deleted', 'automation_workflow', old.id,
        jsonb_build_object('name', old.name, 'status', old.status)
      );
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    v_definition_changed :=
      new.actions is distinct from old.actions
      or new.conditions is distinct from old.conditions
      or new.trigger_type is distinct from old.trigger_type
      or new.trigger_config is distinct from old.trigger_config;

    if v_definition_changed and old.auto_send_enabled and new.auto_send_enabled then
      new.auto_send_enabled := false;
      new.auto_send_daily_cap := null;
      new.auto_send_enabled_by := null;
      new.auto_send_enabled_at := null;
      new.requires_approval := true;
      v_auto_send_off := true;
    end if;
  end if;

  if not v_user then
    -- The server (and the table owner) may write the log directly; the secret
    -- key has no access to the private schema.
    if v_auto_send_off then
      insert into public.activity_logs (workspace_id, actor_id, actor_type, action, entity_type, entity_id, metadata)
      values (new.workspace_id, null, 'system', 'automation.auto_send_disabled', 'automation_workflow', new.id,
              jsonb_build_object('reason', 'definition_changed'));
    end if;
    return new;
  end if;

  -- Somebody who may not manage workflows is refused by the policy; do not
  -- lock, count or audit for them.
  if not private.has_workspace_role(new.workspace_id, array['owner', 'admin']) then
    return new;
  end if;

  if new.status = 'active' and (tg_op = 'INSERT' or old.status is distinct from 'active') then
    perform private.assert_automation_slot(new.workspace_id, new.id);
  end if;

  select coalesce(jsonb_agg(step ->> 'type'), '[]'::jsonb) into v_action_types
  from jsonb_array_elements(new.actions) as step;

  if tg_op = 'INSERT' then
    perform private.audit_user_write(
      new.workspace_id, 'automation.created', 'automation_workflow', new.id,
      jsonb_build_object(
        'name', new.name,
        'status', new.status,
        'trigger', new.trigger_type,
        'conditions', jsonb_array_length(new.conditions),
        'actions', v_action_types
      )
    );
    return new;
  end if;

  if v_definition_changed
     or new.name is distinct from old.name
     or new.description is distinct from old.description
     or new.requires_approval is distinct from old.requires_approval then
    perform private.audit_user_write(
      new.workspace_id, 'automation.updated', 'automation_workflow', new.id,
      jsonb_build_object(
        'renamed', new.name is distinct from old.name,
        'definition_changed', v_definition_changed,
        'version', new.definition_version,
        'trigger', new.trigger_type,
        'actions', v_action_types,
        'requires_approval', new.requires_approval,
        'auto_send_disabled', v_auto_send_off
      )
    );
  end if;

  if new.status is distinct from old.status then
    perform private.audit_user_write(
      new.workspace_id,
      case new.status
        when 'active' then 'automation.activated'
        when 'paused' then 'automation.paused'
        else 'automation.status_changed'
      end,
      'automation_workflow', new.id,
      jsonb_build_object('from', old.status, 'to', new.status)
    );
  end if;

  return new;
end;
$$;

revoke execute on function private.automation_workflows_guard() from public, anon, authenticated;

create trigger automation_workflows_guard
before insert or update on public.automation_workflows
for each row execute function private.automation_workflows_guard();

create trigger automation_workflows_audit_delete
after delete on public.automation_workflows
for each row execute function private.automation_workflows_guard();

-- ===========================================================================
-- 5. Invitations
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- One trigger for every write of an invitation (security invoker, see 4).
--   every caller:  an accepted, revoked or expired invitation never becomes
--                  pending again and never gets a new token. Re-sending
--                  refreshes a still-pending row only.
--   user session:  a closed invitation cannot be changed at all; the expiry is
--                  at most 8 days ahead (the application uses 7); a new
--                  invitation, and a lapsed one that is re-sent, needs a free
--                  seat; insert, re-send, revoke and role change are audited.
-- ---------------------------------------------------------------------------
create or replace function private.workspace_invitations_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_user  boolean := current_user in ('authenticated', 'anon');
  v_admin boolean;
begin
  if tg_op = 'UPDATE' and old.status <> 'pending' then
    if new.status = 'pending' or new.token_hash is distinct from old.token_hash then
      raise exception 'CONFLICT' using errcode = 'SF409', detail = 'invitation_' || old.status;
    end if;
    if v_user and (new.status, new.role, new.expires_at) is distinct from (old.status, old.role, old.expires_at) then
      raise exception 'CONFLICT' using errcode = 'SF409', detail = 'invitation_' || old.status;
    end if;
  end if;

  if not v_user then
    return new;
  end if;

  -- Somebody who may not invite is refused by the policy; do not lock, count
  -- or audit for them.
  v_admin := private.has_workspace_role(new.workspace_id, array['owner', 'admin']);
  if not v_admin then
    return new;
  end if;

  if new.expires_at > now() + interval '8 days'
     and (tg_op = 'INSERT' or new.expires_at is distinct from old.expires_at) then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'expires_at_range';
  end if;

  if tg_op = 'INSERT' then
    if new.status = 'pending' and new.expires_at > now() then
      perform private.assert_member_seat(new.workspace_id, new.id, true);
    end if;
    perform private.audit_user_write(
      new.workspace_id, 'member.invited', 'workspace_invitation', new.id,
      jsonb_build_object('email', new.email, 'role', new.role, 'expires_at', new.expires_at)
    );
    return new;
  end if;

  -- A lapsed invitation holds no seat. Re-sending it takes one again.
  if new.status = 'pending' and old.expires_at <= now() and new.expires_at > now() then
    perform private.assert_member_seat(new.workspace_id, new.id, true);
  end if;

  if new.status is distinct from old.status then
    perform private.audit_user_write(
      new.workspace_id,
      case new.status when 'revoked' then 'invitation.revoked' else 'invitation.status_changed' end,
      'workspace_invitation', new.id,
      jsonb_build_object('email', new.email, 'role', new.role, 'from', old.status, 'to', new.status)
    );
  end if;
  if new.token_hash is distinct from old.token_hash then
    perform private.audit_user_write(
      new.workspace_id, 'invitation.resent', 'workspace_invitation', new.id,
      jsonb_build_object('email', new.email, 'role', new.role, 'expires_at', new.expires_at)
    );
  end if;
  if new.role is distinct from old.role then
    perform private.audit_user_write(
      new.workspace_id, 'invitation.role_changed', 'workspace_invitation', new.id,
      jsonb_build_object('email', new.email, 'before', old.role, 'after', new.role)
    );
  end if;

  return new;
end;
$$;

revoke execute on function private.workspace_invitations_guard() from public, anon, authenticated;

create trigger workspace_invitations_guard
before insert or update on public.workspace_invitations
for each row execute function private.workspace_invitations_guard();

-- ---------------------------------------------------------------------------
-- accept_invitation: as in 03, plus
--   * a new member needs a free seat of the plan (LIMIT_REACHED / max_members)
--   * the audit entry member.joined is written here
-- ---------------------------------------------------------------------------
create or replace function public.accept_invitation(p_token text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid        uuid := (select auth.uid());
  v_email      text;
  v_invitation public.workspace_invitations;
  v_slug       text;
  v_member_id  uuid;
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;
  if coalesce(p_token, '') = '' then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'invitation_not_found';
  end if;

  select lower(u.email) into v_email
  from auth.users u
  where u.id = v_uid and u.email_confirmed_at is not null;

  select wi.* into v_invitation
  from public.workspace_invitations wi
  where wi.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
  for update;

  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'invitation_not_found';
  end if;
  -- The same answer for "wrong person" and "unknown token": do not confirm
  -- that a token is real to somebody it was not sent to.
  if v_email is null or v_email <> v_invitation.email then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'invitation_not_found';
  end if;
  if v_invitation.status <> 'pending' then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'invitation_' || v_invitation.status;
  end if;
  if v_invitation.expires_at <= now() then
    -- The row is flipped to 'expired' by the cleanup job (a write here would
    -- be rolled back by the exception).
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'invitation_expired';
  end if;

  select w.slug into v_slug
  from public.workspaces w
  where w.id = v_invitation.workspace_id and w.deleted_at is null;
  if v_slug is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'workspace_not_found';
  end if;

  -- Already a member: keep the existing role, just close the invitation.
  if not exists (
    select 1 from public.workspace_members wm
    where wm.workspace_id = v_invitation.workspace_id and wm.user_id = v_uid
  ) then
    perform private.assert_member_seat(v_invitation.workspace_id, v_invitation.id, false);

    insert into public.workspace_members (workspace_id, user_id, role, status, invited_by)
    values (v_invitation.workspace_id, v_uid, v_invitation.role, 'active', v_invitation.invited_by)
    on conflict (workspace_id, user_id) do nothing
    returning id into v_member_id;
  end if;

  update public.workspace_invitations
  set status = 'accepted', accepted_at = now()
  where id = v_invitation.id;

  update public.profiles
  set default_workspace_id = v_invitation.workspace_id
  where id = v_uid and default_workspace_id is null;

  if v_member_id is not null then
    perform private.log_activity(
      v_invitation.workspace_id, 'member.joined', 'workspace_member', v_member_id,
      jsonb_build_object('role', v_invitation.role, 'via', 'invitation', 'invitation_id', v_invitation.id)
    );
  end if;

  return v_slug;
end;
$$;

-- ===========================================================================
-- 6. Automation runs: back to the queue until a later time
-- ===========================================================================

-- A queued run is not claimed before this time. Null = as soon as possible.
alter table public.automation_runs
  add column available_at timestamptz;

-- claim_automation_runs: as in 14, and a deferred run waits for its time.
create or replace function private.claim_automation_runs(p_batch_size integer, p_worker_id text)
returns setof public.automation_runs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(p_batch_size, 0) < 1 or coalesce(p_worker_id, '') = '' then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'claim_arguments';
  end if;

  return query
  with due as (
    select ar.id
    from public.automation_runs ar
    join public.automation_workflows aw on aw.id = ar.workflow_id
    where ar.status = 'queued'
      and aw.status = 'active'
      and (ar.available_at is null or ar.available_at <= now())
    order by ar.created_at
    limit p_batch_size
    for update of ar skip locked
  )
  update public.automation_runs ar
  set status = 'running',
      locked_by = p_worker_id,
      started_at = now()
  from due
  where ar.id = due.id
  returning ar.*;
end;
$$;

-- defer_automation_run: the worker claimed a run but a fact it needs is not
-- known yet (for example the sentiment of a comment). The run goes back to
-- 'queued' and is offered again at p_until (at most one hour ahead). Only a
-- run that is 'running' can be deferred, and the engine does so before any
-- action ran, so nothing can happen twice. started_at is cleared: a deferred
-- run does not count towards the per-hour and per-day caps.
create or replace function private.defer_automation_run(p_run_id uuid, p_until timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.automation_runs;
begin
  if p_run_id is null or p_until is null then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'defer_arguments';
  end if;

  select ar.* into v_run from public.automation_runs ar where ar.id = p_run_id for update;

  if v_run.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'run_not_found';
  end if;
  if v_run.status <> 'running' then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'run_not_running';
  end if;

  update public.automation_runs ar
  set status = 'queued',
      locked_by = null,
      started_at = null,
      available_at = least(greatest(p_until, now()), now() + interval '1 hour')
  where ar.id = v_run.id;
end;
$$;

revoke execute on function private.defer_automation_run(uuid, timestamptz) from public, anon, authenticated;

create or replace function public.defer_automation_run(p_run_id uuid, p_until timestamptz)
returns void
language sql
security definer
set search_path = ''
as $$
  select private.defer_automation_run(p_run_id, p_until);
$$;

revoke execute on function public.defer_automation_run(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.defer_automation_run(uuid, timestamptz) to service_role;

-- ===========================================================================
-- 7. Rate limit: give one slot back
-- ===========================================================================

-- release_rate_limit: undoes one check_rate_limit() call of the CURRENT window
-- (never below zero). For a slot that was reserved before an action that then
-- certainly did not happen: the automation engine reserves one slot of a
-- workflow's daily auto-send cap before it sends, and a reply the platform
-- refused must not use the cap up. When the window changed between the two
-- calls there is nothing to give back and nothing happens.
-- Returns the new count, or null when the window has no counter.
create or replace function private.release_rate_limit(p_key text, p_window_seconds integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_window_start timestamptz;
  v_count        integer;
begin
  if coalesce(p_key, '') = '' or p_window_seconds is null or p_window_seconds < 1 then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'rate_limit_arguments';
  end if;

  v_window_start := to_timestamp(
    floor(extract(epoch from clock_timestamp()) / p_window_seconds) * p_window_seconds
  );

  update public.rate_limit_counters rlc
  set count = greatest(rlc.count - 1, 0)
  where rlc.key = p_key and rlc.window_start = v_window_start
  returning rlc.count into v_count;

  return v_count;
end;
$$;

revoke execute on function private.release_rate_limit(text, integer) from public, anon, authenticated;

create or replace function public.release_rate_limit(p_key text, p_window_seconds integer)
returns integer
language sql
security definer
set search_path = ''
as $$
  select private.release_rate_limit(p_key, p_window_seconds);
$$;

revoke execute on function public.release_rate_limit(text, integer) from public, anon, authenticated;
grant execute on function public.release_rate_limit(text, integer) to service_role;
