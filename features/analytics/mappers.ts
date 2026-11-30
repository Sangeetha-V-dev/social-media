import { z } from "zod";

import { isPlatformId, type PlatformId } from "@/config/platforms";

import type { CsvCell } from "./csv";
import {
  METRIC_KEYS,
  METRIC_LABELS,
  type KpiDto,
  type MetricKey,
  type MetricRecord,
  type PlatformComparisonDto,
  type TimeseriesPointDto,
  type TopPostDto,
  type TopPostsDto,
} from "./types";

/**
 * Pure mapping from database rows to what the page draws.
 *
 * One rule everywhere: a metric that no platform reported is `null` and stays `null`
 * through every sum. `null` is drawn as a gap or "—"; it never becomes 0.
 */

/** A number, or a numeric string (how PostgREST can send `bigint` / `numeric`), or null. */
const nullableNumber = z
  .union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/).transform(Number)])
  .nullable()
  .transform((value) => (value !== null && Number.isFinite(value) ? value : null));

/** One row of the `analytics_timeseries` database function. */
export const timeseriesRowSchema = z.object({
  snapshot_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  accounts_reporting: nullableNumber,
  impressions: nullableNumber,
  views: nullableNumber,
  reach: nullableNumber,
  likes: nullableNumber,
  comments_count: nullableNumber,
  shares: nullableNumber,
  saves: nullableNumber,
  clicks: nullableNumber,
  followers: nullableNumber,
  avg_engagement_rate: nullableNumber,
});

export type TimeseriesRow = z.infer<typeof timeseriesRowSchema>;

export function emptyMetricRecord(): MetricRecord {
  return {
    impressions: null,
    views: null,
    reach: null,
    likes: null,
    comments_count: null,
    shares: null,
    saves: null,
    clicks: null,
    followers: null,
  };
}

export function toMetricRecord(row: Partial<Record<MetricKey, number | null | undefined>>): MetricRecord {
  const record = emptyMetricRecord();
  for (const key of METRIC_KEYS) {
    const value = row[key];
    record[key] = typeof value === "number" && Number.isFinite(value) ? value : null;
  }
  return record;
}

export function toTimeseriesPoint(row: TimeseriesRow): TimeseriesPointDto {
  return {
    date: row.snapshot_date,
    accountsReporting: row.accounts_reporting ?? 0,
    metrics: toMetricRecord(row),
    engagementRate: row.avg_engagement_rate,
  };
}

/** Sum of the present values; `null` when there is none (an empty sum is not 0). */
export function sumPresent(values: ReadonlyArray<number | null | undefined>): number | null {
  let sum: number | null = null;
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) sum = (sum ?? 0) + value;
  }
  return sum;
}

/** Mean of the present values; `null` when there is none. */
export function meanPresent(values: ReadonlyArray<number | null | undefined>): number | null {
  const present = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (present.length === 0) return null;
  return present.reduce((sum, value) => sum + value, 0) / present.length;
}

export function sumMetric(points: readonly TimeseriesPointDto[], key: MetricKey): number | null {
  return sumPresent(points.map((point) => point.metrics[key]));
}

/** Value of the newest day that has one. For levels such as followers, which must not be summed over days. */
export function latestMetric(points: readonly TimeseriesPointDto[], key: MetricKey): number | null {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const value = points[index]?.metrics[key];
    if (value !== null && value !== undefined) return value;
  }
  return null;
}

/** likes + comments + shares + saves; `null` when none of the four was reported. */
export function interactionsOf(metrics: MetricRecord): number | null {
  return sumPresent([metrics.likes, metrics.comments_count, metrics.shares, metrics.saves]);
}

export function totalsOf(points: readonly TimeseriesPointDto[]): MetricRecord {
  const totals = emptyMetricRecord();
  for (const key of METRIC_KEYS) {
    totals[key] = key === "followers" ? latestMetric(points, key) : sumMetric(points, key);
  }
  return totals;
}

/** One value per day of `days`; a day without a point, or without the value, is `null`. */
export function alignToDays(
  points: readonly TimeseriesPointDto[],
  days: readonly string[],
  pick: (point: TimeseriesPointDto) => number | null,
): Array<number | null> {
  const byDate = new Map(points.map((point) => [point.date, point]));
  return days.map((day) => {
    const point = byDate.get(day);
    return point ? pick(point) : null;
  });
}

export function buildKpis(points: readonly TimeseriesPointDto[], days: readonly string[]): KpiDto[] {
  const totals = totalsOf(points);
  const summed = (key: MetricKey, basis: string): KpiDto => ({
    id: key,
    label: METRIC_LABELS[key],
    value: totals[key],
    format: "number",
    basis,
    trend: alignToDays(points, days, (point) => point.metrics[key]),
  });

  return [
    summed("impressions", "Sum of the days in the range"),
    summed("views", "Sum of the days in the range"),
    summed("reach", "Sum of daily reach; a person reached on two days counts twice"),
    {
      id: "interactions",
      label: "Interactions",
      value: interactionsOf(totals),
      format: "number",
      basis: "Likes + comments + shares + saves that were reported",
      trend: alignToDays(points, days, (point) => interactionsOf(point.metrics)),
    },
    {
      id: "engagement_rate",
      label: "Engagement rate",
      value: meanPresent(points.map((point) => point.engagementRate)),
      format: "percent",
      basis: "Mean of the daily account rates",
      trend: alignToDays(points, days, (point) => point.engagementRate),
    },
    {
      id: "followers",
      label: "Followers",
      value: totals.followers,
      format: "number",
      basis: "Newest day that reported followers",
      trend: alignToDays(points, days, (point) => point.metrics.followers),
    },
  ];
}

export type TrendSeries = { id: string; label: string; values: Array<number | null> };

/** Line-chart series for some metrics. A metric nobody reported keeps a series of `null`s. */
export function buildTrendSeries(
  points: readonly TimeseriesPointDto[],
  days: readonly string[],
  keys: readonly MetricKey[],
): TrendSeries[] {
  return keys.map((key) => ({
    id: key,
    label: METRIC_LABELS[key],
    values: alignToDays(points, days, (point) => point.metrics[key]),
  }));
}

export function hasAnyValue(series: readonly TrendSeries[]): boolean {
  return series.some((item) => item.values.some((value) => value !== null));
}

export function toPlatformComparison(
  platform: PlatformId,
  accountCount: number,
  points: readonly TimeseriesPointDto[],
): PlatformComparisonDto {
  const totals = totalsOf(points);
  return {
    platform,
    accountCount,
    daysReporting: points.length,
    totals,
    interactions: interactionsOf(totals),
    engagementRate: meanPresent(points.map((point) => point.engagementRate)),
  };
}

/** One ranked post of the `analytics_top_posts` database function. */
const topPostRowSchema = z.object({
  variant_id: z.string().min(1),
  post_id: z.string().min(1),
  social_account_id: z.string().min(1),
  platform: z.string(),
  account_name: z.string().nullable(),
  title: z.string().nullable(),
  text: z.string().nullable(),
  published_at: z.string().min(1),
  external_post_url: z.string().nullable(),
  snapshot_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  impressions: nullableNumber,
  views: nullableNumber,
  reach: nullableNumber,
  likes: nullableNumber,
  comments_count: nullableNumber,
  shares: nullableNumber,
  saves: nullableNumber,
  clicks: nullableNumber,
  followers: nullableNumber,
  engagement_rate: nullableNumber,
  interactions: nullableNumber,
});

/** The whole result. The function returns null to a caller who is not a member. */
export const topPostsResultSchema = z.object({
  published_count: z.number().int().nonnegative(),
  unmeasured_count: z.number().int().nonnegative(),
  posts: z.array(topPostRowSchema),
});

export type TopPostsResult = z.infer<typeof topPostsResultSchema>;

const POST_LABEL_LENGTH = 80;

/** The post's title, or the start of its text, on one line. */
export function postLabel(title: string | null | undefined, text: string | null | undefined): string {
  const source = (title?.trim() || text?.trim() || "").replace(/\s+/g, " ");
  if (source.length === 0) return "Untitled post";
  return source.length > POST_LABEL_LENGTH ? `${source.slice(0, POST_LABEL_LENGTH - 1)}…` : source;
}

/**
 * The ranked rows as the table shows them, in the database's order. `interactions` is the
 * number the database ranked by; it is not computed again here. A row of a platform this
 * build does not know is left out.
 */
export function toTopPosts(result: TopPostsResult): TopPostsDto {
  const posts: TopPostDto[] = [];
  for (const row of result.posts) {
    if (!isPlatformId(row.platform)) continue;
    posts.push({
      variantId: row.variant_id,
      postId: row.post_id,
      socialAccountId: row.social_account_id,
      platform: row.platform,
      accountName: row.account_name ?? "",
      label: postLabel(row.title, row.text),
      publishedAt: row.published_at,
      externalPostUrl: row.external_post_url,
      snapshotDate: row.snapshot_date,
      metrics: toMetricRecord(row),
      interactions: row.interactions,
      engagementRate: row.engagement_rate,
    });
  }
  return { posts, unmeasuredCount: result.unmeasured_count };
}

export const EXPORT_HEADERS = [
  "date",
  "accounts_reporting",
  ...METRIC_KEYS,
  "avg_engagement_rate",
] as const;

/** CSV rows of the daily series. A metric nobody reported is an empty cell. */
export function buildExportRows(points: readonly TimeseriesPointDto[]): CsvCell[][] {
  return points.map((point) => [
    point.date,
    point.accountsReporting,
    ...METRIC_KEYS.map((key) => point.metrics[key]),
    point.engagementRate,
  ]);
}
