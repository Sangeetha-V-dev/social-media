import "server-only";

import { z } from "zod";

import { isRole } from "@/lib/dal/permissions";
import type { WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";

import { INVITABLE_ROLES, type InvitationDto, type InvitableRole, type MemberDto } from "./types";

/**
 * Reads shared by the team queries and the team actions. They take a workspace context that
 * the caller already resolved, and always filter by its workspace id.
 */

type ReadContext = Pick<WorkspaceContext, "workspace" | "supabase" | "user">;

// The generated types mark these columns as never null, but `full_name`, `avatar_url` and
// (for non-admins) `email` are null in practice, so the rows are validated here.
const memberRowSchema = z.object({
  member_id: z.string(),
  user_id: z.string(),
  role: z.string(),
  status: z.string(),
  joined_at: z.string(),
  full_name: z.string().nullable(),
  avatar_url: z.string().nullable(),
  email: z.string().nullable(),
});

/** Only absolute https URLs are passed to an `<img>`; anything else shows the initials. */
function safeAvatarUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/**
 * Members of the workspace through `get_workspace_members`, which returns names for every
 * member and email addresses only when the caller is an owner or admin.
 * Throws when the read fails; an error boundary or the calling action handles it.
 */
export async function fetchWorkspaceMembers(ctx: ReadContext): Promise<MemberDto[]> {
  const { data, error } = await ctx.supabase.rpc("get_workspace_members", {
    p_workspace_id: ctx.workspace.id,
  });

  if (error) {
    logger.error("Member list failed", {
      workspaceId: ctx.workspace.id,
      code: error.code,
      reason: error.message,
    });
    throw new Error("Member list failed");
  }

  const rows = z.array(memberRowSchema).safeParse(data ?? []);
  if (!rows.success) {
    logger.error("Member list has an unexpected shape", { workspaceId: ctx.workspace.id });
    throw new Error("Member list failed");
  }

  return rows.data.flatMap((row) => {
    if (!isRole(row.role)) return [];
    return [
      {
        memberId: row.member_id,
        userId: row.user_id,
        role: row.role,
        status: row.status === "suspended" ? "suspended" : "active",
        joinedAt: row.joined_at,
        fullName: row.full_name?.trim() || null,
        avatarUrl: safeAvatarUrl(row.avatar_url),
        email: row.email,
        isSelf: row.user_id === ctx.user.id,
      },
    ];
  });
}

export type InvitationRow = {
  id: string;
  email: string;
  role: string;
  created_at: string;
  expires_at: string;
};

/** Columns read for an invitation. Never the token hash. */
export const INVITATION_COLUMNS = "id, email, role, created_at, expires_at";

function isInvitableRole(value: string): value is InvitableRole {
  return (INVITABLE_ROLES as readonly string[]).includes(value);
}

export function toInvitationDto(row: InvitationRow, now: Date = new Date()): InvitationDto | null {
  if (!isInvitableRole(row.role)) return null;
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    isExpired: new Date(row.expires_at).getTime() <= now.getTime(),
  };
}

/** Pending invitations, newest first. Row Level Security returns nothing to non-admins. */
export async function fetchPendingInvitations(ctx: ReadContext): Promise<InvitationDto[]> {
  const { data, error } = await ctx.supabase
    .from("workspace_invitations")
    .select(INVITATION_COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(100);

  if (error) {
    logger.error("Invitation list failed", {
      workspaceId: ctx.workspace.id,
      code: error.code,
      reason: error.message,
    });
    throw new Error("Invitation list failed");
  }

  return data.flatMap((row) => {
    const dto = toInvitationDto(row);
    return dto ? [dto] : [];
  });
}
