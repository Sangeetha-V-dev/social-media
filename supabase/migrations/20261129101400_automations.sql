-- 14 automations
-- automation_workflows, automation_runs, the approval rule for outbound
-- actions, the audited auto-send opt-in and the worker functions.

-- Does the action list contain a step that sends something to another person
-- on a platform (public reply or direct message)? These are the action types
-- the automation engine must use for outbound sends:
--   send_reply            reply to a comment
--   send_message          direct message
--   send_template_reply   approved template sent as a reply or message
create or replace function private.actions_send_externally(p_actions jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_actions is null or jsonb_typeof(p_actions) <> 'array' then false
    else exists (
      select 1
      from jsonb_array_elements(p_actions) as step
      where step ->> 'type' in ('send_reply', 'send_message', 'send_template_reply')
    )
  end;
$$;

revoke execute on function private.actions_send_externally(jsonb) from public, anon;
-- Called from a check constraint, so the writing role must be able to run it.
grant execute on function private.actions_send_externally(jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- automation_workflows
-- ---------------------------------------------------------------------------
create table public.automation_workflows (
  id                   uuid primary key default gen_random_uuid(),
  workspace_id         uuid not null references public.workspaces (id) on delete cascade,
  name                 text not null check (char_length(name) between 1 and 120),
  description          text,
  status               text not null default 'draft' check (status in ('draft', 'active', 'paused', 'error')),
  trigger_type         text not null check (trigger_type in (
                         'comment_received', 'message_received', 'post_published', 'post_failed', 'schedule')),
  trigger_config       jsonb not null default '{}'::jsonb,
  conditions           jsonb not null default '[]'::jsonb check (jsonb_typeof(conditions) = 'array'),
  actions              jsonb not null default '[]'::jsonb check (jsonb_typeof(actions) = 'array'),
  requires_approval    boolean not null default true,
  -- Audited auto-send opt-in (per workflow, owners and admins only, set
  -- through enable_workflow_auto_send()).
  auto_send_enabled    boolean not null default false,
  auto_send_daily_cap  integer check (auto_send_daily_cap is null or auto_send_daily_cap > 0),
  auto_send_enabled_by uuid references public.profiles (id) on delete set null,
  auto_send_enabled_at timestamptz,
  definition_version   integer not null default 1,
  last_run_at          timestamptz,
  -- At 5 the workflow moves to 'error'.
  consecutive_failures integer not null default 0,
  created_by           uuid references public.profiles (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint automation_workflows_workspace_id_id_key unique (workspace_id, id),
  -- A workflow that replies in public or sends a direct message needs human
  -- approval unless auto-send was explicitly enabled.
  constraint automation_workflows_approval_check check (
    requires_approval
    or auto_send_enabled
    or not private.actions_send_externally(actions)
  ),
  constraint automation_workflows_auto_send_check check (
    not auto_send_enabled
    or (auto_send_daily_cap is not null and auto_send_enabled_at is not null)
  )
);

create index automation_workflows_workspace_status_idx on public.automation_workflows (workspace_id, status);
create index automation_workflows_active_trigger_idx
  on public.automation_workflows (trigger_type) where status = 'active';
create index automation_workflows_created_by_idx on public.automation_workflows (created_by);
create index automation_workflows_auto_send_enabled_by_idx on public.automation_workflows (auto_send_enabled_by);

alter table public.automation_workflows enable row level security;

create trigger automation_workflows_set_updated_at
before update on public.automation_workflows
for each row execute function public.set_updated_at();

-- auto_send_* and the run counters are not writable with a user session.
revoke all on table public.automation_workflows from anon, authenticated;
grant select, delete on table public.automation_workflows to authenticated;
grant insert (id, workspace_id, name, description, status, trigger_type, trigger_config, conditions,
              actions, requires_approval, created_by)
  on table public.automation_workflows to authenticated;
grant update (name, description, status, trigger_type, trigger_config, conditions, actions,
              requires_approval, definition_version)
  on table public.automation_workflows to authenticated;
grant all on table public.automation_workflows to service_role;

create policy "automation_workflows_select_members"
on public.automation_workflows for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

create policy "automation_workflows_insert_admins"
on public.automation_workflows for insert to authenticated
with check (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin']))
  and created_by = (select auth.uid())
);

create policy "automation_workflows_update_admins"
on public.automation_workflows for update to authenticated
using ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin'])) )
with check ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin'])) );

create policy "automation_workflows_delete_admins"
on public.automation_workflows for delete to authenticated
using ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin'])) );

-- ---------------------------------------------------------------------------
-- Auto-send opt-in. Platform policy checks (which platforms allow automated
-- replies) are done by the Server Action before calling this.
-- ---------------------------------------------------------------------------
create or replace function public.enable_workflow_auto_send(p_workflow_id uuid, p_daily_cap integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_workflow public.automation_workflows;
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;
  if p_daily_cap is null or p_daily_cap < 1 or p_daily_cap > 10000 then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'daily_cap_range';
  end if;

  select aw.* into v_workflow
  from public.automation_workflows aw
  where aw.id = p_workflow_id
  for update;

  if v_workflow.id is null
     or not private.has_workspace_role(v_workflow.workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer']) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'workflow_not_found';
  end if;
  if not private.has_workspace_role(v_workflow.workspace_id, array['owner', 'admin']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;

  update public.automation_workflows aw
  set auto_send_enabled = true,
      auto_send_daily_cap = p_daily_cap,
      auto_send_enabled_by = v_uid,
      auto_send_enabled_at = now(),
      requires_approval = false
  where aw.id = v_workflow.id;

  perform private.log_activity(
    v_workflow.workspace_id, 'automation.auto_send_enabled', 'automation_workflow', v_workflow.id,
    jsonb_build_object('daily_cap', p_daily_cap)
  );
end;
$$;

create or replace function public.disable_workflow_auto_send(p_workflow_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_workflow public.automation_workflows;
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;

  select aw.* into v_workflow
  from public.automation_workflows aw
  where aw.id = p_workflow_id
  for update;

  if v_workflow.id is null
     or not private.has_workspace_role(v_workflow.workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer']) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'workflow_not_found';
  end if;
  if not private.has_workspace_role(v_workflow.workspace_id, array['owner', 'admin']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;
  if not v_workflow.auto_send_enabled then
    return;
  end if;

  update public.automation_workflows aw
  set auto_send_enabled = false,
      auto_send_daily_cap = null,
      auto_send_enabled_by = null,
      auto_send_enabled_at = null,
      requires_approval = true
  where aw.id = v_workflow.id;

  perform private.log_activity(
    v_workflow.workspace_id, 'automation.auto_send_disabled', 'automation_workflow', v_workflow.id, '{}'::jsonb
  );
end;
$$;

revoke execute on function public.enable_workflow_auto_send(uuid, integer) from public, anon;
revoke execute on function public.disable_workflow_auto_send(uuid) from public, anon;
grant execute on function public.enable_workflow_auto_send(uuid, integer) to authenticated;
grant execute on function public.disable_workflow_auto_send(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- automation_runs
-- ---------------------------------------------------------------------------
create table public.automation_runs (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  workflow_id   uuid not null,
  status        text not null default 'queued' check (status in (
                  'queued', 'running', 'waiting_approval', 'succeeded', 'failed', 'skipped', 'cancelled')),
  -- For example comment:<id>. The same event never runs a workflow twice.
  dedupe_key    text not null,
  trigger_event jsonb not null,
  steps         jsonb not null default '[]'::jsonb,
  error_message text,
  -- Worker run that claimed this run.
  locked_by     text,
  started_at    timestamptz,
  finished_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint automation_runs_workflow_dedupe_key unique (workflow_id, dedupe_key),
  constraint automation_runs_workflow_fkey
    foreign key (workspace_id, workflow_id) references public.automation_workflows (workspace_id, id) on delete cascade
);

create index automation_runs_workspace_created_idx on public.automation_runs (workspace_id, created_at desc);
create index automation_runs_open_idx on public.automation_runs (status, created_at) where status in ('queued', 'running');
create index automation_runs_created_at_idx on public.automation_runs (created_at);

alter table public.automation_runs enable row level security;

create trigger automation_runs_set_updated_at
before update on public.automation_runs
for each row execute function public.set_updated_at();

revoke all on table public.automation_runs from anon, authenticated;
grant select on table public.automation_runs to authenticated;
grant all on table public.automation_runs to service_role;

create policy "automation_runs_select_members"
on public.automation_runs for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

-- ai_reply_suggestions.automation_run_id was created in 13 without its foreign key.
alter table public.ai_reply_suggestions
  add constraint ai_reply_suggestions_automation_run_id_fkey
  foreign key (automation_run_id) references public.automation_runs (id) on delete set null;

-- ---------------------------------------------------------------------------
-- Worker functions
-- ---------------------------------------------------------------------------

-- Claims queued runs of active workflows. A run that is already 'running' is
-- never handed out again: its side effects may have happened.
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

-- Closes a run and keeps the workflow's failure counter. Five failures in a
-- row move the workflow to 'error'. Returns the workflow's status.
create or replace function private.finish_automation_run(
  p_run_id        uuid,
  p_status        text,
  p_steps         jsonb,
  p_error_message text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run             public.automation_runs;
  v_workflow_status text;
begin
  if p_status is null or p_status not in ('waiting_approval', 'succeeded', 'failed', 'skipped', 'cancelled') then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'run_status_unknown';
  end if;

  select ar.* into v_run from public.automation_runs ar where ar.id = p_run_id for update;

  if v_run.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'run_not_found';
  end if;
  if v_run.status not in ('running', 'waiting_approval') then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'run_not_open';
  end if;

  update public.automation_runs ar
  set status = p_status,
      steps = coalesce(p_steps, ar.steps),
      error_message = left(p_error_message, 2000),
      finished_at = case when p_status = 'waiting_approval' then null else now() end
  where ar.id = v_run.id;

  update public.automation_workflows aw
  set last_run_at = now(),
      consecutive_failures = case
        when p_status = 'failed' then aw.consecutive_failures + 1
        when p_status = 'succeeded' then 0
        else aw.consecutive_failures
      end,
      status = case
        when p_status = 'failed' and aw.consecutive_failures + 1 >= 5 and aw.status = 'active' then 'error'
        else aw.status
      end
  where aw.id = v_run.workflow_id
  returning aw.status into v_workflow_status;

  return v_workflow_status;
end;
$$;

revoke execute on function private.claim_automation_runs(integer, text) from public, anon, authenticated;
revoke execute on function private.finish_automation_run(uuid, text, jsonb, text) from public, anon, authenticated;

create or replace function public.claim_automation_runs(p_batch_size integer, p_worker_id text)
returns setof public.automation_runs
language sql
security definer
set search_path = ''
as $$
  select * from private.claim_automation_runs(p_batch_size, p_worker_id);
$$;

create or replace function public.finish_automation_run(
  p_run_id        uuid,
  p_status        text,
  p_steps         jsonb default null,
  p_error_message text default null
)
returns text
language sql
security definer
set search_path = ''
as $$
  select private.finish_automation_run(p_run_id, p_status, p_steps, p_error_message);
$$;

revoke execute on function public.claim_automation_runs(integer, text) from public, anon, authenticated;
revoke execute on function public.finish_automation_run(uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.claim_automation_runs(integer, text) to service_role;
grant execute on function public.finish_automation_run(uuid, text, jsonb, text) to service_role;
