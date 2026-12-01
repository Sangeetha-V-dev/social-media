import "server-only";

import { notFound } from "next/navigation";
import { cache } from "react";

import { routes } from "@/lib/constants/routes";
import { can, isRole, type Permission, type Role } from "@/lib/dal/permissions";
import { getSession, requireSession, type SessionUser } from "@/lib/dal/session";
import { logger } from "@/lib/logger";
import { createClient, type ServerSupabaseClient } from "@/lib/supabase/server";
import { fail, type ActionResult } from "@/lib/utils/result";
import { workspaceSlugSchema } from "@/lib/validations/common";

export type WorkspaceSummary = {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  logoPath: string | null;
  planId: string;
  approvalRequired: boolean;
};

export type WorkspaceContext = {
  user: SessionUser;
  workspace: WorkspaceSummary;
  role: Role;
  memberId: string;
  /** User-session client: Row Level Security applies. */
  supabase: ServerSupabaseClient;
};

export type WorkspaceLookup =
  | { status: "ok"; ctx: WorkspaceContext }
  | { status: "unauthenticated" }
  | { status: "not_found" };

/**
 * Resolves a workspace slug for the caller. "not_found" covers both a slug that
 * does not exist and a workspace the caller is not an active member of, so the
 * response never reveals which workspaces exist.
 */
export const lookupWorkspace = cache(async (slug: string): Promise<WorkspaceLookup> => {
  const user = await getSession();
  if (!user) return { status: "unauthenticated" };

  const parsedSlug = workspaceSlugSchema.safeParse(slug);
  if (!parsedSlug.success) return { status: "not_found" };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("workspaces")
    .select(
      "id, slug, name, timezone, logo_path, plan_id, approval_required, workspace_members!inner(id, role, status, user_id)",
    )
    .eq("slug", parsedSlug.data)
    .is("deleted_at", null)
    .eq("workspace_members.user_id", user.id)
    .eq("workspace_members.status", "active")
    .maybeSingle();

  if (error) {
    logger.error("Workspace lookup failed", { code: error.code, message: error.message });
    throw new Error("Workspace lookup failed");
  }

  const membership = data?.workspace_members[0];
  if (!data || !membership || !isRole(membership.role)) return { status: "not_found" };

  return {
    status: "ok",
    ctx: {
      user,
      workspace: {
        id: data.id,
        slug: data.slug,
        name: data.name,
        timezone: data.timezone,
        logoPath: data.logo_path,
        planId: data.plan_id,
        approvalRequired: data.approval_required,
      },
      role: membership.role,
      memberId: membership.id,
      supabase,
    },
  };
});

/**
 * For pages and queries: the caller's workspace context, a redirect to /login
 * when signed out, or the not-found page when the caller is not a member.
 */
export async function requireWorkspace(slug: string): Promise<WorkspaceContext> {
  const result = await lookupWorkspace(slug);
  if (result.status === "unauthenticated") {
    await requireSession(routes.workspace(slug).dashboard());
  }
  if (result.status !== "ok") notFound();
  return result.ctx;
}

/** For pages: like requireWorkspace, and not-found when the role lacks the permission. */
export async function requireWorkspacePermission(
  slug: string,
  permission: Permission,
): Promise<WorkspaceContext> {
  const ctx = await requireWorkspace(slug);
  if (!can(ctx.role, permission)) notFound();
  return ctx;
}

export type Authorized = { ok: true; ctx: WorkspaceContext };

/**
 * For Server Actions: session → membership → permission, returned as a result
 * instead of a redirect so the action can answer with ActionResult.
 *
 * @example
 * const auth = await authorizeAction(input.workspaceSlug, "posts.create");
 * if (!auth.ok) return auth;
 */
export async function authorizeAction<T = never>(
  slug: string,
  permission: Permission,
): Promise<Authorized | Extract<ActionResult<T>, { ok: false }>> {
  const result = await lookupWorkspace(slug);
  if (result.status === "unauthenticated") {
    return fail("UNAUTHENTICATED", "Sign in to continue.") as Extract<ActionResult<T>, { ok: false }>;
  }
  if (result.status === "not_found") {
    return fail("NOT_FOUND", "Workspace not found.") as Extract<ActionResult<T>, { ok: false }>;
  }
  if (!can(result.ctx.role, permission)) {
    logger.warn("Permission denied", {
      permission,
      role: result.ctx.role,
      workspaceId: result.ctx.workspace.id,
      userId: result.ctx.user.id,
    });
    return fail("FORBIDDEN", "Your role does not allow this action.") as Extract<
      ActionResult<T>,
      { ok: false }
    >;
  }
  return { ok: true, ctx: result.ctx };
}

/** Throwing variant for workers and Route Handlers that already hold a context. */
export function requirePermission(ctx: Pick<WorkspaceContext, "role">, permission: Permission): void {
  if (!can(ctx.role, permission)) {
    throw new PermissionDeniedError(permission);
  }
}

export class PermissionDeniedError extends Error {
  readonly permission: Permission;

  constructor(permission: Permission) {
    super(`Permission denied: ${permission}`);
    this.name = "PermissionDeniedError";
    this.permission = permission;
  }
}
