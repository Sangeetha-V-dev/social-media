import type { PlatformId } from "@/config/platforms";

/**
 * Analytics DTOs. Client-safe.
 *
 * A metric value of `null` means "no platform reported it for this selection". It is
 * shown as "—" and is never turned into 0 (docs/PROJECT_REQUIREMENTS.md 5.14).
 */

/** Metric columns of `analytics_snapshots`, in display order. */
export const METRIC_KEYS = [
  "impressions",
  "views",
  "reach",
  "likes",
  "comments_count",
  "shares",
  "saves",
  "clicks",
  "followers",
] as const;

export type MetricKey = (typeof METRIC_KEYS)[number];

export const METRIC_LABELS: Readonly<Record<MetricKey, string>> = {
  impressions: "Impressions",
  views: "Views",
  reach: "Reach",
  likes: "Likes",
  comments_count: "Comments",
  shares: "Shares",
  saves: "Saves",
  clicks: "Clicks",
  followers: "Followers",
};

export type MetricRecord = Record<MetricKey, number | null>;

/** Inclusive range of UTC days, each `YYYY-MM-DD`. */
export type AnalyticsRange = {
  from: string;
  to: string;
};

export type AnalyticsAccountDto = {
  id: string;
  platform: PlatformId;
  displayName: string;
  username: string | null;
  status: string;
};

/** One UTC day, summed over the chosen accounts. A day without a snapshot has no point. */
export type TimeseriesPointDto = {
  date: string;
  /** How many accounts have a snapshot for this day. */
  accountsReporting: number;
  metrics: MetricRecord;
  /** Mean of the accounts' stored engagement rates for the day (ratio). */
  engagementRate: number | null;
};

export type AnalyticsOverviewDto = {
  range: AnalyticsRange;
  /** The account ids the numbers cover. Empty = every account of the workspace. */
  accountIds: string[];
  points: TimeseriesPointDto[];
};

export type KpiFormat = "number" | "percent";

export type KpiDto = {
  id: string;
  label: string;
  /** `null` = nobody reported it. */
  value: number | null;
  format: KpiFormat;
  /** How the number was put together, shown under it. */
  basis: string;
  /** Daily values for the sparkline, one per day of the range (`null` = no value that day). */
  trend: Array<number | null>;
};

export type PlatformComparisonDto = {
  platform: PlatformId;
  /** Accounts of this platform inside the selection. */
  accountCount: number;
  /** Days in the range for which at least one of those accounts has a snapshot. */
  daysReporting: number;
  totals: MetricRecord;
  /** likes + comments + shares + saves over the range; `null` when none was reported. */
  interactions: number | null;
  /** Mean of the daily mean engagement rates (ratio). */
  engagementRate: number | null;
};

export type TopPostDto = {
  variantId: string;
  postId: string;
  socialAccountId: string;
  platform: PlatformId;
  accountName: string;
  /** Post title, or the start of its text. Untrusted text: render as text only. */
  label: string;
  publishedAt: string;
  externalPostUrl: string | null;
  /** Day of the newest snapshot these numbers come from. */
  snapshotDate: string;
  metrics: MetricRecord;
  interactions: number | null;
  engagementRate: number | null;
};

export type TopPostsDto = {
  posts: TopPostDto[];
  /** Posts published in the range that have no snapshot yet (not listed). */
  unmeasuredCount: number;
  /** True when more posts were published in the range than the query looks at. */
  truncated: boolean;
};
