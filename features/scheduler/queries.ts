import "server-only";

import { isPlatformId } from "@/config/platforms";
import { fetchPublishTargets } from "@/features/posts/queries";
import { POST_STATUSES, VARIANT_STATUSES, type PostStatus, type VariantStatus } from "@/features/posts/types";
import { can } from "@/lib/dal/permissions";
import { requireWorkspace, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { utcToZonedDateTime } from "@/lib/utils/timezone";

import { MAX_RANGE_DAYS } from "./calendar-range";
import {
  ATTEMPT_STATUSES,
  ATTEMPT_TRIGGERS,
  CALENDAR_STATUSES,
  JOB_STATUSES,
  type AttemptStatus,
  type AttemptTrigger,
  type CalendarDataDto,
  type CalendarFilters,
  type CalendarPostDto,
  type CalendarRange,
  type CalendarTargetDto,
  type JobStatus,
  type PublisherHealthDto,
  type PublishingAttemptDto,
  type VariantPublishingDto,
} from "./types";

/**
 * Reads of the scheduler. Every query runs with the caller's session (Row Level Security
 * applies) and still filters by the workspace id of the verified membership.
 */

type SchedulerContext = Pick<WorkspaceContext, "supabase" | "workspace" | "user">;

/** The calendar shows at most this many posts of one period. */
export const CALENDAR_POST_LIMIT = 300;
const EXCERPT_LENGTH = 120;
const ATTEMPT_LIMIT = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
const PUBLISH_JOB_NAME = "publish-due-posts";
/** The publisher runs every minute; five minutes without a good run is worth showing. */
const STALE_AFTER_MS = 5 * 60 * 1000;

function failRead(event: string, error: { code?: string; message?: string }): never {
  logger.error(event, { code: error.code ?? null, reason: error.message ?? null });
  throw new Error(event);
}

function asPostStatus(value: string): PostStatus {
  return (POST_STATUSES as readonly string[]).includes(value) ? (value as PostStatus) : "draft";
}

function asVariantStatus(value: string): VariantStatus {
  return (VARIANT_STATUSES as readonly string[]).includes(value) ? (value as VariantStatus) : "pending";
}

function asJobStatus(value: string): JobStatus {
  return (JOB_STATUSES as readonly string[]).includes(value) ? (value as JobStatus) : "failed";
}

function asAttemptStatus(value: string): AttemptStatus {
  return (ATTEMPT_STATUSES as readonly string[]).includes(value) ? (value as AttemptStatus) : "unknown";
}

function asTrigger(value: string): AttemptTrigger {
  return (ATTEMPT_TRIGGERS as readonly string[]).includes(value) ? (value as AttemptTrigger) : "cron";
}

/** Posts planned inside a bounded period, oldest first, with their targets. */
export async function fetchCalendarPosts(
  ctx: SchedulerContext,
  range: Pick<CalendarRange, "fromUtc" | "toUtc">,
  filters: CalendarFilters = {},
): Promise<CalendarDataDto> {
  const from = new Date(range.fromUtc).getTime();
  const to = new Date(range.toUtc).getTime();
  // One extra day covers a period that contains a 25-hour day.
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > (MAX_RANGE_DAYS + 1) * DAY_MS) {
    throw new RangeError("The calendar period is not valid.");
  }

  const statuses = filters.statuses && filters.statuses.length > 0 ? filters.statuses : CALENDAR_STATUSES;
  const { data: posts, error } = await ctx.supabase
    .from("posts")
    .select("id, title, content, status, scheduled_at, published_at")
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .in("status", [...statuses])
    .gte("scheduled_at", range.fromUtc)
    .lt("scheduled_at", range.toUtc)
    .order("scheduled_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(CALENDAR_POST_LIMIT + 1);
  if (error) failRead("Calendar posts could not be read", error);

  const truncated = posts.length > CALENDAR_POST_LIMIT;
  const rows = posts.slice(0, CALENDAR_POST_LIMIT);
  if (rows.length === 0) return { posts: [], truncated: false };
  const postIds = rows.map((row) => row.id);

  const [variantsResult, jobsResult] = await Promise.all([
    ctx.supabase
      .from("post_variants")
      .select("id, post_id, social_account_id, platform, status, created_at")
      .eq("workspace_id", ctx.workspace.id)
      .in("post_id", postIds)
      .order("created_at", { ascending: true }),
    ctx.supabase
      .from("scheduled_posts")
      .select("post_id, status, attempt_count")
      .eq("workspace_id", ctx.workspace.id)
      .in("post_id", postIds)
      .in("status", ["pending", "processing", "retry_wait", "needs_verification"]),
  ]);
  if (variantsResult.error) failRead("Calendar targets could not be read", variantsResult.error);
  if (jobsResult.error) failRead("Calendar jobs could not be read", jobsResult.error);

  const accounts = await fetchPublishTargets(ctx, {
    includeDisconnected: true,
    accountIds: [...new Set(variantsResult.data.map((variant) => variant.social_account_id))],
  });
  const accountNames = new Map(accounts.map((account) => [account.accountId, account.displayName]));

  const targetsByPost = new Map<string, CalendarTargetDto[]>();
  for (const variant of variantsResult.data) {
    if (!isPlatformId(variant.platform)) continue;
    const list = targetsByPost.get(variant.post_id) ?? [];
    list.push({
      variantId: variant.id,
      accountId: variant.social_account_id,
      platform: variant.platform,
      accountName: accountNames.get(variant.social_account_id) ?? null,
      status: asVariantStatus(variant.status),
    });
    targetsByPost.set(variant.post_id, list);
  }

  const openJobs = new Map<string, { total: number; untouched: number }>();
  for (const job of jobsResult.data) {
    const entry = openJobs.get(job.post_id) ?? { total: 0, untouched: 0 };
    entry.total += 1;
    if (job.status === "pending" && job.attempt_count === 0) entry.untouched += 1;
    openJobs.set(job.post_id, entry);
  }

  const wanted = filters.accountIds && filters.accountIds.length > 0 ? new Set(filters.accountIds) : null;
  const result: CalendarPostDto[] = [];
  for (const row of rows) {
    // The query bounds `scheduled_at`, so it is set; the check keeps the types honest.
    if (!row.scheduled_at) continue;
    const targets = targetsByPost.get(row.id) ?? [];
    if (wanted && !targets.some((target) => wanted.has(target.accountId))) continue;
    const local = utcToZonedDateTime(new Date(row.scheduled_at), ctx.workspace.timezone);
    const status = asPostStatus(row.status);
    const jobs = openJobs.get(row.id);
    result.push({
      id: row.id,
      title: row.title,
      excerpt: row.content.length > EXCERPT_LENGTH ? `${row.content.slice(0, EXCERPT_LENGTH)}…` : row.content,
      status,
      at: row.scheduled_at,
      localDate: local.date,
      localTime: local.time,
      scheduledAt: row.scheduled_at,
      publishedAt: row.published_at,
      targets,
      canReschedule: status === "scheduled" && jobs !== undefined && jobs.total > 0 && jobs.untouched === jobs.total,
    });
  }
  return { posts: result, truncated };
}

/**
 * The posts of one calendar period (at most six weeks). Not-found page for non-members.
 * @param range from `getCalendarRange(view, anchor, workspace.timezone)`
 */
export async function listCalendarPosts(
  workspaceSlug: string,
  range: Pick<CalendarRange, "fromUtc" | "toUtc">,
  filters: CalendarFilters = {},
): Promise<CalendarDataDto> {
  const ctx = await requireWorkspace(workspaceSlug);
  return fetchCalendarPosts(ctx, range, filters);
}

/** Every target of a post with its newest job and its attempts, newest first. */
export async function fetchPublishingAttempts(ctx: SchedulerContext, postId: string): Promise<VariantPublishingDto[]> {
  const { data: variants, error } = await ctx.supabase
    .from("post_variants")
    .select("id, social_account_id, platform, status, created_at")
    .eq("workspace_id", ctx.workspace.id)
    .eq("post_id", postId)
    .order("created_at", { ascending: true });
  if (error) failRead("Post targets could not be read", error);
  if (variants.length === 0) return [];
  const variantIds = variants.map((variant) => variant.id);

  const [jobsResult, attemptsResult, accounts] = await Promise.all([
    ctx.supabase
      .from("scheduled_posts")
      .select(
        "id, post_variant_id, status, scheduled_at, next_attempt_at, attempt_count, max_attempts, last_error_category, last_error_message, created_at",
      )
      .eq("workspace_id", ctx.workspace.id)
      .eq("post_id", postId)
      .order("created_at", { ascending: false })
      .limit(ATTEMPT_LIMIT),
    ctx.supabase
      .from("publishing_attempts")
      .select(
        "id, scheduled_post_id, post_variant_id, attempt_number, trigger, status, started_at, finished_at, duration_ms, http_status, error_category, error_code, error_message",
      )
      .eq("workspace_id", ctx.workspace.id)
      .in("post_variant_id", variantIds)
      .order("started_at", { ascending: false })
      .limit(ATTEMPT_LIMIT),
    fetchPublishTargets(ctx, {
      includeDisconnected: true,
      accountIds: [...new Set(variants.map((variant) => variant.social_account_id))],
    }),
  ]);
  if (jobsResult.error) failRead("Publishing jobs could not be read", jobsResult.error);
  if (attemptsResult.error) failRead("Publishing attempts could not be read", attemptsResult.error);
  const accountNames = new Map(accounts.map((account) => [account.accountId, account.displayName]));

  const attemptsByVariant = new Map<string, PublishingAttemptDto[]>();
  for (const row of attemptsResult.data) {
    const list = attemptsByVariant.get(row.post_variant_id) ?? [];
    list.push({
      id: row.id,
      jobId: row.scheduled_post_id,
      variantId: row.post_variant_id,
      attemptNumber: row.attempt_number,
      trigger: asTrigger(row.trigger),
      status: asAttemptStatus(row.status),
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      durationMs: row.duration_ms,
      httpStatus: row.http_status,
      errorCategory: row.error_category,
      errorCode: row.error_code,
      errorMessage: row.error_message,
    });
    attemptsByVariant.set(row.post_variant_id, list);
  }

  const result: VariantPublishingDto[] = [];
  for (const variant of variants) {
    if (!isPlatformId(variant.platform)) continue;
    // Jobs are ordered newest first: the first one found is the current job of the variant.
    const job = jobsResult.data.find((row) => row.post_variant_id === variant.id);
    result.push({
      variantId: variant.id,
      accountId: variant.social_account_id,
      platform: variant.platform,
      accountName: accountNames.get(variant.social_account_id) ?? null,
      status: asVariantStatus(variant.status),
      job: job
        ? {
            id: job.id,
            status: asJobStatus(job.status),
            scheduledAt: job.scheduled_at,
            nextAttemptAt: job.next_attempt_at,
            attemptCount: job.attempt_count,
            maxAttempts: job.max_attempts,
            lastErrorCategory: job.last_error_category,
            lastErrorMessage: job.last_error_message,
          }
        : null,
      attempts: attemptsByVariant.get(variant.id) ?? [],
    });
  }
  return result;
}

/** Publishing history of a post, per target. Empty for a post of another workspace. */
export async function listPublishingAttempts(workspaceSlug: string, postId: string): Promise<VariantPublishingDto[]> {
  const ctx = await requireWorkspace(workspaceSlug);
  return fetchPublishingAttempts(ctx, postId);
}

/**
 * Queue depth, stuck jobs and the last publisher run, for owners and admins.
 * Null for every other role (the database function refuses them too).
 */
export async function getPublisherHealth(workspaceSlug: string): Promise<PublisherHealthDto | null> {
  const ctx = await requireWorkspace(workspaceSlug);
  if (!can(ctx.role, "workspace.update")) return null;

  const now = new Date();
  const nowIso = now.toISOString();
  const jobs = () =>
    ctx.supabase.from("scheduled_posts").select("id", { count: "exact", head: true }).eq("workspace_id", ctx.workspace.id);

  const [due, waiting, stuck, verification, failed, health] = await Promise.all([
    jobs().in("status", ["pending", "retry_wait"]).lte("next_attempt_at", nowIso),
    jobs().in("status", ["pending", "retry_wait"]).gt("next_attempt_at", nowIso),
    jobs().eq("status", "processing").lt("lock_expires_at", nowIso),
    jobs().eq("status", "needs_verification"),
    jobs().eq("status", "failed").gte("completed_at", new Date(now.getTime() - DAY_MS).toISOString()),
    ctx.supabase.rpc("get_job_health", { p_workspace_id: ctx.workspace.id }),
  ]);
  const countError = due.error ?? waiting.error ?? stuck.error ?? verification.error ?? failed.error;
  if (countError) failRead("Publisher queue could not be read", countError);
  if (health.error) failRead("Publisher health could not be read", health.error);

  const run = (health.data ?? []).find((row) => row.job_name === PUBLISH_JOB_NAME);
  const lastSucceededAt = run?.last_succeeded_at ?? null;
  const runStatus = run?.status === "running" || run?.status === "succeeded" || run?.status === "failed" ? run.status : null;

  return {
    dueNow: due.count ?? 0,
    waiting: waiting.count ?? 0,
    stuck: stuck.count ?? 0,
    needsVerification: verification.count ?? 0,
    failedLast24h: failed.count ?? 0,
    lastRun:
      run && runStatus
        ? { status: runStatus, startedAt: run.started_at, finishedAt: run.finished_at, lastSucceededAt }
        : null,
    stale: lastSucceededAt === null || now.getTime() - new Date(lastSucceededAt).getTime() > STALE_AFTER_MS,
    checkedAt: nowIso,
  };
}
