"use server";

import { revalidatePath } from "next/cache";

import { assertWithinLimit } from "@/features/billing/limits";
import { loadPostRow, validateStoredPost, type PostRow } from "@/features/posts/post-store";
import type { PostValidationDto } from "@/features/posts/types";
import { platformsWithErrors } from "@/features/posts/validation";
import {
  internalFailure,
  rpcErrorToResult,
  validationFailure,
  workspaceSlugOf,
  type RpcReasonMessage,
} from "@/features/workspaces/action-helpers";
import { SCHEDULING_LIMITS } from "@/config/limits";
import { logActivity } from "@/lib/audit/log";
import { routes } from "@/lib/constants/routes";
import { authorizeAction, type WorkspaceContext } from "@/lib/dal/workspace";
import { rateLimit } from "@/lib/security/rate-limit";
import { fail, ok, type ActionResult } from "@/lib/utils/result";
import { formatWithZone, TimeZoneError, zonedDateTimeToUtc } from "@/lib/utils/timezone";

import {
  postActionSchema,
  resolveVerificationSchema,
  schedulePostSchema,
  splitLocalDateTime,
  variantActionSchema,
  type PostActionInput,
  type ResolveVerificationInput,
  type SchedulePostInput,
  type VariantActionInput,
} from "./schemas";
import type { ScheduledDto } from "./types";
import { schedulePublishRun } from "./worker";

/**
 * Scheduling and publishing Server Actions (docs/API_DOCUMENTATION.md 4.6). Every one is a
 * public endpoint: session → membership → permission → rate limit → Zod → work → audit log.
 *
 * - The browser sends a wall-clock time and a zone; the UTC instant is computed HERE.
 * - State changes only through the database functions (`schedule_post`, …), called with the
 *   caller's session, so the database checks the role again.
 * - Ids from the browser are first read together with the workspace id of the verified
 *   membership; an id of another workspace is "not found".
 * - Nothing here talks to a platform. "Publish now" and "Retry" queue the job and start the
 *   one publisher (`features/scheduler/worker.ts`) after the response.
 */

type Failure<T> = Extract<ActionResult<T>, { ok: false }>;

const NOT_FOUND = "This post does not exist or you do not have access to it.";
const APPROVAL_REQUIRED =
  "This workspace requires approval before a post is scheduled or published. Submit the post for approval first.";

const SCHEDULE_REASONS: Record<string, RpcReasonMessage> = {
  post_not_found: NOT_FOUND,
  role_not_allowed: "Your role does not allow scheduling or publishing posts. Submit the post for approval instead.",
  post_not_schedulable: "This post is already scheduled, being published or published. Reload the page to see its status.",
  scheduled_at_in_past: { message: "That time has already passed. Choose a later time.", field: "localDateTime" },
  timezone_unknown: { message: "Unknown time zone", field: "timezone" },
  no_variants_to_schedule: "Select at least one account for this post before scheduling it.",
  account_not_ready: "One of the accounts of this post needs to be reconnected first. Open Accounts to reconnect it.",
  max_scheduled_posts_per_month:
    "This workspace has reached the number of scheduled posts its plan allows this month. Upgrade the plan to schedule more.",
  no_pending_jobs: "This post is already being published or has been tried, so it can no longer be moved.",
  job_processing: "This post is being published right now. Try again when it has finished.",
  nothing_to_cancel: "This post has no waiting schedule to cancel. Reload the page to see its status.",
  variant_not_found: NOT_FOUND,
  variant_not_failed: "Only a failed target can be retried. Reload the page to see its status.",
  post_deleted: "This post was deleted.",
  variant_not_awaiting_verification: "This target is not waiting to be checked any more. Reload the page.",
  resolution_unknown: "Choose “Mark as published” or “Retry”.",
};

async function checkWriteRate<T>(ctx: WorkspaceContext): Promise<Failure<T> | null> {
  const limit = await rateLimit("postWrite", ctx.user.id);
  if (limit.allowed) return null;
  return fail<T>("RATE_LIMITED", "You are making changes too quickly. Wait a moment and try again.", {
    retryAfterSeconds: limit.retryAfterSeconds,
  }) as Failure<T>;
}

function revalidateScheduling(ctx: WorkspaceContext, postId: string) {
  const workspaceRoutes = routes.workspace(ctx.workspace.slug);
  revalidatePath(workspaceRoutes.posts());
  revalidatePath(workspaceRoutes.post(postId));
  revalidatePath(workspaceRoutes.calendar());
}

type ResolvedTime = { instant: Date; dto: Omit<ScheduledDto, "postId"> };

/**
 * Wall-clock time + zone → UTC instant, on the server.
 * - a local time skipped by a clock change is refused with the reason;
 * - a local time that happens twice uses the FIRST occurrence and says so (`ambiguous`, exact offset);
 * - the past and anything sooner than the minimum lead time are refused.
 */
function resolveScheduleTime<T>(localDateTime: string, timezone: string, now: Date): ResolvedTime | Failure<T> {
  const { date, time } = splitLocalDateTime(localDateTime);
  let zoned;
  try {
    zoned = zonedDateTimeToUtc(date, time, timezone);
  } catch (error) {
    const message =
      error instanceof TimeZoneError && error.code === "NONEXISTENT_LOCAL_TIME"
        ? error.message
        : error instanceof TimeZoneError && error.code === "INVALID_TIME_ZONE"
          ? "Unknown time zone"
          : "That date or time does not exist. Choose another one.";
    const field = error instanceof TimeZoneError && error.code === "INVALID_TIME_ZONE" ? "timezone" : "localDateTime";
    return fail<T>("VALIDATION", message, { fieldErrors: { [field]: [message] } }) as Failure<T>;
  }

  const leadMs = zoned.instant.getTime() - now.getTime();
  if (leadMs < SCHEDULING_LIMITS.minLeadTimeSeconds * 1000) {
    const message =
      leadMs < 0
        ? "That time has already passed. Choose a later time."
        : `Choose a time at least ${SCHEDULING_LIMITS.minLeadTimeSeconds / 60} minutes from now, or use “Publish now”.`;
    return fail<T>("VALIDATION", message, { fieldErrors: { localDateTime: [message] } }) as Failure<T>;
  }

  return {
    instant: zoned.instant,
    dto: {
      scheduledAt: zoned.utc,
      timezone,
      offsetLabel: zoned.offsetLabel,
      ambiguous: zoned.ambiguous,
      confirmation: formatWithZone(zoned.instant, timezone),
    },
  };
}

/** The post must be a draft or approved; in a workspace that requires approval only approved. */
function checkSchedulable<T>(ctx: WorkspaceContext, post: PostRow): Failure<T> | null {
  if (post.status === "draft" && ctx.workspace.approvalRequired) {
    return fail<T>("FORBIDDEN", APPROVAL_REQUIRED) as Failure<T>;
  }
  if (post.status === "pending_approval") {
    return fail<T>("CONFLICT", "This post is waiting for approval. It can be scheduled once it is approved.") as Failure<T>;
  }
  if (post.status !== "draft" && post.status !== "approved") {
    return fail<T>("CONFLICT", SCHEDULE_REASONS.post_not_schedulable as string) as Failure<T>;
  }
  return null;
}

/** A post that would be refused by a platform is never queued. */
async function checkValid<T>(ctx: WorkspaceContext, postId: string): Promise<Failure<T> | null> {
  let validation: PostValidationDto | null;
  try {
    validation = await validateStoredPost(ctx, postId);
  } catch {
    return fail<T>("INTERNAL", "The post could not be checked. Try again in a moment.") as Failure<T>;
  }
  if (!validation) return fail<T>("NOT_FOUND", NOT_FOUND) as Failure<T>;
  if (!validation.hasErrors) return null;
  const platforms = platformsWithErrors(validation).join(", ");
  return fail<T>(
    "VALIDATION",
    platforms
      ? `This post cannot go out yet: fix the errors for ${platforms} first.`
      : (validation.postIssues[0]?.message ?? "This post cannot go out yet. Fix the errors first."),
  ) as Failure<T>;
}

/** Schedules a draft or approved post for a wall-clock time in a time zone. */
export async function schedulePostAction(input: SchedulePostInput): Promise<ActionResult<ScheduledDto>> {
  const auth = await authorizeAction<ScheduledDto>(workspaceSlugOf(input), "posts.schedule");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<ScheduledDto>(ctx);
  if (limited) return limited;

  const parsed = schedulePostSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { post, error: findError } = await loadPostRow(ctx, parsed.data.postId);
  if (findError) return internalFailure("Post lookup failed", findError);
  if (!post) return fail("NOT_FOUND", NOT_FOUND);

  const blocked = checkSchedulable<ScheduledDto>(ctx, post);
  if (blocked) return blocked;

  const time = resolveScheduleTime<ScheduledDto>(parsed.data.localDateTime, parsed.data.timezone, new Date());
  if ("ok" in time) return time;

  const invalid = await checkValid<ScheduledDto>(ctx, post.id);
  if (invalid) return invalid;

  const limit = await assertWithinLimit(ctx, "scheduled_posts");
  if (!limit.ok) return limit;

  // `post.id` was read above with the workspace of the verified membership.
  const { error } = await ctx.supabase.rpc("schedule_post", {
    p_post_id: post.id,
    p_scheduled_at: time.dto.scheduledAt,
    p_timezone: time.dto.timezone,
  });
  if (error) return rpcErrorToResult(error, SCHEDULE_REASONS);

  await logActivity(
    ctx,
    "post.scheduled",
    { type: "post", id: post.id },
    { title: post.title, scheduled_at: time.dto.scheduledAt, timezone: time.dto.timezone, utc_offset: time.dto.offsetLabel },
  );
  revalidateScheduling(ctx, post.id);
  return ok({ postId: post.id, ...time.dto });
}

/** Moves a scheduled post whose jobs are all still waiting untouched. */
export async function reschedulePostAction(input: SchedulePostInput): Promise<ActionResult<ScheduledDto>> {
  const auth = await authorizeAction<ScheduledDto>(workspaceSlugOf(input), "posts.schedule");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<ScheduledDto>(ctx);
  if (limited) return limited;

  const parsed = schedulePostSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { post, error: findError } = await loadPostRow(ctx, parsed.data.postId);
  if (findError) return internalFailure("Post lookup failed", findError);
  if (!post) return fail("NOT_FOUND", NOT_FOUND);
  if (post.status !== "scheduled") {
    return fail("CONFLICT", "Only a scheduled post can be moved. Reload the page to see its status.");
  }

  const time = resolveScheduleTime<ScheduledDto>(parsed.data.localDateTime, parsed.data.timezone, new Date());
  if ("ok" in time) return time;

  const { error } = await ctx.supabase.rpc("reschedule_post", {
    p_post_id: post.id,
    p_scheduled_at: time.dto.scheduledAt,
    p_timezone: time.dto.timezone,
  });
  if (error) return rpcErrorToResult(error, SCHEDULE_REASONS);

  await logActivity(
    ctx,
    "post.rescheduled",
    { type: "post", id: post.id },
    { title: post.title, scheduled_at: time.dto.scheduledAt, timezone: time.dto.timezone, utc_offset: time.dto.offsetLabel },
  );
  revalidateScheduling(ctx, post.id);
  return ok({ postId: post.id, ...time.dto });
}

/** Cancels the waiting jobs of a post; it becomes a draft again unless part of it is already out. */
export async function cancelScheduledPostAction(input: PostActionInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "posts.schedule");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<void>(ctx);
  if (limited) return limited;

  const parsed = postActionSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { post, error: findError } = await loadPostRow(ctx, parsed.data.postId);
  if (findError) return internalFailure("Post lookup failed", findError);
  if (!post) return fail("NOT_FOUND", NOT_FOUND);

  const { error } = await ctx.supabase.rpc("cancel_scheduled_post", { p_post_id: post.id });
  if (error) return rpcErrorToResult(error, SCHEDULE_REASONS);

  await logActivity(ctx, "post.schedule_cancelled", { type: "post", id: post.id }, { title: post.title, status: post.status });
  revalidateScheduling(ctx, post.id);
  return ok();
}

/**
 * Publishes now: the same path as scheduling, with the time "now", and then the publisher is
 * started for this post after the response. Answers before publishing has finished; the page
 * follows the status over Realtime.
 */
export async function publishNowAction(input: PostActionInput): Promise<ActionResult<{ postId: string }>> {
  const auth = await authorizeAction<{ postId: string }>(workspaceSlugOf(input), "posts.publish");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<{ postId: string }>(ctx);
  if (limited) return limited;

  const parsed = postActionSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { post, error: findError } = await loadPostRow(ctx, parsed.data.postId);
  if (findError) return internalFailure("Post lookup failed", findError);
  if (!post) return fail("NOT_FOUND", NOT_FOUND);

  const blocked = checkSchedulable<{ postId: string }>(ctx, post);
  if (blocked) return blocked;

  const invalid = await checkValid<{ postId: string }>(ctx, post.id);
  if (invalid) return invalid;

  const limit = await assertWithinLimit(ctx, "scheduled_posts");
  if (!limit.ok) return limit;

  const scheduledAt = new Date().toISOString();
  const { error } = await ctx.supabase.rpc("schedule_post", {
    p_post_id: post.id,
    p_scheduled_at: scheduledAt,
    p_timezone: ctx.workspace.timezone,
  });
  if (error) return rpcErrorToResult(error, SCHEDULE_REASONS);

  await logActivity(ctx, "post.publish_requested", { type: "post", id: post.id }, { title: post.title, requested_at: scheduledAt });
  // One publishing code path: the job is in the queue; the publisher takes it from there.
  schedulePublishRun({ kind: "publish_now", postId: post.id });
  revalidateScheduling(ctx, post.id);
  return ok({ postId: post.id });
}

type VariantRef = { id: string; postId: string };

/** The variant, only when it belongs to the caller's workspace. */
async function loadVariant(ctx: WorkspaceContext, variantId: string) {
  const { data, error } = await ctx.supabase
    .from("post_variants")
    .select("id, post_id")
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", variantId)
    .maybeSingle();
  const variant: VariantRef | null = data ? { id: data.id, postId: data.post_id } : null;
  return { variant, error };
}

/** "Retry" on a failed target: a new job with a new idempotency key, tried at once. */
export async function retryVariantAction(input: VariantActionInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "posts.publish");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<void>(ctx);
  if (limited) return limited;

  const parsed = variantActionSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { variant, error: findError } = await loadVariant(ctx, parsed.data.variantId);
  if (findError) return internalFailure("Post variant lookup failed", findError);
  if (!variant) return fail("NOT_FOUND", NOT_FOUND);

  const { data: jobId, error } = await ctx.supabase.rpc("retry_post_variant", { p_variant_id: variant.id });
  if (error) return rpcErrorToResult(error, SCHEDULE_REASONS);

  await logActivity(
    ctx,
    "post.publish_retried",
    { type: "post", id: variant.postId },
    { variant_id: variant.id, job_id: typeof jobId === "string" ? jobId : null },
  );
  schedulePublishRun({ kind: "manual_retry", variantIds: [variant.id] });
  revalidateScheduling(ctx, variant.postId);
  return ok();
}

/**
 * Settles a target whose outcome is unknown, after a person looked at the account:
 * "published" records it as published (optionally with the link); "retry" publishes it again.
 */
export async function resolveVerificationAction(input: ResolveVerificationInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "posts.publish");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<void>(ctx);
  if (limited) return limited;

  const parsed = resolveVerificationSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const { resolution } = parsed.data;
  const externalPostUrl = resolution === "published" && parsed.data.externalPostUrl ? parsed.data.externalPostUrl : null;

  const { variant, error: findError } = await loadVariant(ctx, parsed.data.variantId);
  if (findError) return internalFailure("Post variant lookup failed", findError);
  if (!variant) return fail("NOT_FOUND", NOT_FOUND);

  const { error } = await ctx.supabase.rpc("resolve_variant_verification", {
    p_variant_id: variant.id,
    p_resolution: resolution,
    ...(externalPostUrl ? { p_external_post_url: externalPostUrl } : {}),
  });
  if (error) return rpcErrorToResult(error, SCHEDULE_REASONS);

  await logActivity(
    ctx,
    resolution === "published" ? "post.marked_published" : "post.verification_retried",
    { type: "post", id: variant.postId },
    { variant_id: variant.id, manual: true, has_link: externalPostUrl !== null },
  );
  if (resolution === "retry") schedulePublishRun({ kind: "manual_retry", variantIds: [variant.id] });
  revalidateScheduling(ctx, variant.postId);
  return ok();
}
