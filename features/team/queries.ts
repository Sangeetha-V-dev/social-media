import "server-only";

import { getLimitUsage } from "@/features/billing/limits";
import { can } from "@/lib/dal/permissions";
import { requireWorkspace } from "@/lib/dal/workspace";

import { fetchPendingInvitations, fetchWorkspaceMembers } from "./members";
import type { InvitationDto, MemberDto, TeamDto } from "./types";

/**
 * Members of a workspace, oldest first. Every member may read the list; email addresses are
 * included only for owners and admins (the database function decides). Not-found for
 * non-members.
 *
 * Reusable by other features, for example an "assign to" picker.
 */
export async function listWorkspaceMembers(workspaceSlug: string): Promise<MemberDto[]> {
  const ctx = await requireWorkspace(workspaceSlug);
  return fetchWorkspaceMembers(ctx);
}

/** Pending invitations, newest first. Empty for roles without `team.invite`. */
export async function listPendingInvitations(workspaceSlug: string): Promise<InvitationDto[]> {
  const ctx = await requireWorkspace(workspaceSlug);
  if (!can(ctx.role, "team.invite")) return [];
  return fetchPendingInvitations(ctx);
}

/** Everything the team page shows, in one call. */
export async function getTeam(workspaceSlug: string): Promise<TeamDto> {
  const ctx = await requireWorkspace(workspaceSlug);
  const canInvite = can(ctx.role, "team.invite");

  const [members, invitations, seats] = await Promise.all([
    fetchWorkspaceMembers(ctx),
    canInvite ? fetchPendingInvitations(ctx) : Promise.resolve([]),
    canInvite ? getLimitUsage(ctx, "members") : Promise.resolve(null),
  ]);

  return {
    workspace: {
      slug: ctx.workspace.slug,
      name: ctx.workspace.name,
      timezone: ctx.workspace.timezone,
    },
    viewer: {
      userId: ctx.user.id,
      memberId: ctx.memberId,
      role: ctx.role,
      canInvite,
      canChangeRoles: can(ctx.role, "team.change_role"),
      canRemove: can(ctx.role, "team.remove"),
      canTransferOwnership: can(ctx.role, "workspace.transfer_ownership"),
      canLeave: ctx.role !== "owner",
    },
    members,
    invitations,
    seats: seats ? { used: seats.used, limit: seats.limit, planName: seats.planName } : null,
  };
}
