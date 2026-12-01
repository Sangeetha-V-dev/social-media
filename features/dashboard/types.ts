import type { PlatformId } from "@/config/platforms";

/**
 * Counts from the `dashboard_summary` database function. A value is `null` when the
 * function did not return it (or returned something that is not a count): the UI shows
 * "—" for it, never 0.
 */
export type DashboardSummaryDto = {
  postsDraft: number | null;
  postsPendingApproval: number | null;
  postsScheduled: number | null;
  postsPublished30d: number | null;
  /** Posts in `failed` or `partially_published`. */
  postsFailed: number | null;
  variantsNeedingVerification: number | null;
  /** ISO timestamp of the next publishing job, or null when nothing is queued. */
  nextScheduledAt: string | null;
  accountsConnected: number | null;
  accountsNeedingAttention: number | null;
  commentsNew: number | null;
  conversationsOpen: number | null;
  conversationsUnread: number | null;
  aiRepliesPendingApproval: number | null;
  notificationsUnread: number | null;
};

/** Average account engagement rate over a period, from stored analytics snapshots. */
export type EngagementSummaryDto = {
  /** Ratio (0.042 = 4.2%). Null when no account reported an engagement rate in the period. */
  averageRate: number | null;
  /** Days in the period with at least one reported rate. */
  daysReporting: number;
  periodDays: number;
};

export type UpcomingPostDto = {
  /** Id of the publishing job (one per post and account). */
  id: string;
  postId: string;
  /** Title, or the start of the text. Untrusted plain text. Null when the post is not readable. */
  label: string | null;
  /** ISO timestamp. */
  scheduledAt: string;
  /** True while the job waits for another attempt after a failed one. */
  retrying: boolean;
  account: {
    platform: PlatformId | null;
    name: string;
  } | null;
};

export const ACCOUNT_HEALTH_STATUSES = ["active", "expiring_soon", "needs_reauth", "error"] as const;
export type AccountHealthStatus = (typeof ACCOUNT_HEALTH_STATUSES)[number];

export type AccountHealthDto = {
  id: string;
  platform: PlatformId | null;
  /** Page or profile name as the platform returned it. Untrusted plain text. */
  displayName: string;
  username: string | null;
  status: AccountHealthStatus;
  /** ISO timestamp, or null when the token does not expire or the date is unknown. */
  tokenExpiresAt: string | null;
  /** ISO timestamp of the last successful sync, or null when it never ran. */
  lastSyncedAt: string | null;
};

export type FailedPostDto = {
  id: string;
  /** Title, or the start of the text. Untrusted plain text. */
  label: string;
  status: "failed" | "partially_published";
  /** ISO timestamp of the last change. */
  updatedAt: string;
};

/** One stat card: a measured number, or `null` with the reason it is missing. */
export type StatCardModel = {
  value: number | null;
  /** Shown under "—" when `value` is null. */
  missingReason: string | null;
};
