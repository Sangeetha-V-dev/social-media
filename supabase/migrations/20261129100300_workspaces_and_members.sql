-- 03 workspaces_and_members
-- workspaces, workspace_members, workspace_invitations, the RLS helper
-- functions and the workspace RPCs.
-- Policies and grants are in 04 rls_core; RLS is enabled here.
--
-- Error convention for every RPC in this project: the exception MESSAGE is a
-- stable code (UNAUTHENTICATED, FORBIDDEN, NOT_FOUND, VALIDATION, CONFLICT,
-- LIMIT_REACHED) and DETAIL is a short machine-readable reason.

-- ---------------------------------------------------------------------------
-- workspaces
-- ---------------------------------------------------------------------------
create table public.workspaces (
  id                      uuid primary key default gen_random_uuid(),
  name                    text not null check (char_length(name) between 2 and 80),
  slug                    text not null unique check (slug ~ '^[a-z0-9-]{3,40}$'),
  logo_path               text,
  timezone                text not null default 'UTC',
  owner_id                uuid not null references public.profiles (id) on delete restrict,
  plan_id                 uuid not null references public.subscription_plans (id) on delete restrict,
  subscription_status     text not null default 'none'
                            check (subscription_status in ('none', 'trialing', 'active', 'past_due', 'canceled')),
  billing_customer_id     text,
  billing_subscription_id text,
  current_period_end      timestamptz,
  approval_required       boolean not null default false,
  settings                jsonb not null default '{}'::jsonb,
  deleted_at              timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

create index workspaces_owner_id_idx on public.workspaces (owner_id);
create index workspaces_plan_id_idx on public.workspaces (plan_id);
create index workspaces_deleted_at_idx on public.workspaces (deleted_at) where deleted_at is not null;

alter table public.workspaces enable row level security;

create trigger workspaces_set_updated_at
before update on public.workspaces
for each row execute function public.set_updated_at();

alter table public.profiles
  add constraint profiles_default_workspace_id_fkey
  foreign key (default_workspace_id) references public.workspaces (id) on delete set null;

create index profiles_default_workspace_id_idx on public.profiles (default_workspace_id);

-- ---------------------------------------------------------------------------
-- workspace_members
-- ---------------------------------------------------------------------------
create table public.workspace_members (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  role         text not null check (role in ('owner', 'admin', 'editor', 'contributor', 'viewer')),
  status       text not null default 'active' check (status in ('active', 'suspended')),
  invited_by   uuid references public.profiles (id) on delete set null,
  joined_at    timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint workspace_members_workspace_user_key unique (workspace_id, user_id)
);

create index workspace_members_user_id_idx on public.workspace_members (user_id);
create index workspace_members_workspace_role_idx on public.workspace_members (workspace_id, role);
create index workspace_members_invited_by_idx on public.workspace_members (invited_by);
-- Exactly one owner per workspace.
create unique index workspace_members_one_owner_idx
  on public.workspace_members (workspace_id) where role = 'owner';

alter table public.workspace_members enable row level security;

create trigger workspace_members_set_updated_at
before update on public.workspace_members
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- workspace_invitations
-- ---------------------------------------------------------------------------
create table public.workspace_invitations (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  email        text not null check (email = lower(email) and position('@' in email) > 1),
  role         text not null check (role in ('admin', 'editor', 'contributor', 'viewer')),
  -- Lower-case hex SHA-256 of the raw token. The raw token exists only in the email link.
  token_hash   text not null unique,
  invited_by   uuid references public.profiles (id) on delete set null,
  status       text not null default 'pending' check (status in ('pending', 'accepted', 'revoked', 'expired')),
  expires_at   timestamptz not null default (now() + interval '7 days'),
  accepted_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index workspace_invitations_workspace_id_idx on public.workspace_invitations (workspace_id);
create index workspace_invitations_invited_by_idx on public.workspace_invitations (invited_by);
create index workspace_invitations_expires_at_idx on public.workspace_invitations (expires_at) where status = 'pending';
create unique index workspace_invitations_pending_email_idx
  on public.workspace_invitations (workspace_id, email) where status = 'pending';

alter table public.workspace_invitations enable row level security;

create trigger workspace_invitations_set_updated_at
before update on public.workspace_invitations
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- RLS helper functions (security definer so a policy on workspace_members can
-- ask about workspace_members without recursion).
-- Soft-deleted workspaces are excluded: deleting a workspace closes all of its
-- data at once.
-- ---------------------------------------------------------------------------
create or replace function private.user_workspace_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select wm.workspace_id
  from public.workspace_members wm
  join public.workspaces w on w.id = wm.workspace_id
  where wm.user_id = (select auth.uid())
    and wm.status = 'active'
    and w.deleted_at is null;
$$;

create or replace function private.user_workspace_ids_with_role(allowed_roles text[])
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select wm.workspace_id
  from public.workspace_members wm
  join public.workspaces w on w.id = wm.workspace_id
  where wm.user_id = (select auth.uid())
    and wm.status = 'active'
    and wm.role = any (allowed_roles)
    and w.deleted_at is null;
$$;

-- Same question for one workspace, for use inside functions and triggers.
create or replace function private.has_workspace_role(p_workspace_id uuid, allowed_roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspace_members wm
    join public.workspaces w on w.id = wm.workspace_id
    where wm.workspace_id = p_workspace_id
      and wm.user_id = (select auth.uid())
      and wm.status = 'active'
      and wm.role = any (allowed_roles)
      and w.deleted_at is null
  );
$$;

revoke execute on function private.user_workspace_ids() from public, anon;
revoke execute on function private.user_workspace_ids_with_role(text[]) from public, anon;
revoke execute on function private.has_workspace_role(uuid, text[]) from public, anon;
grant execute on function private.user_workspace_ids() to authenticated, service_role;
grant execute on function private.user_workspace_ids_with_role(text[]) to authenticated, service_role;
grant execute on function private.has_workspace_role(uuid, text[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- create_workspace
-- ---------------------------------------------------------------------------
create or replace function public.create_workspace(p_name text, p_slug text, p_timezone text)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := (select auth.uid());
  v_name      text := trim(coalesce(p_name, ''));
  v_slug      text := lower(trim(coalesce(p_slug, '')));
  v_timezone  text := coalesce(nullif(trim(p_timezone), ''), 'UTC');
  v_plan_id   uuid;
  v_workspace public.workspaces;
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;

  if not exists (
    select 1 from auth.users u where u.id = v_uid and u.email_confirmed_at is not null
  ) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'email_not_verified';
  end if;

  if char_length(v_name) not between 2 and 80 then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'name_length';
  end if;
  if v_slug !~ '^[a-z0-9-]{3,40}$' then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'slug_format';
  end if;
  if not private.is_valid_timezone(v_timezone) then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'timezone_unknown';
  end if;

  select sp.id into v_plan_id
  from public.subscription_plans sp
  where sp.code = 'free';
  if v_plan_id is null then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'free_plan_missing';
  end if;

  begin
    insert into public.workspaces (name, slug, timezone, owner_id, plan_id)
    values (v_name, v_slug, v_timezone, v_uid, v_plan_id)
    returning * into v_workspace;
  exception when unique_violation then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'slug_taken';
  end;

  insert into public.workspace_members (workspace_id, user_id, role, status)
  values (v_workspace.id, v_uid, 'owner', 'active');

  update public.profiles
  set default_workspace_id = v_workspace.id
  where id = v_uid and default_workspace_id is null;

  return v_workspace;
end;
$$;

-- ---------------------------------------------------------------------------
-- accept_invitation
-- p_token is the raw token from the email link. Stored value:
-- encode(sha256(token as UTF-8), 'hex').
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
  insert into public.workspace_members (workspace_id, user_id, role, status, invited_by)
  values (v_invitation.workspace_id, v_uid, v_invitation.role, 'active', v_invitation.invited_by)
  on conflict (workspace_id, user_id) do nothing;

  update public.workspace_invitations
  set status = 'accepted', accepted_at = now()
  where id = v_invitation.id;

  update public.profiles
  set default_workspace_id = v_invitation.workspace_id
  where id = v_uid and default_workspace_id is null;

  return v_slug;
end;
$$;

-- ---------------------------------------------------------------------------
-- set_member_role
-- Owners and admins change roles. Nobody changes the owner's role directly.
-- Passing 'owner' transfers ownership and only the owner may do it: the
-- caller becomes admin, the target becomes owner.
-- Writes activity_logs (private.log_activity is created in 05).
-- ---------------------------------------------------------------------------
create or replace function public.set_member_role(p_member_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid         uuid := (select auth.uid());
  v_target      public.workspace_members;
  v_caller_role text;
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;
  if p_role is null or p_role not in ('owner', 'admin', 'editor', 'contributor', 'viewer') then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'role_unknown';
  end if;

  select wm.* into v_target
  from public.workspace_members wm
  where wm.id = p_member_id
  for update;

  if found then
    select wm.role into v_caller_role
    from public.workspace_members wm
    join public.workspaces w on w.id = wm.workspace_id
    where wm.workspace_id = v_target.workspace_id
      and wm.user_id = v_uid
      and wm.status = 'active'
      and w.deleted_at is null;
  end if;

  -- Unknown member and "member of a workspace you are not in" look the same.
  if v_target.id is null or v_caller_role is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'member_not_found';
  end if;
  if v_caller_role not in ('owner', 'admin') then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;
  if v_target.role = 'owner' then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'owner_role_is_fixed';
  end if;
  if v_target.role = p_role then
    return;
  end if;

  if p_role = 'owner' then
    if v_caller_role <> 'owner' then
      raise exception 'FORBIDDEN' using errcode = '42501', detail = 'only_owner_transfers_ownership';
    end if;
    if v_target.status <> 'active' then
      raise exception 'CONFLICT' using errcode = 'SF409', detail = 'member_not_active';
    end if;

    -- Demote first: the one-owner unique index is checked per statement.
    update public.workspace_members
    set role = 'admin'
    where workspace_id = v_target.workspace_id and user_id = v_uid;

    update public.workspace_members
    set role = 'owner'
    where id = v_target.id;

    update public.workspaces
    set owner_id = v_target.user_id
    where id = v_target.workspace_id;

    perform private.log_activity(
      v_target.workspace_id, 'workspace.ownership_transferred', 'workspace_member', v_target.id,
      jsonb_build_object('from_user_id', v_uid, 'to_user_id', v_target.user_id)
    );
    return;
  end if;

  update public.workspace_members
  set role = p_role
  where id = v_target.id;

  perform private.log_activity(
    v_target.workspace_id, 'member.role_changed', 'workspace_member', v_target.id,
    jsonb_build_object('user_id', v_target.user_id, 'before', v_target.role, 'after', p_role)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- remove_member: owners and admins remove anybody except the owner.
-- (Leaving is a plain delete of your own row, allowed by policy.)
-- ---------------------------------------------------------------------------
create or replace function public.remove_member(p_member_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_target public.workspace_members;
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;

  select wm.* into v_target
  from public.workspace_members wm
  where wm.id = p_member_id
  for update;

  if v_target.id is null
     or not private.has_workspace_role(v_target.workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer']) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'member_not_found';
  end if;
  if not private.has_workspace_role(v_target.workspace_id, array['owner', 'admin']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;
  if v_target.role = 'owner' then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'owner_cannot_be_removed';
  end if;

  delete from public.workspace_members where id = v_target.id;

  update public.profiles
  set default_workspace_id = null
  where id = v_target.user_id and default_workspace_id = v_target.workspace_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- delete_workspace: owner only, soft delete. The cleanup job removes the rows
-- and files 30 days later.
-- ---------------------------------------------------------------------------
create or replace function public.delete_workspace(p_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;
  if not private.has_workspace_role(p_workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer']) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'workspace_not_found';
  end if;
  if not private.has_workspace_role(p_workspace_id, array['owner']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'owner_only';
  end if;

  update public.workspaces
  set deleted_at = now()
  where id = p_workspace_id and deleted_at is null;

  update public.profiles
  set default_workspace_id = null
  where default_workspace_id = p_workspace_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- get_workspace_members: the team list. Name and avatar for every member;
-- email only when the caller is an owner or admin (it is read from auth.users
-- and never stored in public).
-- ---------------------------------------------------------------------------
create or replace function public.get_workspace_members(p_workspace_id uuid)
returns table (
  member_id  uuid,
  user_id    uuid,
  role       text,
  status     text,
  joined_at  timestamptz,
  full_name  text,
  avatar_url text,
  email      text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_is_admin boolean;
begin
  if (select auth.uid()) is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;
  if not private.has_workspace_role(p_workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer']) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'workspace_not_found';
  end if;
  v_is_admin := private.has_workspace_role(p_workspace_id, array['owner', 'admin']);

  return query
  select wm.id, wm.user_id, wm.role, wm.status, wm.joined_at,
         p.full_name, p.avatar_url,
         case when v_is_admin then u.email::text else null end
  from public.workspace_members wm
  join public.profiles p on p.id = wm.user_id
  left join auth.users u on u.id = wm.user_id
  where wm.workspace_id = p_workspace_id
  order by wm.joined_at, wm.id;
end;
$$;

-- RPC grants: signed-in users only.
revoke execute on function public.create_workspace(text, text, text) from public, anon;
revoke execute on function public.accept_invitation(text) from public, anon;
revoke execute on function public.set_member_role(uuid, text) from public, anon;
revoke execute on function public.remove_member(uuid) from public, anon;
revoke execute on function public.delete_workspace(uuid) from public, anon;
revoke execute on function public.get_workspace_members(uuid) from public, anon;
grant execute on function public.create_workspace(text, text, text) to authenticated;
grant execute on function public.accept_invitation(text) to authenticated;
grant execute on function public.set_member_role(uuid, text) to authenticated;
grant execute on function public.remove_member(uuid) to authenticated;
grant execute on function public.delete_workspace(uuid) to authenticated;
grant execute on function public.get_workspace_members(uuid) to authenticated;
