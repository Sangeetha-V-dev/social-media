import "server-only";

import { listWorkspaceMembers } from "@/features/team/queries";
import { can } from "@/lib/dal/permissions";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

import type { AssigneeDto, EngagementPermissionsDto } from "./types";

/**
 * Members a comment or conversation can be given to: active members whose role may reply.
 * Empty for a caller who cannot assign, so the list of names is not sent for nothing.
 */
export async function listAssignees(workspaceSlug: string): Promise<AssigneeDto[]> {
  const { role } = await requireWorkspacePermission(workspaceSlug, "engagement.read");
  if (!can(role, "engagement.assign")) return [];

  const members = await listWorkspaceMembers(workspaceSlug);
  return members
    .filter((member) => member.status === "active" && can(member.role, "engagement.reply"))
    .map((member) => ({
      userId: member.userId,
      name: member.fullName?.trim() || (member.isSelf ? "You" : "Member without a name"),
    }));
}

/** What the signed-in member may do with comments and conversations in this workspace. */
export async function getEngagementPermissions(workspaceSlug: string): Promise<EngagementPermissionsDto> {
  const { role } = await requireWorkspacePermission(workspaceSlug, "engagement.read");
  return {
    canReply: can(role, "engagement.reply"),
    canHide: can(role, "engagement.hide"),
    canAssign: can(role, "engagement.assign"),
  };
}
