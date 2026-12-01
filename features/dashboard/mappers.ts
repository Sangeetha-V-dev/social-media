import { z } from "zod";

import type {
  DashboardSummaryDto,
  EngagementSummaryDto,
  StatCardModel,
} from "./types";

/**
 * Pure mappers of the dashboard. They turn what the database returns into typed values
 * and never fill a gap with a number: a value that is missing or malformed stays `null`.
 */

/** A count is a whole number that is not negative. Anything else is "not known". */
const countSchema = z
  .unknown()
  .optional()
  .transform((value) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null,
  );

const timestampSchema = z
  .unknown()
  .optional()
  .transform((value) =>
    typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null,
  );

/** Keys of the jsonb object built by `public.dashboard_summary`. Unknown keys are ignored. */
export const dashboardSummarySchema = z.object({
  posts_draft: countSchema,
  posts_pending_approval: countSchema,
  posts_scheduled: countSchema,
  posts_published_30d: countSchema,
  posts_failed: countSchema,
  variants_needing_verification: countSchema,
  next_scheduled_at: timestampSchema,
  accounts_connected: countSchema,
  accounts_needing_attention: countSchema,
  comments_new: countSchema,
  conversations_open: countSchema,
  conversations_unread: countSchema,
  ai_replies_pending_approval: countSchema,
  notifications_unread: countSchema,
});

/**
 * `dashboard_summary` jsonb → DTO.
 *
 * @returns null when the function returned null (the caller is not a member) or something
 *          that is not an object. Each count that is absent or not a count becomes null.
 */
export function mapDashboardSummary(json: unknown): DashboardSummaryDto | null {
  if (json === null || typeof json !== "object" || Array.isArray(json)) return null;
  const parsed = dashboardSummarySchema.safeParse(json);
  if (!parsed.success) return null;
  const summary = parsed.data;

  return {
    postsDraft: summary.posts_draft,
    postsPendingApproval: summary.posts_pending_approval,
    postsScheduled: summary.posts_scheduled,
    postsPublished30d: summary.posts_published_30d,
    postsFailed: summary.posts_failed,
    variantsNeedingVerification: summary.variants_needing_verification,
    nextScheduledAt: summary.next_scheduled_at,
    accountsConnected: summary.accounts_connected,
    accountsNeedingAttention: summary.accounts_needing_attention,
    commentsNew: summary.comments_new,
    conversationsOpen: summary.conversations_open,
    conversationsUnread: summary.conversations_unread,
    aiRepliesPendingApproval: summary.ai_replies_pending_approval,
    notificationsUnread: summary.notifications_unread,
  };
}

const NOT_AVAILABLE = "This count is not available right now.";

/** A count for a stat card. A measured zero is a value; a missing count is not. */
export function toCountStat(value: number | null | undefined): StatCardModel {
  if (typeof value === "number" && Number.isFinite(value)) return { value, missingReason: null };
  return { value: null, missingReason: NOT_AVAILABLE };
}

const timeseriesRowSchema = z.object({
  snapshot_date: z.string(),
  avg_engagement_rate: z.number().nullable().catch(null),
});

/**
 * Rows of `analytics_timeseries` → the average of the daily engagement rates.
 * Days without a reported rate are left out of the average; they do not count as 0.
 */
export function mapEngagementSummary(rows: unknown, periodDays: number): EngagementSummaryDto {
  const parsed = z.array(timeseriesRowSchema).safeParse(rows ?? []);
  const rates = (parsed.success ? parsed.data : [])
    .map((row) => row.avg_engagement_rate)
    .filter((rate): rate is number => rate !== null && Number.isFinite(rate) && rate >= 0);

  if (rates.length === 0) return { averageRate: null, daysReporting: 0, periodDays };
  const sum = rates.reduce((total, rate) => total + rate, 0);
  return { averageRate: sum / rates.length, daysReporting: rates.length, periodDays };
}

/** The engagement stat card: a rate, or the reason there is none. */
export function toEngagementStat(
  engagement: EngagementSummaryDto,
  connectedAccounts: number | null,
): StatCardModel {
  if (engagement.averageRate !== null) return { value: engagement.averageRate, missingReason: null };
  if (connectedAccounts === 0) {
    return { value: null, missingReason: "Connect an account to collect analytics." };
  }
  return {
    value: null,
    missingReason: `No engagement data was reported in the last ${engagement.periodDays} days.`,
  };
}

const LABEL_MAX_LENGTH = 80;

/** Title of a post for a list: the title, or the start of the text, or a neutral fallback. */
export function postLabel(title: string | null | undefined, content: string | null | undefined): string {
  const text = (title?.trim() || content?.trim() || "").replace(/\s+/g, " ");
  if (!text) return "Untitled post";
  return text.length > LABEL_MAX_LENGTH ? `${text.slice(0, LABEL_MAX_LENGTH - 1).trimEnd()}…` : text;
}

/**
 * True when a workspace has nothing to show yet: no connected account and no post. Unknown
 * counts (`null`) do not count as empty, so a failed read never hides the widgets.
 */
export function isEmptyWorkspace(progress: {
  connectedAccounts: number | null;
  posts: number | null;
}): boolean {
  return progress.connectedAccounts === 0 && progress.posts === 0;
}
