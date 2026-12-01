"use server";

import { refresh } from "next/cache";

import { PLATFORMS, isPlatformId, type PlatformId } from "@/config/platforms";
import { resolveEngagementCapabilities, type EngagementCapabilities } from "@/features/engagement/capabilities";
import { describePlatformError, type EngagementOperation } from "@/features/engagement/platform-errors";
import {
  internalFailure,
  validationFailure,
  workspaceSlugOf,
  type ActionFailure,
} from "@/features/workspaces/action-helpers";
import { logActivity } from "@/lib/audit/log";
import { routes } from "@/lib/constants/routes";
import { can, isRole } from "@/lib/dal/permissions";
import { authorizeAction, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { notify } from "@/lib/notifications/notify";
import { rateLimit } from "@/lib/security/rate-limit";
import { toSocialApiError } from "@/lib/social/errors";
import { getAdapterContext } from "@/lib/social/oauth/tokens";
import { getAdapter } from "@/lib/social/registry";
import type { AdapterContext, SocialAdapter } from "@/lib/social/types";
import { fail, ok, type ActionResult } from "@/lib/utils/result";

import {
  assignCommentSchema,
  deleteCommentSchema,
  hideCommentSchema,
  replyToCommentSchema,
  setCommentStatusSchema,
} from "./schemas";
import type { CommentDto, SettableCommentStatus } from "./types";
import { recordCommentDeleted, recordCommentHidden, recordCommentReply } from "./worker";

/*
 * Every action is a public endpoint and runs the same steps:
 * session → membership → permission (authorizeAction) → Zod → rate limit → work → audit.
 *
 * A reply, hide or delete is sent to the platform first and recorded only after the
 * platform accepted it. The audit entry never contains the text of a comment or reply.
 */

type CommentTarget = {
  comment: {
    id: string;
    social_account_id: string;
    platform: string;
    external_comment_id: string;
    external_post_id: string;
    parent_comment_id: string | null;
    status: string;
    is_hidden: boolean;
  };
  account: { id: string; external_account_id: string; display_name: string; status: string };
  platform: PlatformId;
  capabilities: EngagementCapabilities;
};

const NOT_FOUND_MESSAGE = "This comment does not exist or you do not have access to it.";

/** The comment and its account, read under RLS and filtered by the verified workspace. */
async function loadTarget<T>(
  ctx: WorkspaceContext,
  commentId: string,
): Promise<{ ok: true; target: CommentTarget } | ActionFailure<T>> {
  const { data: comment, error } = await ctx.supabase
    .from("comments")
    .select(
      "id, social_account_id, platform, external_comment_id, external_post_id, parent_comment_id, status, is_hidden",
    )
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", commentId)
    .maybeSingle();
  if (error) return internalFailure<T>("Comment lookup failed", error);
  if (!comment) return fail<T>("NOT_FOUND", NOT_FOUND_MESSAGE) as ActionFailure<T>;

  const { data: account, error: accountError } = await ctx.supabase
    .from("social_accounts")
    .select("id, platform, external_account_id, display_name, status, capabilities")
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", comment.social_account_id)
    .maybeSingle();
  if (accountError) return internalFailure<T>("Comment account lookup failed", accountError);
  if (!account || !isPlatformId(account.platform)) {
    return fail<T>("NOT_FOUND", NOT_FOUND_MESSAGE) as ActionFailure<T>;
  }

  return {
    ok: true,
    target: {
      comment,
      account,
      platform: account.platform,
      capabilities: resolveEngagementCapabilities(account.platform, account.capabilities),
    },
  };
}

async function checkRateLimit<T>(userId: string): Promise<ActionFailure<T> | null> {
  const limit = await rateLimit("engagementReply", userId);
  if (limit.allowed) return null;
  return fail<T>("RATE_LIMITED", "You are doing this very quickly. Wait a moment and try again.", {
    retryAfterSeconds: limit.retryAfterSeconds,
  }) as ActionFailure<T>;
}

function platformFailure<T>(error: unknown, platform: PlatformId, operation: EngagementOperation): ActionFailure<T> {
  logger.warn("Comment platform call failed", {
    operation,
    platform,
    error: toSocialApiError(error, platform).toJSON(),
  });
  const failure = describePlatformError(error, platform, operation);
  return fail<T>(
    failure.code,
    failure.message,
    failure.retryAfterSeconds === undefined ? undefined : { retryAfterSeconds: failure.retryAfterSeconds },
  ) as ActionFailure<T>;
}

/** The adapter and a usable token, or the failure to return. Nothing is sent here. */
async function connect<T>(
  ctx: WorkspaceContext,
  target: CommentTarget,
  operation: EngagementOperation,
): Promise<{ ok: true; adapter: SocialAdapter; adapterCtx: AdapterContext } | ActionFailure<T>> {
  try {
    const adapter = getAdapter(target.platform);
    const adapterCtx = await getAdapterContext({
      socialAccountId: target.account.id,
      workspaceId: ctx.workspace.id,
    });
    return { ok: true, adapter, adapterCtx };
  } catch (error) {
    return platformFailure<T>(error, target.platform, operation);
  }
}

function notSupported<T>(reason: string | null, platform: PlatformId): ActionFailure<T> {
  return fail<T>(
    "NOT_SUPPORTED",
    reason ?? `${PLATFORMS[platform].displayName} does not support this through its API.`,
  ) as ActionFailure<T>;
}

// ---------------------------------------------------------------------------
// Reply
// ---------------------------------------------------------------------------

/** Posts a public reply to a comment on the platform and stores it in the thread. */
export async function replyToCommentAction(input: unknown): Promise<ActionResult<CommentDto>> {
  const auth = await authorizeAction<CommentDto>(workspaceSlugOf(input), "engagement.reply");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = replyToCommentSchema.safeParse(input);
  if (!parsed.success) return validationFailure<CommentDto>(parsed.error);
  const { commentId, text } = parsed.data;

  const limited = await checkRateLimit<CommentDto>(ctx.user.id);
  if (limited) return limited;

  const loaded = await loadTarget<CommentDto>(ctx, commentId);
  if (!loaded.ok) return loaded;
  const { target } = loaded;

  if (target.comment.status === "deleted") {
    return fail("CONFLICT", "This comment was deleted, so it cannot be answered.");
  }
  if (!target.capabilities.comments.reply.allowed) {
    return notSupported(target.capabilities.comments.reply.reason, target.platform);
  }

  // Replies are stored under the top-level comment so a thread stays two levels deep.
  let thread = { id: target.comment.id, externalCommentId: target.comment.external_comment_id };
  if (target.comment.parent_comment_id) {
    const { data: parent, error } = await ctx.supabase
      .from("comments")
      .select("id, external_comment_id")
      .eq("workspace_id", ctx.workspace.id)
      .eq("id", target.comment.parent_comment_id)
      .maybeSingle();
    if (error) return internalFailure<CommentDto>("Comment parent lookup failed", error);
    if (parent) thread = { id: parent.id, externalCommentId: parent.external_comment_id };
  }

  const connection = await connect<CommentDto>(ctx, target, "reply");
  if (!connection.ok) return connection;
  if (!connection.adapter.replyToComment) return notSupported(null, target.platform);

  let externalReplyId: string;
  try {
    const sent = await connection.adapter.replyToComment(connection.adapterCtx, {
      externalCommentId: target.comment.external_comment_id,
      externalPostId: target.comment.external_post_id,
      text,
    });
    externalReplyId = sent.externalId;
  } catch (error) {
    return platformFailure<CommentDto>(error, target.platform, "reply");
  }

  // The reply is public from here on: audit it whatever happens next.
  await logActivity(ctx, "comment.replied", { type: "comment", id: target.comment.id }, {
    platform: target.platform,
    socialAccountId: target.account.id,
    length: text.length,
  });

  const now = new Date();
  let replyId: string;
  try {
    const stored = await recordCommentReply({
      account: {
        id: target.account.id,
        workspaceId: ctx.workspace.id,
        platform: target.platform,
        externalAccountId: target.account.external_account_id,
      },
      answeredCommentId: target.comment.id,
      threadExternalCommentId: thread.externalCommentId,
      externalPostId: target.comment.external_post_id,
      externalReplyId,
      text,
      userId: ctx.user.id,
      accountName: target.account.display_name,
      now,
    });
    replyId = stored.id;
  } catch (error) {
    logger.error("Comment reply was sent but not stored", {
      commentId: target.comment.id,
      reason: error instanceof Error ? error.name : "unknown",
    });
    return fail(
      "INTERNAL",
      `Your reply was posted on ${PLATFORMS[target.platform].displayName}, but it could not be saved here. It will appear after the next sync. Do not send it again.`,
    );
  }

  refresh();
  return ok({
    id: replyId,
    socialAccountId: target.account.id,
    platform: target.platform,
    externalPostId: target.comment.external_post_id,
    parentCommentId: thread.id,
    direction: "outbound",
    authorName: target.account.display_name,
    authorAvatarUrl: null,
    body: text,
    status: "read",
    isHidden: false,
    sentiment: null,
    assignedTo: null,
    platformCreatedAt: now.toISOString(),
  });
}

// ---------------------------------------------------------------------------
// Hide / unhide
// ---------------------------------------------------------------------------

/** Hides a comment on the platform, or shows it again (`hidden: false`). */
export async function hideCommentAction(input: unknown): Promise<ActionResult> {
  const auth = await authorizeAction<void>(workspaceSlugOf(input), "engagement.hide");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = hideCommentSchema.safeParse(input);
  if (!parsed.success) return validationFailure<void>(parsed.error);
  const { commentId, hidden } = parsed.data;

  const limited = await checkRateLimit<void>(ctx.user.id);
  if (limited) return limited;

  const loaded = await loadTarget<void>(ctx, commentId);
  if (!loaded.ok) return loaded;
  const { target } = loaded;

  if (target.comment.status === "deleted") return fail("CONFLICT", "This comment was deleted.");
  if (!target.capabilities.comments.hide.allowed) {
    return notSupported(target.capabilities.comments.hide.reason, target.platform);
  }

  const connection = await connect<void>(ctx, target, "hide");
  if (!connection.ok) return connection;
  if (!connection.adapter.setCommentHidden) return notSupported(null, target.platform);

  try {
    await connection.adapter.setCommentHidden(connection.adapterCtx, target.comment.external_comment_id, hidden);
  } catch (error) {
    return platformFailure<void>(error, target.platform, "hide");
  }

  await logActivity(
    ctx,
    hidden ? "comment.hidden" : "comment.unhidden",
    { type: "comment", id: target.comment.id },
    { platform: target.platform, socialAccountId: target.account.id },
  );

  try {
    await recordCommentHidden({ workspaceId: ctx.workspace.id, commentId: target.comment.id }, hidden);
  } catch (error) {
    logger.error("Comment visibility changed but not stored", {
      commentId: target.comment.id,
      reason: error instanceof Error ? error.name : "unknown",
    });
    return fail(
      "INTERNAL",
      `The comment was ${hidden ? "hidden" : "shown again"} on ${PLATFORMS[target.platform].displayName}, but this could not be saved here. It will be corrected by the next sync.`,
    );
  }

  refresh();
  return ok();
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

/** Deletes a comment on the platform. This cannot be undone. */
export async function deleteCommentAction(input: unknown): Promise<ActionResult> {
  // Removing someone's comment is moderation, like hiding it.
  const auth = await authorizeAction<void>(workspaceSlugOf(input), "engagement.hide");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = deleteCommentSchema.safeParse(input);
  if (!parsed.success) return validationFailure<void>(parsed.error);

  const limited = await checkRateLimit<void>(ctx.user.id);
  if (limited) return limited;

  const loaded = await loadTarget<void>(ctx, parsed.data.commentId);
  if (!loaded.ok) return loaded;
  const { target } = loaded;

  // Already gone: the result the caller wanted is true.
  if (target.comment.status === "deleted") return ok();
  if (!target.capabilities.comments.delete.allowed) {
    return notSupported(target.capabilities.comments.delete.reason, target.platform);
  }

  const connection = await connect<void>(ctx, target, "delete");
  if (!connection.ok) return connection;
  if (!connection.adapter.deleteComment) return notSupported(null, target.platform);

  try {
    await connection.adapter.deleteComment(connection.adapterCtx, target.comment.external_comment_id);
  } catch (error) {
    return platformFailure<void>(error, target.platform, "delete");
  }

  await logActivity(ctx, "comment.deleted", { type: "comment", id: target.comment.id }, {
    platform: target.platform,
    socialAccountId: target.account.id,
  });

  try {
    await recordCommentDeleted({ workspaceId: ctx.workspace.id, commentId: target.comment.id });
  } catch (error) {
    logger.error("Comment deleted on the platform but not stored", {
      commentId: target.comment.id,
      reason: error instanceof Error ? error.name : "unknown",
    });
    return fail(
      "INTERNAL",
      `The comment was deleted on ${PLATFORMS[target.platform].displayName}, but this could not be saved here. Reload the page in a moment.`,
    );
  }

  refresh();
  return ok();
}

// ---------------------------------------------------------------------------
// Assign and status (local only: nothing is sent to the platform)
// ---------------------------------------------------------------------------

/** Assigning and status changes are local writes, limited per user so they cannot be flooded. */
async function checkTriageRate(userId: string): Promise<ActionFailure<void> | null> {
  const limit = await rateLimit("engagementTriage", userId);
  if (limit.allowed) return null;
  return fail<void>("RATE_LIMITED", "You are making changes too quickly. Wait a moment and try again.", {
    retryAfterSeconds: limit.retryAfterSeconds,
  }) as ActionFailure<void>;
}

/** Gives a comment to a member who can reply, or clears the assignment (`assigneeId: null`). */
export async function assignCommentAction(input: unknown): Promise<ActionResult> {
  const auth = await authorizeAction<void>(workspaceSlugOf(input), "engagement.assign");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkTriageRate(ctx.user.id);
  if (limited) return limited;

  const parsed = assignCommentSchema.safeParse(input);
  if (!parsed.success) return validationFailure<void>(parsed.error);
  const { commentId, assigneeId } = parsed.data;

  if (assigneeId !== null) {
    const { data: member, error } = await ctx.supabase
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", ctx.workspace.id)
      .eq("user_id", assigneeId)
      .eq("status", "active")
      .maybeSingle();
    if (error) return internalFailure<void>("Assignee lookup failed", error);
    if (!member || !isRole(member.role) || !can(member.role, "engagement.reply")) {
      return fail("VALIDATION", "Choose an active member who can reply to comments.", {
        fieldErrors: { assigneeId: ["Choose an active member who can reply to comments."] },
      });
    }
  }

  const { data, error } = await ctx.supabase
    .from("comments")
    .update({ assigned_to: assigneeId })
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", commentId)
    .select("id");
  if (error) return internalFailure<void>("Comment assignment failed", error);
  if (data.length === 0) return fail("NOT_FOUND", NOT_FOUND_MESSAGE);

  if (assigneeId !== null && assigneeId !== ctx.user.id) {
    await notify([assigneeId], {
      workspaceId: ctx.workspace.id,
      type: "comment.assigned",
      title: "A comment was assigned to you",
      entityType: "comment",
      entityId: commentId,
      actionUrl: routes.workspace(ctx.workspace.slug).comments({ comment: commentId }),
    });
  }

  refresh();
  return ok();
}

/** Which current statuses each hand-set status may replace. `replied` and `deleted` are never overwritten. */
const STATUS_SOURCES: Readonly<Record<SettableCommentStatus, readonly string[]>> = {
  read: ["new", "archived"],
  new: ["read"],
  archived: ["new", "read", "replied"],
};

/** Marks comments as read, unread or archived. */
export async function setCommentStatusAction(input: unknown): Promise<ActionResult> {
  const auth = await authorizeAction<void>(workspaceSlugOf(input), "engagement.reply");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkTriageRate(ctx.user.id);
  if (limited) return limited;

  const parsed = setCommentStatusSchema.safeParse(input);
  if (!parsed.success) return validationFailure<void>(parsed.error);
  const { commentIds, status } = parsed.data;

  const { error } = await ctx.supabase
    .from("comments")
    .update({ status })
    .eq("workspace_id", ctx.workspace.id)
    .in("id", commentIds)
    .in("status", [...STATUS_SOURCES[status]]);
  if (error) return internalFailure<void>("Comment status change failed", error);

  refresh();
  return ok();
}
