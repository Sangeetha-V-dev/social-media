import "server-only";

import { SocialApiError } from "../errors";
import { utcDay } from "../parse";
import type { AccountMetrics, AdapterContext, DateRange, PostMetrics } from "../types";

import { googleCall } from "./client";
import { YOUTUBE_ANALYTICS_URL, YOUTUBE_API_BASE } from "./constants";
import {
  mapYouTubeAnalyticsDays,
  mapYouTubeVideoStatistics,
  youtubeAnalyticsSchema,
  youtubeVideoStatisticsSchema,
} from "./mappers";

/**
 * YouTube metrics (checked 2026-11-29):
 * - Channel, per day: YouTube Analytics API `reports.query` (scope `yt-analytics.readonly`).
 *   https://developers.google.com/youtube/analytics/reference/reports/query
 * - Per video, lifetime totals: `videos.list?part=statistics` (1 quota unit per call of up to 50).
 *
 * Not available from these APIs: thumbnail impressions, click-through rate, reach, saves.
 * Those columns stay null.
 */

const ACCOUNT_METRICS = "views,likes,comments,shares,estimatedMinutesWatched,averageViewDuration,subscribersGained,subscribersLost";
const VIDEO_IDS_PER_CALL = 50;

export async function fetchYouTubeAccountMetrics(ctx: AdapterContext, range: DateRange): Promise<AccountMetrics[]> {
  // `endDate` is inclusive; `range.until` is exclusive.
  const lastDay = new Date(range.until.getTime() - 1);
  if (lastDay.getTime() < range.since.getTime()) {
    throw new SocialApiError({
      category: "validation",
      platform: "youtube",
      code: "invalid_range",
      message: "The date range is empty.",
    });
  }
  const report = await googleCall(
    {
      method: "GET",
      url: YOUTUBE_ANALYTICS_URL,
      pathTemplate: "/v2/reports",
      query: {
        ids: "channel==MINE",
        startDate: utcDay(range.since),
        endDate: utcDay(lastDay),
        metrics: ACCOUNT_METRICS,
        dimensions: "day",
        sort: "day",
      },
      accessToken: ctx.accessToken,
      now: ctx.now,
    },
    youtubeAnalyticsSchema,
  );
  return mapYouTubeAnalyticsDays(report);
}

/** Videos that YouTube does not return (deleted, private to another owner) are left out. */
export async function fetchYouTubePostMetrics(ctx: AdapterContext, externalPostIds: string[]): Promise<PostMetrics[]> {
  const capturedAt = ctx.now?.() ?? new Date();
  const rows: PostMetrics[] = [];
  for (let index = 0; index < externalPostIds.length; index += VIDEO_IDS_PER_CALL) {
    const list = await googleCall(
      {
        method: "GET",
        url: `${YOUTUBE_API_BASE}/videos`,
        pathTemplate: "/youtube/v3/videos",
        query: { part: "statistics", id: externalPostIds.slice(index, index + VIDEO_IDS_PER_CALL).join(","), maxResults: 50 },
        accessToken: ctx.accessToken,
        now: ctx.now,
      },
      youtubeVideoStatisticsSchema,
    );
    rows.push(...mapYouTubeVideoStatistics(list, capturedAt));
  }
  return rows;
}
