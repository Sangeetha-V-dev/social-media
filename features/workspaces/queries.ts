import "server-only";

import { can, isRole } from "@/lib/dal/permissions";
import { requireSession } from "@/lib/dal/session";
import { requireWorkspace } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";

import type { WorkspaceListItemDto, WorkspaceSettingsDto } from "./types";

/** Hard cap for the /workspaces page. */
const MAX_WORKSPACES = 100;

/**
 * Every workspace the signed-in user is an active member of, with their role, by name.
 * Redirects to /login when signed out. Row Level Security applies; the explicit user filter
 * keeps the query correct even if a policy changes.
 */
export async function listUserWorkspaces(): Promise<WorkspaceListItemDto[]> {
  const user = await requireSession();
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("workspaces")
    .select(
      "id, slug, name, timezone, logo_path, workspace_members!inner(role, status, user_id)",
    )
    .is("deleted_at", null)
    .eq("workspace_members.user_id", user.id)
    .eq("workspace_members.status", "active")
    .order("name", { ascending: true })
    .limit(MAX_WORKSPACES);

  if (error) {
    logger.error("Workspace list failed", { code: error.code, reason: error.message });
    throw new Error("Workspace list failed");
  }

  return data.flatMap((row) => {
    const role = row.workspace_members[0]?.role;
    if (!isRole(role)) return [];
    return [
      {
        id: row.id,
        slug: row.slug,
        name: row.name,
        timezone: row.timezone,
        logoPath: row.logo_path,
        role,
      },
    ];
  });
}

/**
 * The workspace and what the caller may change, for Settings → Workspace.
 * Not-found for non-members. Every member may read; the form is read-only without
 * `workspace.update`.
 */
export async function getWorkspaceSettings(workspaceSlug: string): Promise<WorkspaceSettingsDto> {
  const ctx = await requireWorkspace(workspaceSlug);

  return {
    workspace: {
      id: ctx.workspace.id,
      slug: ctx.workspace.slug,
      name: ctx.workspace.name,
      timezone: ctx.workspace.timezone,
      logoPath: ctx.workspace.logoPath,
      approvalRequired: ctx.workspace.approvalRequired,
    },
    role: ctx.role,
    canUpdate: can(ctx.role, "workspace.update"),
    canDelete: can(ctx.role, "workspace.delete"),
  };
}
