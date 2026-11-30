import type { PlatformId } from "@/config/platforms";
import type { PostStatus, VariantStatus } from "@/features/posts/types";

/** Types of the scheduler: calendar, publishing attempts and publisher health. Pure and client-safe. */

export const JOB_STATUSES = [
  "pending",
  "processing",
  "retry_wait",
  "completed",
  "failed",
  "cancelled",
  "needs_verification",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const ATTEMPT_STATUSES = [
  "started",
  "succeeded",
  "continued",
  "failed_retryable",
  "failed_permanent",
  "unknown",
] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

export const ATTEMPT_TRIGGERS = ["cron", "publish_now", "manual_retry"] as const;
export type AttemptTrigger = (typeof ATTEMPT_TRIGGERS)[number];

/** Realtime: private channel of a workspace's post status changes (ids and status only). */
export function postsChannelName(workspaceId: string): string {
  return `workspace:${workspaceId}:posts`;
}
export const POST_STATUS_CHANGED_EVENT = "post.status_changed";
export const VARIANT_STATUS_CHANGED_EVENT = "variant.status_changed";

// --- Scheduling ---------------------------------------------------------------------------

/** What a schedule or reschedule action answers with, for the confirmation line. */
export type ScheduledDto = {
  postId: string;
  /** UTC instant (ISO). */
  scheduledAt: string;
  timezone: string;
  /** Exact offset at that instant, for example `UTC-04:00`. */
  offsetLabel: string;
  /** True when the local time happens twice (clocks go back); the FIRST occurrence was used. */
  ambiguous: boolean;
  /** `Nov 2, 2025, 1:30 AM (America/New_York, UTC-04:00)`. */
  confirmation: string;
};

// --- Calendar -----------------------------------------------------------------------------

export const CALENDAR_VIEWS = ["month", "week", "list"] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];

/** Post statuses the calendar can show (everything that has a time). */
export const CALENDAR_STATUSES = [
  "scheduled",
  "publishing",
  "published",
  "partially_published",
  "failed",
  "pending_approval",
  "approved",
] as const satisfies readonly PostStatus[];
export type CalendarStatus = (typeof CALENDAR_STATUSES)[number];

export type CalendarTargetDto = {
  variantId: string;
  accountId: string;
  platform: PlatformId;
  /** Null when the account row can no longer be read. */
  accountName: string | null;
  status: VariantStatus;
};

export type CalendarPostDto = {
  id: string;
  title: string | null;
  /** First part of the text. Untrusted: render as text only. */
  excerpt: string;
  status: PostStatus;
  /** The instant the post sits at on the calendar: planned time, or the time it was published. */
  at: string;
  /** `YYYY-MM-DD` of `at` in the workspace time zone. */
  localDate: string;
  /** `HH:mm` of `at` in the workspace time zone. */
  localTime: string;
  scheduledAt: string | null;
  publishedAt: string | null;
  targets: CalendarTargetDto[];
  /** True while every job of the post is still waiting untouched: it can be moved or cancelled. */
  canReschedule: boolean;
};

export type CalendarRange = {
  view: CalendarView;
  /** Any day inside the shown period, `YYYY-MM-DD` in the workspace zone. */
  anchor: string;
  /** First and last day shown (inclusive), `YYYY-MM-DD`. */
  firstDay: string;
  lastDay: string;
  /** UTC bounds: `fromUtc` inclusive, `toUtc` exclusive. */
  fromUtc: string;
  toUtc: string;
  /** Every day shown, in order. */
  days: string[];
};

export type CalendarFilters = {
  accountIds?: readonly string[];
  statuses?: readonly CalendarStatus[];
};

export type CalendarDataDto = {
  posts: CalendarPostDto[];
  /** True when the period holds more posts than one page shows; the list is cut. */
  truncated: boolean;
};

// --- Attempt history -----------------------------------------------------------------------

export type PublishingAttemptDto = {
  id: string;
  jobId: string;
  variantId: string;
  attemptNumber: number;
  trigger: AttemptTrigger;
  status: AttemptStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  httpStatus: number | null;
  errorCategory: string | null;
  /** The platform's own code. Shown as a reference, never as the explanation. */
  errorCode: string | null;
  /** Sanitised by the adapters; still untrusted text. */
  errorMessage: string | null;
};

export type VariantPublishingDto = {
  variantId: string;
  accountId: string;
  platform: PlatformId;
  accountName: string | null;
  status: VariantStatus;
  /** The newest job of the variant, or null when it was never scheduled. */
  job: {
    id: string;
    status: JobStatus;
    scheduledAt: string;
    nextAttemptAt: string;
    attemptCount: number;
    maxAttempts: number;
    lastErrorCategory: string | null;
    lastErrorMessage: string | null;
  } | null;
  /** Newest first. */
  attempts: PublishingAttemptDto[];
};

// --- Publisher health ----------------------------------------------------------------------

export type PublisherHealthDto = {
  /** Jobs of this workspace whose time has come and that still wait. */
  dueNow: number;
  /** Jobs waiting for a later time or a retry. */
  waiting: number;
  /** Jobs marked "processing" whose lock has expired: a worker stopped half-way. */
  stuck: number;
  needsVerification: number;
  failedLast24h: number;
  /** Last run of the publisher (shared by all workspaces). Null when it never ran. */
  lastRun: {
    status: "running" | "succeeded" | "failed";
    startedAt: string;
    finishedAt: string | null;
    lastSucceededAt: string | null;
  } | null;
  /** True when no run succeeded in the last 5 minutes. */
  stale: boolean;
  checkedAt: string;
};
