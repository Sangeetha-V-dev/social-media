"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { env } from "@/config/env";
import { siteConfig } from "@/config/site";
import { assertWithinLimit } from "@/features/billing/limits";
import {
  internalFailure,
  rpcErrorToResult,
  validationFailure,
  workspaceSlugOf,
  type RpcReasonMessage,
} from "@/features/workspaces/action-helpers";
import { logActivity } from "@/lib/audit/log";
import { routes } from "@/lib/constants/routes";
import {
  canChangeMemberRole,
  canInviteWithRole,
  canRemoveMember,
  isRole,
  type Role,
} from "@/lib/dal/permissions";
import { getSession } from "@/lib/dal/session";
import { authorizeAction, lookupWorkspace, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { sendEmail } from "@/lib/notifications/mailer";
import { notify } from "@/lib/notifications/notify";
import { invitationEmail } from "@/lib/notifications/templates";
import { rateLimit } from "@/lib/security/rate-limit";
import { createClient } from "@/lib/supabase/server";
import { fail, ok, type ActionResult } from "@/lib/utils/result";

import { fetchWorkspaceMembers, INVITATION_COLUMNS, toInvitationDto } from "./members";
import {
  acceptInvitationSchema,
  changeMemberRoleSchema,
  invitationActionSchema,
  inviteMemberSchema,
  leaveWorkspaceSchema,
  memberActionSchema,
  transferOwnershipSchema,
  type AcceptInvitationInput,
  type ChangeMemberRoleInput,
  type InvitationActionInput,
  type InviteMemberInput,
  type LeaveWorkspaceInput,
  type MemberActionInput,
  type TransferOwnershipInput,
} from "./schemas";
import { generateInvitationToken, INVITATION_TTL_DAYS, invitationExpiry } from "./tokens";
import {
  ROLE_LABELS,
  type AcceptInvitationResultDto,
  type InvitationDeliveryDto,
  type InviteMemberResultDto,
} from "./types";

/**
 * Team Server Actions (docs/API_DOCUMENTATION.md 4.3). Every one is a public endpoint:
 * session → membership → permission → rate limit → Zod → work → audit log.
 *
 * Ids from the browser are never trusted to belong to the workspace: every read and write
 * combines the id with the workspace id of the verified membership.
 */

const UNIQUE_VIOLATION = "23505";

type TargetMember = { id: string; userId: string; role: Role; status: string };

/** The member row, only when it belongs to the workspace of the caller. */
async function findMember(
  ctx: WorkspaceContext,
  memberId: string,
): Promise<{ member: TargetMember | null; error: { code?: string; message?: string } | null }> {
  const { data, error } = await ctx.supabase
    .from("workspace_members")
    .select("id, user_id, role, status")
    .eq("id", memberId)
    .eq("workspace_id", ctx.workspace.id)
    .maybeSingle();

  if (error) return { member: null, error };
  if (!data || !isRole(data.role)) return { member: null, error: null };
  return {
    member: { id: data.id, userId: data.user_id, role: data.role, status: data.status },
    error: null,
  };
}

function teamPath(ctx: WorkspaceContext): string {
  return routes.workspace(ctx.workspace.slug).team();
}

async function checkInvitationRateLimit(ctx: WorkspaceContext) {
  const limit = await rateLimit("teamInvitation", ctx.workspace.id);
  if (limit.allowed) return null;

  // The refusal is already in the server log (lib/security/rate-limit.ts).
  const minutes = Math.max(1, Math.ceil(limit.retryAfterSeconds / 60));
  return fail(
    "RATE_LIMITED",
    `This workspace has sent too many invitations in the last hour. Try again in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
    { retryAfterSeconds: limit.retryAfterSeconds },
  ) as Extract<ActionResult<never>, { ok: false }>;
}

/**
 * Emails the accept link. The text is the same for every address, so neither the email nor
 * the result says whether the address already has an account.
 */
async function deliverInvitation(
  ctx: WorkspaceContext,
  email: string,
  role: Role,
  token: string,
): Promise<InvitationDeliveryDto> {
  const acceptUrl = `${env.NEXT_PUBLIC_APP_URL}${routes.invite(token)}`;
  const result = await sendEmail(
    invitationEmail({
      to: email,
      appName: siteConfig.name,
      workspaceName: ctx.workspace.name,
      roleLabel: ROLE_LABELS[role],
      acceptUrl,
      expiresIn: `${INVITATION_TTL_DAYS} days`,
    }),
  );

  if (result.sent) return { emailSent: true, inviteUrl: null };
  // Without an email provider (local development, self-hosting) the admin who created the
  // invitation gets the link to pass on. It still only works for the invited address.
  return { emailSent: false, inviteUrl: result.reason === "not_configured" ? acceptUrl : null };
}

/**
 * Invites an email address with a role. Stores only the SHA-256 hash of a random token and
 * emails the link. Limits: 20 invitations per hour per workspace; plan limit `max_members`.
 */
export async function inviteMemberAction(
  input: InviteMemberInput,
): Promise<ActionResult<InviteMemberResultDto>> {
  const auth = await authorizeAction<InviteMemberResultDto>(workspaceSlugOf(input), "team.invite");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkInvitationRateLimit(ctx);
  if (limited) return limited;

  const parsed = inviteMemberSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const { email, role } = parsed.data;

  if (!canInviteWithRole(ctx.role, role)) {
    return fail("FORBIDDEN", "Your role does not allow inviting someone with this role.");
  }

  // Owners and admins already see member emails on the team page, so this answer reveals
  // nothing new. It says nothing about addresses outside the workspace.
  let members;
  try {
    members = await fetchWorkspaceMembers(ctx);
  } catch {
    return fail("INTERNAL", "Something went wrong on our side. Try again in a moment.");
  }
  if (members.some((member) => member.email?.toLowerCase() === email)) {
    const message = "This person is already a member of the workspace.";
    return fail("CONFLICT", message, { fieldErrors: { email: [message] } });
  }

  const seats = await assertWithinLimit(ctx, "members");
  if (!seats.ok) return seats;

  const { token, tokenHash } = generateInvitationToken();
  const { data, error } = await ctx.supabase
    .from("workspace_invitations")
    .insert({
      workspace_id: ctx.workspace.id,
      email,
      role,
      token_hash: tokenHash,
      invited_by: ctx.user.id,
      expires_at: invitationExpiry().toISOString(),
    })
    .select(INVITATION_COLUMNS)
    .maybeSingle();

  if (error?.code === UNIQUE_VIOLATION) {
    const message =
      "An invitation for this address is already pending. Resend or revoke it in the list of pending invitations.";
    return fail("CONFLICT", message, { fieldErrors: { email: [message] } });
  }
  if (error) return internalFailure("Invitation could not be created", error);

  const invitation = data ? toInvitationDto(data) : null;
  if (!invitation) return internalFailure("Invitation insert returned no row", {});

  const delivery = await deliverInvitation(ctx, email, role, token);

  await logActivity(
    ctx,
    "member.invited",
    { type: "workspace_invitation", id: invitation.id },
    { email, role, email_sent: delivery.emailSent },
  );
  revalidatePath(teamPath(ctx));

  return ok({ invitation, ...delivery });
}

/**
 * Sends a pending invitation again with a NEW token and a new 7-day expiry. The old link
 * stops working. Counts towards the invitation rate limit.
 */
export async function resendInvitationAction(
  input: InvitationActionInput,
): Promise<ActionResult<InvitationDeliveryDto>> {
  const auth = await authorizeAction<InvitationDeliveryDto>(workspaceSlugOf(input), "team.invite");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkInvitationRateLimit(ctx);
  if (limited) return limited;

  const parsed = invitationActionSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { token, tokenHash } = generateInvitationToken();
  const { data, error } = await ctx.supabase
    .from("workspace_invitations")
    .update({ token_hash: tokenHash, expires_at: invitationExpiry().toISOString() })
    .eq("id", parsed.data.invitationId)
    .eq("workspace_id", ctx.workspace.id)
    .eq("status", "pending")
    .select(INVITATION_COLUMNS)
    .maybeSingle();

  if (error) return internalFailure("Invitation could not be re-sent", error);
  const invitation = data ? toInvitationDto(data) : null;
  if (!invitation) {
    return fail("NOT_FOUND", "This invitation is no longer pending. Reload the page.");
  }

  const delivery = await deliverInvitation(ctx, invitation.email, invitation.role, token);

  await logActivity(
    ctx,
    "invitation.resent",
    { type: "workspace_invitation", id: invitation.id },
    { email: invitation.email, role: invitation.role, email_sent: delivery.emailSent },
  );
  revalidatePath(teamPath(ctx));

  return ok(delivery);
}

/** Revokes a pending invitation. Its link stops working at once. */
export async function revokeInvitationAction(input: InvitationActionInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "team.invite");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = invitationActionSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { data, error } = await ctx.supabase
    .from("workspace_invitations")
    .update({ status: "revoked" })
    .eq("id", parsed.data.invitationId)
    .eq("workspace_id", ctx.workspace.id)
    .eq("status", "pending")
    .select("id, email, role")
    .maybeSingle();

  if (error) return internalFailure("Invitation could not be revoked", error);
  if (!data) return fail("NOT_FOUND", "This invitation is no longer pending. Reload the page.");

  await logActivity(
    ctx,
    "invitation.revoked",
    { type: "workspace_invitation", id: data.id },
    { email: data.email, role: data.role },
  );
  revalidatePath(teamPath(ctx));
  return ok();
}

const NOT_FOR_THIS_ACCOUNT =
  "This invitation link is not valid for the account you are signed in with. Sign in with the email address the invitation was sent to, or ask for a new invitation.";

const ACCEPT_REASONS: Record<string, RpcReasonMessage> = {
  // One answer for an unknown link and for the wrong account, on purpose.
  invitation_not_found: NOT_FOR_THIS_ACCOUNT,
  invitation_expired:
    "This invitation has expired. Ask a workspace admin to send you a new one.",
  invitation_revoked:
    "This invitation was withdrawn. Ask a workspace admin to send you a new one.",
  invitation_accepted:
    "This invitation has already been used. If you accepted it, open the workspace from your workspace list.",
  workspace_not_found: "The workspace this invitation belongs to no longer exists.",
};

/**
 * Accepts an invitation for the signed-in user (database function `accept_invitation`:
 * single use, 7-day expiry, and the verified email of the user must match). Account-level.
 */
export async function acceptInvitationAction(
  input: AcceptInvitationInput,
): Promise<ActionResult<AcceptInvitationResultDto>> {
  const user = await getSession();
  if (!user) return fail("UNAUTHENTICATED", "Sign in to accept the invitation.");

  const parsed = acceptInvitationSchema.safeParse(input);
  // A malformed token gets the same answer as an unknown one.
  if (!parsed.success) return fail("NOT_FOUND", NOT_FOR_THIS_ACCOUNT);

  const supabase = await createClient();
  const { data: slug, error } = await supabase.rpc("accept_invitation", {
    p_token: parsed.data.token,
  });

  if (error) return rpcErrorToResult(error, ACCEPT_REASONS);
  if (typeof slug !== "string" || slug.length === 0) {
    return internalFailure("accept_invitation returned no workspace", {});
  }

  // The membership exists now, so the normal lookup gives the trusted workspace id.
  const joined = await lookupWorkspace(slug);
  if (joined.status === "ok") {
    await logActivity(
      joined.ctx,
      "member.joined",
      { type: "workspace_member", id: joined.ctx.memberId },
      { role: joined.ctx.role, via: "invitation" },
    );
    revalidatePath(routes.workspace(slug).team());
  }
  revalidatePath(routes.workspaces());

  return ok({ slug });
}

const ROLE_REASONS: Record<string, RpcReasonMessage> = {
  member_not_found: "Member not found.",
  role_not_allowed: "Your role does not allow changing roles.",
  owner_role_is_fixed: "The role of the owner cannot be changed. The owner can transfer ownership instead.",
  only_owner_transfers_ownership: "Only the owner can transfer ownership.",
  member_not_active: "This member is suspended and cannot become the owner.",
  role_unknown: "Choose a role from the list.",
};

/**
 * Changes the role of another member (not the owner, and never to owner).
 * The audit entry `member.role_changed` is written by the database function
 * `set_member_role` in the same transaction, so it is not written again here.
 */
export async function changeMemberRoleAction(input: ChangeMemberRoleInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "team.change_role");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = changeMemberRoleSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const { memberId, role } = parsed.data;

  const { member, error: findError } = await findMember(ctx, memberId);
  if (findError) return internalFailure("Member lookup failed", findError);
  if (!member) return fail("NOT_FOUND", "Member not found.");

  if (member.userId === ctx.user.id) {
    return fail("CONFLICT", "You cannot change your own role. Ask the owner or another admin.");
  }
  if (!canChangeMemberRole(ctx.role, member.role, role)) {
    return fail(
      "FORBIDDEN",
      member.role === "owner"
        ? "The role of the owner cannot be changed. The owner can transfer ownership instead."
        : "Your role does not allow this change.",
    );
  }
  if (member.role === role) return ok();

  const { error } = await ctx.supabase.rpc("set_member_role", {
    p_member_id: member.id,
    p_role: role,
  });
  if (error) return rpcErrorToResult(error, ROLE_REASONS);

  await notify([member.userId], {
    workspaceId: ctx.workspace.id,
    type: "member.role_changed",
    title: `Your role in ${ctx.workspace.name} is now ${ROLE_LABELS[role]}`,
    entityType: "workspace_member",
    entityId: member.id,
    actionUrl: teamPath(ctx),
  });
  revalidatePath(teamPath(ctx));
  return ok();
}

/** Removes another member. The owner cannot be removed; to remove yourself, leave. */
export async function removeMemberAction(input: MemberActionInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "team.remove");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = memberActionSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { member, error: findError } = await findMember(ctx, parsed.data.memberId);
  if (findError) return internalFailure("Member lookup failed", findError);
  if (!member) return fail("NOT_FOUND", "Member not found.");

  if (member.userId === ctx.user.id) {
    return fail("CONFLICT", "You cannot remove yourself. Use “Leave workspace” instead.");
  }
  if (!canRemoveMember(ctx.role, member.role)) {
    return fail(
      "FORBIDDEN",
      member.role === "owner"
        ? "The owner cannot be removed from the workspace."
        : "Your role does not allow removing members.",
    );
  }

  const { error } = await ctx.supabase.rpc("remove_member", { p_member_id: member.id });
  if (error) {
    return rpcErrorToResult(error, {
      member_not_found: "Member not found.",
      role_not_allowed: "Your role does not allow removing members.",
      owner_cannot_be_removed: "The owner cannot be removed from the workspace.",
    });
  }

  await logActivity(
    ctx,
    "member.removed",
    { type: "workspace_member", id: member.id },
    { user_id: member.userId, role: member.role },
  );
  revalidatePath(teamPath(ctx));
  return ok();
}

/**
 * The caller leaves the workspace. The owner cannot leave: ownership must be transferred
 * first. Redirects to /workspaces on success.
 */
export async function leaveWorkspaceAction(input: LeaveWorkspaceInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "workspace.read");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = leaveWorkspaceSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  if (ctx.role === "owner") {
    return fail(
      "CONFLICT",
      "The owner cannot leave the workspace. Transfer ownership to another member first.",
    );
  }

  // Row Level Security allows a member to delete only their own, non-owner row.
  const { error, count } = await ctx.supabase
    .from("workspace_members")
    .delete({ count: "exact" })
    .eq("id", ctx.memberId)
    .eq("workspace_id", ctx.workspace.id)
    .eq("user_id", ctx.user.id);

  if (error) return internalFailure("Leaving the workspace failed", error);
  if (!count) return fail("CONFLICT", "You could not be removed from the workspace. Reload and try again.");

  // Best effort: a default that points at a workspace the user left is cleared.
  const { error: profileError } = await ctx.supabase
    .from("profiles")
    .update({ default_workspace_id: null })
    .eq("id", ctx.user.id)
    .eq("default_workspace_id", ctx.workspace.id);
  if (profileError) {
    logger.warn("Default workspace could not be cleared", { code: profileError.code });
  }

  await logActivity(
    ctx,
    "member.left",
    { type: "workspace_member", id: ctx.memberId },
    { role: ctx.role },
  );
  revalidatePath(routes.workspaces());
  redirect(routes.workspaces());
}

/**
 * Makes another active member the owner; the caller becomes an admin. Owner only, and the
 * dialog confirmation is required in the input. The audit entry
 * `workspace.ownership_transferred` is written by `set_member_role` in the same transaction.
 */
export async function transferOwnershipAction(input: TransferOwnershipInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "workspace.transfer_ownership");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = transferOwnershipSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { member, error: findError } = await findMember(ctx, parsed.data.memberId);
  if (findError) return internalFailure("Member lookup failed", findError);
  if (!member) return fail("NOT_FOUND", "Member not found.");

  if (member.userId === ctx.user.id) {
    return fail("CONFLICT", "You already own this workspace.");
  }
  if (member.status !== "active") {
    return fail("CONFLICT", "This member is suspended and cannot become the owner.");
  }

  const { error } = await ctx.supabase.rpc("set_member_role", {
    p_member_id: member.id,
    p_role: "owner",
  });
  if (error) return rpcErrorToResult(error, ROLE_REASONS);

  await notify([member.userId], {
    workspaceId: ctx.workspace.id,
    type: "workspace.ownership_transferred",
    severity: "warning",
    title: `You are now the owner of ${ctx.workspace.name}`,
    entityType: "workspace_member",
    entityId: member.id,
    actionUrl: teamPath(ctx),
  });
  revalidatePath("/(app)/w/[workspaceSlug]", "layout");
  return ok();
}
