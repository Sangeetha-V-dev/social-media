"use server";

import { revalidatePath } from "next/cache";

import {
  internalFailure,
  rpcErrorToResult,
  validationFailure,
  workspaceSlugOf,
  type RpcReasonMessage,
} from "@/features/workspaces/action-helpers";
import { logActivity } from "@/lib/audit/log";
import { routes } from "@/lib/constants/routes";
import { can } from "@/lib/dal/permissions";
import { authorizeAction, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { notify } from "@/lib/notifications/notify";
import { rateLimit } from "@/lib/security/rate-limit";
import { fail, ok, type ActionResult } from "@/lib/utils/result";
import type { Json } from "@/types/database.types";

import { canApprovePostNow, canDeletePostNow, canEditPostNow, canSubmitPostNow } from "./permissions";
import {
  assignMediaPositions,
  cleanVariants,
  loadPostRow,
  validateDraft,
  validateStoredPost,
  type PostRow,
} from "./post-store";
import { fetchPost, fetchPublishTargets } from "./queries";
import {
  approvePostSchema,
  createPostSchema,
  postIdSchema,
  rejectPostSchema,
  updatePostSchema,
  validatePostSchema,
  type ApprovePostInput,
  type CreatePostInput,
  type PostIdInput,
  type RejectPostInput,
  type UpdatePostInput,
  type ValidatePostInput,
} from "./schemas";
import type { PostValidationDto, SavedPostDto } from "./types";
import { platformsWithErrors } from "./validation";

/**
 * Post Server Actions (docs/API_DOCUMENTATION.md 4.6). Every one is a public endpoint:
 * session → membership → permission → rate limit → Zod → work → audit log.
 *
 * Ids from the browser are never trusted to belong to the workspace: every read and write
 * combines the id with the workspace id of the verified membership. The database enforces
 * the same rules again (Row Level Security and the status guard), so a mistake here is
 * refused there.
 *
 * Approving and rejecting go through the database functions `approve_post` and `reject_post`:
 * they check the role and the version the reviewer saw, and write the audit entry in the same
 * transaction. A table update cannot set `approved`. Those two entries are therefore not
 * written here again (and carry no IP address or user agent: the database does not know them).
 *
 * Scheduling and publishing are a later phase (`features/scheduler`).
 */

type Failure<T> = Extract<ActionResult<T>, { ok: false }>;

const AUTOSAVE_AUDIT_QUIET_MS = 5 * 60 * 1000;
const NOT_FOUND = "This post does not exist or you do not have access to it.";

async function checkWriteRate<T>(ctx: WorkspaceContext): Promise<Failure<T> | null> {
  const limit = await rateLimit("postWrite", ctx.user.id);
  if (limit.allowed) return null;
  return fail<T>("RATE_LIMITED", "You are making changes too quickly. Wait a moment and try again.", {
    retryAfterSeconds: limit.retryAfterSeconds,
  }) as Failure<T>;
}

function revalidatePost(ctx: WorkspaceContext, postId?: string) {
  const workspaceRoutes = routes.workspace(ctx.workspace.slug);
  revalidatePath(workspaceRoutes.posts());
  if (postId) revalidatePath(workspaceRoutes.post(postId));
}

function isOwn(ctx: WorkspaceContext, post: PostRow): boolean {
  return post.authorId !== null && post.authorId === ctx.user.id;
}

function postLabel(post: Pick<PostRow, "title">): string {
  return post.title ? `“${post.title}”` : "A post";
}

const CREATE_REASONS: Record<string, RpcReasonMessage> = {
  role_not_allowed: "Your role does not allow creating posts.",
  variant_account_unknown:
    "One of the selected accounts is not connected to this workspace any more. Remove it and try again.",
  variant_account_duplicate: "Each account can be selected once.",
  media_asset_unknown: "One of the attached files does not exist any more. Remove it and try again.",
  ai_generation_unknown: "The AI result this post was started from is not available any more.",
};

const STALE_VERSION = "This post was changed somewhere else. Reload the page to see the latest version.";
const SCHEDULED_ACCOUNTS_LOCKED = "The accounts of a scheduled post cannot be changed. Cancel the schedule first.";

/** Refusals of the database function `update_post_with_variants`, by its `details` reason. */
const UPDATE_REASONS: Record<string, RpcReasonMessage> = {
  ...CREATE_REASONS,
  role_not_allowed: "Your role does not allow editing posts.",
  post_not_found: NOT_FOUND,
  not_post_author: "With your role you can edit only the posts you wrote.",
  post_locked_for_role: "This post has been approved and can no longer be edited with your role.",
  post_not_editable: "This post is being published or is already published, so it can no longer be edited.",
  stale_version: STALE_VERSION,
  scheduled_accounts_locked: SCHEDULED_ACCOUNTS_LOCKED,
  media_variant_unknown: "A file is attached to an account that is not selected.",
  media_position_duplicate: "The same file position is used twice. Reload the page and try again.",
};

const REVIEW_STALE =
  "This post was changed after you opened it. Reload the page, review the new version and decide again.";

/** Refusals of the database function `approve_post`. */
const APPROVE_REASONS: Record<string, RpcReasonMessage> = {
  role_not_allowed: "Your role does not allow approving posts.",
  post_not_found: NOT_FOUND,
  post_not_pending_approval: "This post is not waiting for approval any more. Reload the page.",
  stale_version: REVIEW_STALE,
};

/** Refusals of the database function `reject_post`. */
const REJECT_REASONS: Record<string, RpcReasonMessage> = {
  role_not_allowed: "Your role does not allow sending posts back.",
  post_not_found: NOT_FOUND,
  post_not_pending_approval: "This post is not waiting for approval any more. Reload the page.",
  stale_version: REVIEW_STALE,
  reason_required: { message: "Say what should change so the author can fix it", field: "reason" },
  reason_too_long: { message: "The reason is too long", field: "reason" },
};

type CleanVariant = ReturnType<typeof cleanVariants>[number];
type DraftMedia = { assetId: string; altText: string | null; variantAccountId: string | null };

function toRpcPayload(
  draft: { title: string | null; content: string; linkUrl: string | null; campaignLabel: string | null },
  variants: readonly CleanVariant[],
  media: readonly DraftMedia[],
  extra: { source?: string; aiGenerationId?: string } = {},
): Json {
  return {
    title: draft.title,
    content: draft.content,
    link_url: draft.linkUrl,
    campaign_label: draft.campaignLabel,
    source: extra.source ?? "manual",
    ai_generation_id: extra.aiGenerationId ?? null,
    variants: variants.map((variant) => ({
      social_account_id: variant.accountId,
      content: variant.content,
      platform_options: variant.platformOptions,
    })),
    media: assignMediaPositions(media).map((item) => ({
      media_asset_id: item.assetId,
      position: item.position,
      alt_text: item.altText,
      variant_social_account_id: item.variantAccountId,
    })),
  };
}

/**
 * Creates a draft with its variants and media in one transaction (database function
 * `create_post_with_variants`). The new post is always a draft.
 */
export async function createPostAction(input: CreatePostInput): Promise<ActionResult<{ postId: string }>> {
  const auth = await authorizeAction<{ postId: string }>(workspaceSlugOf(input), "posts.create");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<{ postId: string }>(ctx);
  if (limited) return limited;

  const parsed = createPostSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const draft = parsed.data;

  let accounts;
  try {
    accounts = await fetchPublishTargets(ctx, { accountIds: draft.variants.map((variant) => variant.accountId) });
  } catch {
    return fail("INTERNAL", "Something went wrong on our side. Try again in a moment.");
  }
  if (accounts.length !== draft.variants.length) {
    return fail("VALIDATION", CREATE_REASONS.variant_account_unknown as string);
  }

  const { data: postId, error } = await ctx.supabase.rpc("create_post_with_variants", {
    p_workspace_id: ctx.workspace.id,
    p_payload: toRpcPayload(draft, cleanVariants(draft.variants, accounts), draft.media, {
      source: draft.source,
      aiGenerationId: draft.aiGenerationId,
    }),
  });
  if (error) return rpcErrorToResult(error, CREATE_REASONS);
  if (typeof postId !== "string" || postId.length === 0) {
    return internalFailure("create_post_with_variants returned no id", {});
  }

  await logActivity(
    ctx,
    "post.created",
    { type: "post", id: postId },
    { title: draft.title, accounts: draft.variants.length, media: draft.media.length, source: draft.source },
  );
  revalidatePost(ctx);
  return ok({ postId });
}

/**
 * Saves the editor's state over an existing post: base fields, variants and media, in one
 * transaction (database function `update_post_with_variants`). A save either lands as a
 * whole or changes nothing.
 *
 * - Allowed while the post is a draft, pending approval, approved or scheduled. Contributors
 *   edit only their own posts, and only while draft or pending approval. The function
 *   enforces the same rules again.
 * - `expectedUpdatedAt` protects against overwriting someone else's change (`CONFLICT`); the
 *   function compares it with the row it has locked.
 * - `autosave` marks a background save: same checks, but the audit entry is written only
 *   when the post was not changed in the last five minutes, so a typing session is one entry.
 * - A scheduled post must still pass validation, and its accounts cannot change.
 */
export async function updatePostAction(input: UpdatePostInput): Promise<ActionResult<SavedPostDto>> {
  const auth = await authorizeAction<SavedPostDto>(workspaceSlugOf(input), "posts.edit_own");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<SavedPostDto>(ctx);
  if (limited) return limited;

  const parsed = updatePostSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const draft = parsed.data;

  const { post, error: findError } = await loadPostRow(ctx, draft.postId);
  if (findError) return internalFailure("Post lookup failed", findError);
  if (!post) return fail("NOT_FOUND", NOT_FOUND);

  if (!canEditPostNow(ctx.role, { status: post.status, isOwn: isOwn(ctx, post) })) {
    if (!can(ctx.role, "posts.edit_any") && !isOwn(ctx, post)) {
      return fail("FORBIDDEN", "With your role you can edit only the posts you wrote.");
    }
    if (!can(ctx.role, "posts.edit_any")) {
      return fail("FORBIDDEN", "This post has been approved and can no longer be edited with your role.");
    }
    return fail("CONFLICT", "This post is being published or is already published, so it can no longer be edited.");
  }
  if (draft.expectedUpdatedAt && draft.expectedUpdatedAt !== post.updatedAt) {
    return fail("CONFLICT", STALE_VERSION);
  }

  let accounts;
  try {
    accounts = await fetchPublishTargets(ctx, {
      includeDisconnected: true,
      accountIds: draft.variants.map((variant) => variant.accountId),
    });
  } catch {
    return fail("INTERNAL", "Something went wrong on our side. Try again in a moment.");
  }
  if (accounts.length !== draft.variants.length) {
    return fail("VALIDATION", CREATE_REASONS.variant_account_unknown as string);
  }

  if (post.status === "scheduled") {
    const { data: current, error: variantsError } = await ctx.supabase
      .from("post_variants")
      .select("social_account_id")
      .eq("workspace_id", ctx.workspace.id)
      .eq("post_id", post.id);
    if (variantsError) return internalFailure("Post variants lookup failed", variantsError);
    const before = current.map((row) => row.social_account_id).sort().join(",");
    const after = draft.variants.map((variant) => variant.accountId).sort().join(",");
    if (before !== after) {
      return fail("CONFLICT", SCHEDULED_ACCOUNTS_LOCKED);
    }

    let validation: PostValidationDto;
    try {
      validation = await validateDraft(ctx, draft);
    } catch {
      return fail("INTERNAL", "The post could not be checked. Try again in a moment.");
    }
    if (validation.hasErrors) {
      const platforms = platformsWithErrors(validation).join(", ");
      return fail(
        "VALIDATION",
        `A scheduled post must stay valid${platforms ? ` for ${platforms}` : ""}. Fix the errors in the list, then save again.`,
      );
    }
  }

  // `post.id` was read above with the workspace of the verified membership. The function
  // locks the row, checks the version and writes post, variants and media together.
  const { data: updatedAt, error: updateError } = await ctx.supabase.rpc("update_post_with_variants", {
    p_post_id: post.id,
    p_payload: toRpcPayload(draft, cleanVariants(draft.variants, accounts), draft.media),
    ...(draft.expectedUpdatedAt ? { p_expected_updated_at: draft.expectedUpdatedAt } : {}),
  });
  if (updateError) return rpcErrorToResult(updateError, UPDATE_REASONS);
  if (typeof updatedAt !== "string" || updatedAt.length === 0) {
    return internalFailure("update_post_with_variants returned no version", {});
  }

  const quiet = draft.autosave && Date.now() - new Date(post.updatedAt).getTime() < AUTOSAVE_AUDIT_QUIET_MS;
  if (!quiet) {
    await logActivity(
      ctx,
      "post.edited",
      { type: "post", id: post.id },
      { status: post.status, accounts: draft.variants.length, media: draft.media.length, autosave: draft.autosave },
    );
  }
  if (!draft.autosave) revalidatePost(ctx, post.id);

  return ok({ postId: post.id, status: post.status, updatedAt });
}

/**
 * Soft-deletes a post. A scheduled post has its pending jobs cancelled first. Refused while
 * the post is being published. Nothing is deleted from the social platforms.
 */
export async function deletePostAction(input: PostIdInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "posts.edit_own");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<void>(ctx);
  if (limited) return limited;

  const parsed = postIdSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { post, error: findError } = await loadPostRow(ctx, parsed.data.postId);
  if (findError) return internalFailure("Post lookup failed", findError);
  if (!post) return fail("NOT_FOUND", NOT_FOUND);

  if (!canDeletePostNow(ctx.role, { status: post.status, isOwn: isOwn(ctx, post) })) {
    if (post.status === "publishing") {
      return fail("CONFLICT", "This post is being published right now. Try again when it has finished.");
    }
    if (!isOwn(ctx, post)) return fail("FORBIDDEN", "With your role you can delete only the posts you wrote.");
    return fail("FORBIDDEN", "With your role you can delete only your own drafts.");
  }

  if (post.status === "scheduled") {
    const { error: cancelError } = await ctx.supabase.rpc("cancel_scheduled_post", { p_post_id: post.id });
    // "nothing_to_cancel" is fine: there was no pending job left to stop.
    if (cancelError && cancelError.details !== "nothing_to_cancel") {
      return rpcErrorToResult(cancelError, {
        job_processing: "This post is being published right now. Try again when it has finished.",
        role_not_allowed: "Your role does not allow cancelling a scheduled post.",
      });
    }
  }

  const { data: deleted, error } = await ctx.supabase
    .from("posts")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", post.id)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .select("id")
    .maybeSingle();
  if (error) return internalFailure("Post could not be deleted", error);
  if (!deleted) return fail("CONFLICT", "The post could not be deleted. Reload and try again.");

  await logActivity(ctx, "post.deleted", { type: "post", id: post.id }, { title: post.title, status: post.status });
  revalidatePost(ctx, post.id);
  return ok();
}

/** Copies a post into a new draft of the caller. Variants of disconnected accounts are left out. */
export async function duplicatePostAction(input: PostIdInput): Promise<ActionResult<{ postId: string }>> {
  const auth = await authorizeAction<{ postId: string }>(workspaceSlugOf(input), "posts.create");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<{ postId: string }>(ctx);
  if (limited) return limited;

  const parsed = postIdSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  let source;
  try {
    source = await fetchPost(ctx, parsed.data.postId, new Map(), { withPreviewUrls: false });
  } catch {
    return fail("INTERNAL", "Something went wrong on our side. Try again in a moment.");
  }
  if (!source) return fail("NOT_FOUND", NOT_FOUND);

  const usable = source.variants.filter((variant) => variant.account && variant.account.status !== "disconnected");
  const accounts = usable.flatMap((variant) => (variant.account ? [variant.account] : []));
  const usableIds = new Set(usable.map((variant) => variant.accountId));
  const title = source.title ? `Copy of ${source.title}`.slice(0, 200) : null;

  const { data: postId, error } = await ctx.supabase.rpc("create_post_with_variants", {
    p_workspace_id: ctx.workspace.id,
    p_payload: toRpcPayload(
      { title, content: source.content, linkUrl: source.linkUrl, campaignLabel: source.campaignLabel },
      cleanVariants(
        usable.map((variant) => ({
          accountId: variant.accountId,
          content: variant.content,
          platformOptions: variant.platformOptions,
        })),
        accounts,
      ),
      source.media
        .filter((item) => item.variantAccountId === null || usableIds.has(item.variantAccountId))
        .map((item) => ({ assetId: item.assetId, altText: item.altText, variantAccountId: item.variantAccountId })),
    ),
  });
  if (error) return rpcErrorToResult(error, CREATE_REASONS);
  if (typeof postId !== "string" || postId.length === 0) {
    return internalFailure("create_post_with_variants returned no id", {});
  }

  await logActivity(ctx, "post.duplicated", { type: "post", id: postId }, { source_post_id: source.id, title });
  revalidatePost(ctx);
  return ok({ postId });
}

/**
 * Sends a draft to the approvers. The stored post must pass validation for every account,
 * so an approver never receives a post that cannot be published.
 */
export async function submitForApprovalAction(input: PostIdInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "posts.submit_for_approval");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<void>(ctx);
  if (limited) return limited;

  const parsed = postIdSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { post, error: findError } = await loadPostRow(ctx, parsed.data.postId);
  if (findError) return internalFailure("Post lookup failed", findError);
  if (!post) return fail("NOT_FOUND", NOT_FOUND);

  if (!canSubmitPostNow(ctx.role, { status: post.status, isOwn: isOwn(ctx, post) })) {
    if (post.status !== "draft") {
      return fail("CONFLICT", "Only a draft can be submitted for approval. Reload the page to see its current status.");
    }
    return fail("FORBIDDEN", "With your role you can submit only the posts you wrote.");
  }

  let validation: PostValidationDto | null;
  try {
    validation = await validateStoredPost(ctx, post.id);
  } catch {
    return fail("INTERNAL", "The post could not be checked. Try again in a moment.");
  }
  if (!validation) return fail("NOT_FOUND", NOT_FOUND);
  if (validation.hasErrors) {
    const platforms = platformsWithErrors(validation).join(", ");
    return fail(
      "VALIDATION",
      platforms
        ? `This post cannot be submitted yet: fix the errors for ${platforms} first.`
        : (validation.postIssues[0]?.message ?? "This post cannot be submitted yet. Fix the errors first."),
    );
  }

  const { data: updated, error } = await ctx.supabase
    .from("posts")
    .update({ status: "pending_approval" })
    .eq("id", post.id)
    .eq("workspace_id", ctx.workspace.id)
    .eq("status", "draft")
    .is("deleted_at", null)
    .select("id")
    .maybeSingle();
  if (error) return internalFailure("Post could not be submitted", error);
  if (!updated) return fail("CONFLICT", "This post is no longer a draft. Reload the page to see its current status.");

  // Approvers: active members whose role holds `posts.approve`.
  const { data: approvers, error: approversError } = await ctx.supabase
    .from("workspace_members")
    .select("user_id")
    .eq("workspace_id", ctx.workspace.id)
    .eq("status", "active")
    .in("role", ["owner", "admin", "editor"]);
  if (approversError) {
    logger.warn("Approvers could not be read for a notification", { code: approversError.code });
  } else {
    await notify(
      approvers.map((member) => member.user_id).filter((userId) => userId !== ctx.user.id),
      {
        workspaceId: ctx.workspace.id,
        type: "post.approval_requested",
        title: `${postLabel(post)} is waiting for your approval`,
        entityType: "post",
        entityId: post.id,
        actionUrl: routes.workspace(ctx.workspace.slug).post(post.id),
      },
    );
  }

  await logActivity(ctx, "post.submitted", { type: "post", id: post.id }, { title: post.title });
  revalidatePost(ctx, post.id);
  return ok();
}

/**
 * Approves a post that is waiting for approval and tells its author (database function
 * `approve_post`). `expectedUpdatedAt` is the version the reviewer saw: a post that changed
 * since then is not approved (`CONFLICT`).
 */
export async function approvePostAction(input: ApprovePostInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "posts.approve");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<void>(ctx);
  if (limited) return limited;

  const parsed = approvePostSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { post, error: findError } = await loadPostRow(ctx, parsed.data.postId);
  if (findError) return internalFailure("Post lookup failed", findError);
  if (!post) return fail("NOT_FOUND", NOT_FOUND);
  if (!canApprovePostNow(ctx.role, post)) {
    return fail("CONFLICT", "This post is not waiting for approval. Reload the page to see its current status.");
  }

  // `post.id` was read above with the workspace of the verified membership. The function
  // locks the row, compares the version, sets who approved and when, and writes the audit entry.
  const { error } = await ctx.supabase.rpc("approve_post", {
    p_post_id: post.id,
    p_expected_updated_at: parsed.data.expectedUpdatedAt,
  });
  if (error) return rpcErrorToResult(error, APPROVE_REASONS);

  if (post.authorId && post.authorId !== ctx.user.id) {
    await notify([post.authorId], {
      workspaceId: ctx.workspace.id,
      type: "post.approved",
      severity: "success",
      title: `${postLabel(post)} was approved`,
      entityType: "post",
      entityId: post.id,
      actionUrl: routes.workspace(ctx.workspace.slug).post(post.id),
    });
  }

  revalidatePost(ctx, post.id);
  return ok();
}

/**
 * Sends a post back to its author as a draft, with the reason (database function
 * `reject_post`). The reason is stored on the post until it is submitted again, and is
 * shown on the post page to the author and to approvers.
 */
export async function rejectPostAction(input: RejectPostInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "posts.approve");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<void>(ctx);
  if (limited) return limited;

  const parsed = rejectPostSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { post, error: findError } = await loadPostRow(ctx, parsed.data.postId);
  if (findError) return internalFailure("Post lookup failed", findError);
  if (!post) return fail("NOT_FOUND", NOT_FOUND);
  if (!canApprovePostNow(ctx.role, post)) {
    return fail("CONFLICT", "This post is not waiting for approval. Reload the page to see its current status.");
  }

  // `post.id` was read above with the workspace of the verified membership.
  const { error } = await ctx.supabase.rpc("reject_post", {
    p_post_id: post.id,
    p_reason: parsed.data.reason,
    p_expected_updated_at: parsed.data.expectedUpdatedAt,
  });
  if (error) return rpcErrorToResult(error, REJECT_REASONS);

  if (post.authorId && post.authorId !== ctx.user.id) {
    await notify([post.authorId], {
      workspaceId: ctx.workspace.id,
      type: "post.rejected",
      severity: "warning",
      title: `${postLabel(post)} was sent back for changes`,
      body: parsed.data.reason,
      entityType: "post",
      entityId: post.id,
      actionUrl: routes.workspace(ctx.workspace.slug).postEdit(post.id),
    });
  }

  revalidatePost(ctx, post.id);
  return ok();
}

/**
 * Runs every selected account's platform rules over what is in the editor (saved or not) and
 * returns the issues per account. Read-only: nothing is stored, nothing is audited, and it is
 * not rate limited because the composer calls it while the user types (debounced).
 */
export async function validatePostAction(input: ValidatePostInput): Promise<ActionResult<PostValidationDto>> {
  const auth = await authorizeAction<PostValidationDto>(workspaceSlugOf(input), "posts.create");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = validatePostSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  try {
    return ok(await validateDraft(ctx, parsed.data));
  } catch {
    return fail("INTERNAL", "The post could not be checked. Try again in a moment.");
  }
}
