import { describe, expect, it } from "vitest";

import {
  alignToDays,
  buildExportRows,
  buildKpis,
  buildTrendSeries,
  EXPORT_HEADERS,
  hasAnyValue,
  interactionsOf,
  latestMetric,
  meanPresent,
  sumMetric,
  sumPresent,
  timeseriesRowSchema,
  toPlatformComparison,
  toTimeseriesPoint,
  postLabel,
  topPostsResultSchema,
  toTopPosts,
} from "./mappers";
import type { TimeseriesPointDto } from "./types";

function row(date: string, values: Record<string, number | string | null> = {}) {
  return timeseriesRowSchema.parse({
    snapshot_date: date,
    accounts_reporting: 1,
    impressions: null,
    views: null,
    reach: null,
    likes: null,
    comments_count: null,
    shares: null,
    saves: null,
    clicks: null,
    followers: null,
    avg_engagement_rate: null,
    ...values,
  });
}

function points(): TimeseriesPointDto[] {
  return [
    toTimeseriesPoint(row("2026-11-01", { views: 100, likes: 10, comments_count: 2, followers: 500, avg_engagement_rate: 0.12 })),
    toTimeseriesPoint(row("2026-11-03", { views: 300, likes: 0, followers: 520, avg_engagement_rate: 0.04 })),
  ];
}

const DAYS = ["2026-11-01", "2026-11-02", "2026-11-03"];

describe("timeseriesRowSchema", () => {
  it("keeps null as null and reads numeric strings", () => {
    const parsed = row("2026-11-01", { impressions: "12345678901", avg_engagement_rate: "0.04567", likes: 0 });
    expect(parsed.impressions).toBe(12345678901);
    expect(parsed.avg_engagement_rate).toBe(0.04567);
    expect(parsed.likes).toBe(0);
    expect(parsed.reach).toBeNull();
  });

  it("refuses a row that is not a time-series row", () => {
    expect(timeseriesRowSchema.safeParse({ snapshot_date: "yesterday" }).success).toBe(false);
    expect(timeseriesRowSchema.safeParse({ ...row("2026-11-01"), likes: "many" }).success).toBe(false);
  });
});

describe("sums", () => {
  it("an empty sum is null, not 0", () => {
    expect(sumPresent([])).toBeNull();
    expect(sumPresent([null, undefined])).toBeNull();
    expect(sumPresent([null, 0])).toBe(0);
    expect(sumPresent([1, null, 2])).toBe(3);
    expect(meanPresent([null])).toBeNull();
    expect(meanPresent([0.1, null, 0.3])).toBeCloseTo(0.2);
  });

  it("a metric no day reported stays null; a reported one is summed", () => {
    expect(sumMetric(points(), "impressions")).toBeNull();
    expect(sumMetric(points(), "views")).toBe(400);
    expect(sumMetric(points(), "likes")).toBe(10);
  });

  it("followers are a level: the newest day, not a sum over days", () => {
    expect(latestMetric(points(), "followers")).toBe(520);
    expect(latestMetric(points(), "reach")).toBeNull();
  });

  it("interactions are null only when none of the four was reported", () => {
    const [first, second] = points();
    expect(interactionsOf(first!.metrics)).toBe(12);
    expect(interactionsOf(second!.metrics)).toBe(0);
    expect(interactionsOf(toTimeseriesPoint(row("2026-11-02")).metrics)).toBeNull();
  });
});

describe("chart series", () => {
  it("a day without a snapshot is a gap", () => {
    expect(alignToDays(points(), DAYS, (point) => point.metrics.views)).toEqual([100, null, 300]);
  });

  it("a metric nobody reported keeps a series of nulls", () => {
    const series = buildTrendSeries(points(), DAYS, ["impressions", "views"]);
    expect(series).toEqual([
      { id: "impressions", label: "Impressions", values: [null, null, null] },
      { id: "views", label: "Views", values: [100, null, 300] },
    ]);
    expect(hasAnyValue(series)).toBe(true);
    expect(hasAnyValue(buildTrendSeries(points(), DAYS, ["impressions", "reach"]))).toBe(false);
  });
});

describe("buildKpis", () => {
  it("shows missing metrics as null and reported ones as numbers", () => {
    const kpis = Object.fromEntries(buildKpis(points(), DAYS).map((kpi) => [kpi.id, kpi]));
    expect(kpis.impressions?.value).toBeNull();
    expect(kpis.reach?.value).toBeNull();
    expect(kpis.views?.value).toBe(400);
    expect(kpis.interactions?.value).toBe(12);
    expect(kpis.followers?.value).toBe(520);
    expect(kpis.engagement_rate?.value).toBeCloseTo(0.08);
    expect(kpis.engagement_rate?.format).toBe("percent");
    expect(kpis.views?.trend).toEqual([100, null, 300]);
  });

  it("has no number at all without points", () => {
    for (const kpi of buildKpis([], DAYS)) {
      expect(kpi.value).toBeNull();
      expect(kpi.trend).toEqual([null, null, null]);
    }
  });
});

describe("toPlatformComparison", () => {
  it("sums one platform and keeps what it did not report as null", () => {
    const result = toPlatformComparison("facebook", 2, points());
    expect(result).toMatchObject({ platform: "facebook", accountCount: 2, daysReporting: 2, interactions: 12 });
    expect(result.totals.views).toBe(400);
    expect(result.totals.impressions).toBeNull();
    expect(result.engagementRate).toBeCloseTo(0.08);
  });

  it("a platform without snapshots has nulls, not zeros", () => {
    const result = toPlatformComparison("linkedin", 1, []);
    expect(result.interactions).toBeNull();
    expect(result.engagementRate).toBeNull();
    expect(Object.values(result.totals).every((value) => value === null)).toBe(true);
  });
});

describe("buildExportRows", () => {
  it("has one row per day with empty cells for missing metrics", () => {
    const rows = buildExportRows(points());
    expect(EXPORT_HEADERS).toEqual([
      "date",
      "accounts_reporting",
      "impressions",
      "views",
      "reach",
      "likes",
      "comments_count",
      "shares",
      "saves",
      "clicks",
      "followers",
      "avg_engagement_rate",
    ]);
    expect(rows[0]).toEqual(["2026-11-01", 1, null, 100, null, 10, 2, null, null, null, 500, 0.12]);
    expect(rows).toHaveLength(2);
  });
});

describe("top posts", () => {
  const row = (overrides: Record<string, unknown> = {}) => ({
    variant_id: "v-1",
    post_id: "p-1",
    social_account_id: "a-1",
    platform: "facebook",
    account_name: "Acme Page",
    title: "Launch day",
    text: "We are live",
    published_at: "2026-11-10T12:00:00+00:00",
    external_post_url: "https://example.test/p/1",
    snapshot_date: "2026-11-15",
    impressions: 400,
    views: null,
    reach: null,
    likes: 10,
    comments_count: 5,
    shares: null,
    saves: null,
    clicks: null,
    followers: null,
    engagement_rate: 0.0375,
    interactions: 15,
    ...overrides,
  });
  const result = (posts: unknown[], counts = { published_count: 4, unmeasured_count: 1 }) => ({ ...counts, posts });

  it("accepts the database result and refuses anything else", () => {
    expect(topPostsResultSchema.safeParse(result([row()])).success).toBe(true);
    expect(topPostsResultSchema.safeParse(result([])).success).toBe(true);
    // Not a member: the function returns null.
    expect(topPostsResultSchema.safeParse(null).success).toBe(false);
    expect(topPostsResultSchema.safeParse({ posts: [] }).success).toBe(false);
    expect(topPostsResultSchema.safeParse(result([row({ snapshot_date: "15 Nov" })])).success).toBe(false);
    expect(topPostsResultSchema.safeParse(result([row({ variant_id: null })])).success).toBe(false);
    expect(topPostsResultSchema.safeParse(result([], { published_count: -1, unmeasured_count: 0 })).success).toBe(false);
  });

  it("maps a row and keeps unreported metrics as null", () => {
    const top = toTopPosts(topPostsResultSchema.parse(result([row()])));

    expect(top).toEqual({
      unmeasuredCount: 1,
      posts: [
        {
          variantId: "v-1",
          postId: "p-1",
          socialAccountId: "a-1",
          platform: "facebook",
          accountName: "Acme Page",
          label: "Launch day",
          publishedAt: "2026-11-10T12:00:00+00:00",
          externalPostUrl: "https://example.test/p/1",
          snapshotDate: "2026-11-15",
          metrics: {
            impressions: 400,
            views: null,
            reach: null,
            likes: 10,
            comments_count: 5,
            shares: null,
            saves: null,
            clicks: null,
            followers: null,
          },
          interactions: 15,
          engagementRate: 0.0375,
        },
      ],
    });
    expect(top).not.toHaveProperty("truncated");
  });

  it("keeps the order of the database and never invents a number", () => {
    const top = toTopPosts(
      topPostsResultSchema.parse(
        result([
          row({ variant_id: "best", interactions: 50 }),
          row({ variant_id: "second", interactions: "15", likes: "10" }),
          // Nothing reported: ranked last by the database, shown as "—".
          row({ variant_id: "unknown", interactions: null, likes: null, comments_count: null, engagement_rate: null }),
        ]),
      ),
    );

    expect(top.posts.map((post) => [post.variantId, post.interactions])).toEqual([
      ["best", 50],
      // bigint columns can arrive as text.
      ["second", 15],
      ["unknown", null],
    ]);
    expect(top.posts[1]?.metrics.likes).toBe(10);
    expect(top.posts[2]?.metrics.likes).toBeNull();
    expect(top.posts[2]?.engagementRate).toBeNull();
  });

  it("leaves out a row of a platform this build does not know, and survives a missing account name", () => {
    const top = toTopPosts(
      topPostsResultSchema.parse(result([row({ platform: "myspace" }), row({ variant_id: "v-2", account_name: null })])),
    );
    expect(top.posts.map((post) => post.variantId)).toEqual(["v-2"]);
    expect(top.posts[0]?.accountName).toBe("");
  });

  it("labels a post by its title, else by the start of its text", () => {
    expect(postLabel("  Launch day ", "text")).toBe("Launch day");
    expect(postLabel(null, "First line\n\n  second   line")).toBe("First line second line");
    expect(postLabel("   ", null)).toBe("Untitled post");
    const long = postLabel(null, "x".repeat(200));
    expect(long).toHaveLength(80);
    expect(long.endsWith("…")).toBe(true);
  });
});
