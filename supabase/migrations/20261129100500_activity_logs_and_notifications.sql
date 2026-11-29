-- 05 activity_logs_and_notifications
-- Append-only audit log, in-app notifications, the Realtime broadcast helper
-- and the authorization policy for private Realtime channels.

-- ---------------------------------------------------------------------------
-- activity_logs (append-only)
-- ---------------------------------------------------------------------------
create table public.activity_logs (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces (id) on delete cascade,
  actor_id     uuid references public.profiles (id) on delete set null,
  actor_type   text not null check (actor_type in ('user', 'system', 'automation', 'webhook')),
  action       text not null check (action ~ '^[a-z0-9_]+(\.[a-z0-9_]+)+$'),
  entity_type  text,
  entity_id    uuid,
  metadata     jsonb not null default '{}'::jsonb,
  ip_address   inet,
  user_agent   text,
  created_at   timestamptz not null default now()
);

create index activity_logs_workspace_created_idx on public.activity_logs (workspace_id, created_at desc);
create index activity_logs_workspace_entity_idx on public.activity_logs (workspace_id, entity_type, entity_id);
create index activity_logs_actor_id_idx on public.activity_logs (actor_id);
create index activity_logs_created_at_idx on public.activity_logs (created_at);

alter table public.activity_logs enable row level security;

revoke all on table public.activity_logs from anon, authenticated;
grant select on table public.activity_logs to authenticated;
grant all on table public.activity_logs to service_role;

create policy "activity_logs_select_admins"
on public.activity_logs for select to authenticated
using ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin'])) );

-- Immutability. The trigger applies to every role, including the secret key.
-- The only changes that pass are the ones the database itself must make:
--   * actor_id set to null by the foreign key when a profile is deleted,
--   * rows removed by the cascade when their workspace is hard-deleted,
--   * rows older than 24 months removed by private.purge_activity_logs().
create or replace function private.activity_logs_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if old.actor_id is not null
       and new.actor_id is null
       and (to_jsonb(new) - 'actor_id') = (to_jsonb(old) - 'actor_id')
       and not exists (select 1 from public.profiles p where p.id = old.actor_id) then
      return new;
    end if;
    raise exception 'ACTIVITY_LOGS_IMMUTABLE' using errcode = 'SF001', detail = 'update_rejected';
  end if;

  if tg_op = 'DELETE' then
    if old.workspace_id is not null
       and not exists (select 1 from public.workspaces w where w.id = old.workspace_id) then
      return old;
    end if;
    if coalesce(current_setting('socialflow.activity_log_purge', true), '') = 'on'
       and old.created_at < now() - interval '24 months' then
      return old;
    end if;
    raise exception 'ACTIVITY_LOGS_IMMUTABLE' using errcode = 'SF001', detail = 'delete_rejected';
  end if;

  raise exception 'ACTIVITY_LOGS_IMMUTABLE' using errcode = 'SF001', detail = 'truncate_rejected';
end;
$$;

revoke execute on function private.activity_logs_guard() from public, anon, authenticated;

create trigger activity_logs_no_update_delete
before update or delete on public.activity_logs
for each row execute function private.activity_logs_guard();

create trigger activity_logs_no_truncate
before truncate on public.activity_logs
for each statement execute function private.activity_logs_guard();

-- Retention: the only way to delete audit rows, and only after 24 months.
create or replace function private.purge_activity_logs()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count bigint;
begin
  perform set_config('socialflow.activity_log_purge', 'on', true);
  delete from public.activity_logs where created_at < now() - interval '24 months';
  get diagnostics v_count = row_count;
  perform set_config('socialflow.activity_log_purge', 'off', true);
  return v_count;
end;
$$;

revoke execute on function private.purge_activity_logs() from public, anon, authenticated;

-- Audit helper for database functions. Application code writes audit rows
-- with the admin client (src/lib/audit).
create or replace function private.log_activity(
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
  insert into public.activity_logs (workspace_id, actor_id, actor_type, action, entity_type, entity_id, metadata)
  values (
    p_workspace_id,
    v_uid,
    case when v_uid is null then 'system' else 'user' end,
    p_action,
    p_entity_type,
    p_entity_id,
    coalesce(p_metadata, '{}'::jsonb)
  );
end;
$$;

revoke execute on function private.log_activity(uuid, text, text, uuid, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- notifications
-- ---------------------------------------------------------------------------
create table public.notifications (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  type         text not null,
  severity     text not null default 'info' check (severity in ('info', 'success', 'warning', 'error')),
  title        text not null,
  body         text,
  entity_type  text,
  entity_id    uuid,
  action_url   text check (action_url is null or (action_url like '/%' and action_url not like '//%')),
  dedupe_key   text,
  read_at      timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  -- NULLs are distinct, so rows without a dedupe key never collide. A plain
  -- constraint (instead of a partial index) lets the server upsert on it.
  constraint notifications_user_dedupe_key unique (user_id, dedupe_key)
);

create index notifications_workspace_id_idx on public.notifications (workspace_id);
create index notifications_user_created_idx on public.notifications (user_id, created_at desc);
create index notifications_user_unread_idx on public.notifications (user_id, created_at desc) where read_at is null;

alter table public.notifications enable row level security;

create trigger notifications_set_updated_at
before update on public.notifications
for each row execute function public.set_updated_at();

revoke all on table public.notifications from anon, authenticated;
grant select, delete on table public.notifications to authenticated;
grant update (read_at) on table public.notifications to authenticated;
grant all on table public.notifications to service_role;

create policy "notifications_select_own"
on public.notifications for select to authenticated
using (
  user_id = (select auth.uid())
  and workspace_id in (select private.user_workspace_ids())
);

create policy "notifications_update_own"
on public.notifications for update to authenticated
using (
  user_id = (select auth.uid())
  and workspace_id in (select private.user_workspace_ids())
)
with check (
  user_id = (select auth.uid())
  and workspace_id in (select private.user_workspace_ids())
);

create policy "notifications_delete_own"
on public.notifications for delete to authenticated
using (
  user_id = (select auth.uid())
  and workspace_id in (select private.user_workspace_ids())
);

-- ---------------------------------------------------------------------------
-- Realtime Broadcast on private channels
--   user:<user_id>:notifications      notification.created
--   workspace:<workspace_id>:posts    post.status_changed, variant.status_changed
--   workspace:<workspace_id>:inbox    conversation.updated, message.created, comment.created
-- Payloads carry ids and status only; the UI re-reads details through a query.
-- ---------------------------------------------------------------------------

-- Never lets a Realtime problem fail the write that caused the event.
create or replace function private.broadcast(p_topic text, p_event text, p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform realtime.send(p_payload, p_event, p_topic, true);
exception when others then
  null;
end;
$$;

revoke execute on function private.broadcast(text, text, jsonb) from public, anon, authenticated;

-- May the current user listen on this topic?
create or replace function private.realtime_topic_allowed(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_topic ~ '^user:[0-9a-fA-F-]{36}:notifications$' then
      private.try_uuid(split_part(p_topic, ':', 2)) = (select auth.uid())
    when p_topic ~ '^workspace:[0-9a-fA-F-]{36}:(posts|inbox)$' then
      private.try_uuid(split_part(p_topic, ':', 2)) in (select private.user_workspace_ids())
    else false
  end;
$$;

revoke execute on function private.realtime_topic_allowed(text) from public, anon;
grant execute on function private.realtime_topic_allowed(text) to authenticated;

-- Clients may only receive. There is no insert policy, so a browser cannot
-- broadcast into these channels.
create policy "socialflow_realtime_receive"
on realtime.messages for select to authenticated
using (
  realtime.messages.extension = 'broadcast'
  and private.realtime_topic_allowed((select realtime.topic()))
);

create or replace function private.notifications_broadcast()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.broadcast(
    'user:' || new.user_id::text || ':notifications',
    'notification.created',
    jsonb_build_object(
      'id', new.id,
      'workspace_id', new.workspace_id,
      'type', new.type,
      'severity', new.severity
    )
  );
  return null;
end;
$$;

revoke execute on function private.notifications_broadcast() from public, anon, authenticated;

create trigger notifications_broadcast_insert
after insert on public.notifications
for each row execute function private.notifications_broadcast();
