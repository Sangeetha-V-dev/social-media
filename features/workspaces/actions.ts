"use server";

import { randomBytes } from "node:crypto";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { logActivity } from "@/lib/audit/log";
import { routes } from "@/lib/constants/routes";
import { getSession } from "@/lib/dal/session";
import { authorizeAction } from "@/lib/dal/workspace";
import { rateLimit } from "@/lib/security/rate-limit";
import { createClient } from "@/lib/supabase/server";
import { fail, ok, type ActionResult } from "@/lib/utils/result";

import {
  internalFailure,
  rpcErrorToResult,
  validationFailure,
  workspaceSlugOf,
  type RpcReasonMessage,
} from "./action-helpers";
import {
  createWorkspaceSchema,
  deleteWorkspaceSchema,
  updateWorkspaceSchema,
  type CreateWorkspaceInput,
  type DeleteWorkspaceInput,
  type UpdateWorkspaceInput,
} from "./schemas";
import { suggestWorkspaceSlug } from "./slug";
import type { CreateWorkspaceResultDto, WorkspaceDto } from "./types";

/**
 * Workspace Server Actions (docs/API_DOCUMENTATION.md 4.3). Every one is a public endpoint:
 * session → membership → permission → Zod → work → audit log. The database is reached with
 * the caller's session, so Row Level Security and the database functions check again.
 */

/**
 * Route file of the workspace layout, route group included, as `revalidatePath` expects.
 * The workspace name and logo appear in the application shell.
 */
const WORKSPACE_LAYOUT = "/(app)/w/[workspaceSlug]";

/** How many suggested slugs are tried when the user did not choose one. */
const SLUG_ATTEMPTS = 3;

const CREATE_REASONS: Record<string, RpcReasonMessage> = {
  email_not_verified: "Verify your email address before you create a workspace.",
  name_length: { message: "Use 2 to 80 characters for the name.", field: "name" },
  slug_format: {
    message: "Use 3 to 40 lower-case letters, numbers or hyphens.",
    field: "slug",
  },
  slug_taken: {
    message: "That web address is already taken. Choose another one.",
    field: "slug",
  },
  timezone_unknown: { message: "Choose a time zone from the list.", field: "timezone" },
  free_plan_missing: "Workspaces cannot be created right now. Try again later.",
};

/**
 * Creates a workspace owned by the caller (database function `create_workspace`, which also
 * requires a verified email). Account-level: there is no workspace yet.
 *
 * Without a `slug` the server suggests one from the name and, when it is taken, tries again
 * with a short random ending.
 */
export async function createWorkspaceAction(
  input: CreateWorkspaceInput,
): Promise<ActionResult<CreateWorkspaceResultDto>> {
  const user = await getSession();
  if (!user) return fail("UNAUTHENTICATED", "Sign in to continue.");

  // A workspace is free to create and every one gets its own plan allowances.
  const limit = await rateLimit("workspaceCreate", user.id);
  if (!limit.allowed) {
    const minutes = Math.max(1, Math.ceil(limit.retryAfterSeconds / 60));
    return fail(
      "RATE_LIMITED",
      `You have created several workspaces in a short time. Try again in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      { retryAfterSeconds: limit.retryAfterSeconds },
    );
  }

  const parsed = createWorkspaceSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const { name, timezone } = parsed.data;

  const chosenSlug = parsed.data.slug;
  const candidates = chosenSlug
    ? [chosenSlug]
    : Array.from({ length: SLUG_ATTEMPTS }, (_, attempt) =>
        suggestWorkspaceSlug(name, attempt === 0 ? undefined : randomBytes(3).toString("hex")),
      );

  const supabase = await createClient();

  for (const [index, slug] of candidates.entries()) {
    const { data, error } = await supabase.rpc("create_workspace", {
      p_name: name,
      p_slug: slug,
      p_timezone: timezone,
    });

    if (error) {
      const isLastAttempt = index === candidates.length - 1;
      const slugTaken = error.message === "CONFLICT" && error.details === "slug_taken";
      if (slugTaken && !isLastAttempt) continue;
      return rpcErrorToResult(error, CREATE_REASONS);
    }
    if (!data?.id || !data.slug) {
      return internalFailure("create_workspace returned no workspace", {});
    }

    await logActivity(
      { workspaceId: data.id, actorId: user.id },
      "workspace.created",
      { type: "workspace", id: data.id },
      { name: data.name, slug: data.slug, timezone: data.timezone },
    );
    revalidatePath(routes.workspaces());
    return ok({ slug: data.slug });
  }

  // Unreachable: the loop returns on its last attempt.
  return internalFailure("create_workspace made no attempt", {});
}

/** Changes the name, time zone, approval setting and (optionally) the logo. */
export async function updateWorkspaceAction(
  input: UpdateWorkspaceInput,
): Promise<ActionResult<WorkspaceDto>> {
  const auth = await authorizeAction<WorkspaceDto>(workspaceSlugOf(input), "workspace.update");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = updateWorkspaceSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const { name, timezone, approvalRequired, logoPath } = parsed.data;

  // A logo must sit in the folder of this workspace, never in the folder of another one.
  if (typeof logoPath === "string" && !logoPath.startsWith(`${ctx.workspace.id}/`)) {
    const message = "The logo must be uploaded to this workspace first.";
    return fail("VALIDATION", message, { fieldErrors: { logoPath: [message] } });
  }

  const before = ctx.workspace;
  const { data, error } = await ctx.supabase
    .from("workspaces")
    .update({
      name,
      timezone,
      approval_required: approvalRequired,
      ...(logoPath !== undefined ? { logo_path: logoPath } : {}),
    })
    .eq("id", ctx.workspace.id)
    .is("deleted_at", null)
    .select("id, slug, name, timezone, logo_path, approval_required")
    .maybeSingle();

  if (error) return internalFailure("Workspace update failed", error);
  if (!data) return fail("NOT_FOUND", "Workspace not found.");

  const changes: Record<string, { before: unknown; after: unknown }> = {};
  if (before.name !== data.name) changes.name = { before: before.name, after: data.name };
  if (before.timezone !== data.timezone) {
    changes.timezone = { before: before.timezone, after: data.timezone };
  }
  if (before.approvalRequired !== data.approval_required) {
    changes.approval_required = { before: before.approvalRequired, after: data.approval_required };
  }
  if (before.logoPath !== data.logo_path) changes.logo_changed = { before: null, after: true };

  if (Object.keys(changes).length > 0) {
    await logActivity(ctx, "workspace.updated", { type: "workspace", id: data.id }, changes);
  }
  revalidatePath(WORKSPACE_LAYOUT, "layout");

  return ok({
    id: data.id,
    slug: data.slug,
    name: data.name,
    timezone: data.timezone,
    logoPath: data.logo_path,
    approvalRequired: data.approval_required,
  });
}

/**
 * Soft-deletes the workspace (owner only). The owner types the workspace name to confirm;
 * the name is compared here, not only in the browser. Redirects to /workspaces on success.
 */
export async function deleteWorkspaceAction(input: DeleteWorkspaceInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "workspace.delete");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = deleteWorkspaceSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  if (parsed.data.confirmName.trim() !== ctx.workspace.name) {
    const message = "The name does not match. Type the workspace name exactly as shown.";
    return fail("VALIDATION", message, { fieldErrors: { confirmName: [message] } });
  }

  const { error } = await ctx.supabase.rpc("delete_workspace", {
    p_workspace_id: ctx.workspace.id,
  });
  if (error) {
    return rpcErrorToResult(error, {
      owner_only: "Only the owner can delete a workspace.",
      workspace_not_found: "Workspace not found.",
    });
  }

  await logActivity(
    ctx,
    "workspace.deleted",
    { type: "workspace", id: ctx.workspace.id },
    { name: ctx.workspace.name, slug: ctx.workspace.slug },
  );
  revalidatePath(WORKSPACE_LAYOUT, "layout");
  revalidatePath(routes.workspaces());
  redirect(routes.workspaces());
}

/**
 * Marks the first-run flow as finished for the signed-in user (also when they skip the
 * "connect an account" step). Account-level; changes only the caller's own profile row.
 */
export async function completeOnboardingAction(): Promise<ActionResult> {
  const user = await getSession();
  if (!user) return fail("UNAUTHENTICATED", "Sign in to continue.");

  const supabase = await createClient();
  const { error } = await supabase
    .from("profiles")
    .update({ onboarding_completed_at: new Date().toISOString() })
    .eq("id", user.id)
    .is("onboarding_completed_at", null);

  if (error) return internalFailure("Onboarding could not be marked as complete", error);
  return ok();
}
