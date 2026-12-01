-- 04 rls_core
-- Grants and policies for profiles, subscription_plans, workspaces,
-- workspace_members and workspace_invitations.
--
-- Pattern used for every table in this project:
--   1. revoke everything from anon and authenticated (nothing is ever granted to anon),
--   2. grant authenticated only the operations (and columns) the policy matrix allows,
--   3. one policy per operation, "to authenticated".

-- ---------------------------------------------------------------------------
-- profiles: own row only. Other members' name and avatar come from
-- get_workspace_members(). Rows are created by the auth trigger and removed by
-- cascade from auth.users.
-- ---------------------------------------------------------------------------
revoke all on table public.profiles from anon, authenticated;
grant select on table public.profiles to authenticated;
grant update (full_name, avatar_url, timezone, locale, theme, default_workspace_id,
              notification_settings, onboarding_completed_at)
  on table public.profiles to authenticated;
grant all on table public.profiles to service_role;

create policy "profiles_select_own"
on public.profiles for select to authenticated
using ( id = (select auth.uid()) );

create policy "profiles_update_own"
on public.profiles for update to authenticated
using ( id = (select auth.uid()) )
with check (
  id = (select auth.uid())
  and (
    default_workspace_id is null
    or default_workspace_id in (select private.user_workspace_ids())
  )
);

-- ---------------------------------------------------------------------------
-- subscription_plans: read-only catalogue.
-- ---------------------------------------------------------------------------
revoke all on table public.subscription_plans from anon, authenticated;
grant select on table public.subscription_plans to authenticated;
grant all on table public.subscription_plans to service_role;

create policy "subscription_plans_select_active"
on public.subscription_plans for select to authenticated
using ( is_active );

-- ---------------------------------------------------------------------------
-- workspaces: members read; owners and admins update the non-billing columns.
-- Insert only through create_workspace(), delete only through delete_workspace().
-- ---------------------------------------------------------------------------
revoke all on table public.workspaces from anon, authenticated;
grant select on table public.workspaces to authenticated;
grant update (name, logo_path, timezone, approval_required, settings)
  on table public.workspaces to authenticated;
grant all on table public.workspaces to service_role;

create policy "workspaces_select_members"
on public.workspaces for select to authenticated
using ( id in (select private.user_workspace_ids()) );

create policy "workspaces_update_admins"
on public.workspaces for update to authenticated
using ( id in (select private.user_workspace_ids_with_role(array['owner', 'admin'])) )
with check ( id in (select private.user_workspace_ids_with_role(array['owner', 'admin'])) );

-- ---------------------------------------------------------------------------
-- workspace_members: members see their team. Rows are inserted by
-- create_workspace() / accept_invitation(), roles change through
-- set_member_role(), removal goes through remove_member(). A member may leave
-- (delete the own row) unless they are the owner.
-- ---------------------------------------------------------------------------
revoke all on table public.workspace_members from anon, authenticated;
grant select, delete on table public.workspace_members to authenticated;
grant all on table public.workspace_members to service_role;

create policy "workspace_members_select_members"
on public.workspace_members for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

create policy "workspace_members_delete_self"
on public.workspace_members for delete to authenticated
using (
  user_id = (select auth.uid())
  and role <> 'owner'
  and workspace_id in (select private.user_workspace_ids())
);

-- ---------------------------------------------------------------------------
-- workspace_invitations: owners and admins only.
-- ---------------------------------------------------------------------------
revoke all on table public.workspace_invitations from anon, authenticated;
grant select, delete on table public.workspace_invitations to authenticated;
grant insert (workspace_id, email, role, token_hash, invited_by, expires_at)
  on table public.workspace_invitations to authenticated;
grant update (status, role, token_hash, expires_at)
  on table public.workspace_invitations to authenticated;
grant all on table public.workspace_invitations to service_role;

create policy "workspace_invitations_select_admins"
on public.workspace_invitations for select to authenticated
using ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin'])) );

create policy "workspace_invitations_insert_admins"
on public.workspace_invitations for insert to authenticated
with check (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin']))
  and invited_by = (select auth.uid())
);

-- Revoke or re-send. An invitation can never be flipped to "accepted" here.
create policy "workspace_invitations_update_admins"
on public.workspace_invitations for update to authenticated
using ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin'])) )
with check (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin']))
  and status in ('pending', 'revoked')
);

create policy "workspace_invitations_delete_admins"
on public.workspace_invitations for delete to authenticated
using ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin'])) );
