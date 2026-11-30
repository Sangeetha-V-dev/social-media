import "server-only";

import { z } from "zod";

import { logger } from "@/lib/logger";

import { SocialApiError, toSocialApiError } from "../errors";
import { utcDay, utcDays } from "../parse";
import type { AccountMetrics, AdapterContext, DateRange, PostMetrics } from "../types";

import { instagramCall } from "./client";
import {
  INSTAGRAM_ACCOUNT_METRICS,
  INSTAGRAM_LIMITS,
  INSTAGRAM_MEDIA_METRICS,
  INSTAGRAM_STORY_METRICS,
} from "./constants";
import { instagramInsightsSchema, mapInstagramAccountInsights, mapInstagramMediaInsights } from "./mappers";

/**
 * Instagram insights (needs `instagram_business_manage_insights`). Checked 2026-11-29:
 * https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/insights
 * https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights
 *
 * - `impressions` is deprecated: it stays null and `views` is used.
 * - Data can lag up to 48 hours; account data is kept 90 days; Story metrics 24 hours.
 * - Missing data comes back as an empty set, which is stored as "not available", not zero.
 */

/** One request per UTC day, because `total_value` is a total over the requested range. */
export async function fetchInstagramAccountMetrics(ctx: AdapterContext, range: DateRange): Promise<AccountMetrics[]> {
  const days = utcDays(range.since, range.until);
  if (days.length === 0 || days.length > INSTAGRAM_LIMITS.insightsMaxRangeDays) {
    throw new SocialApiError({
      category: "validation",
      platform: "instagram",
      code: "invalid_range",
      message: `Instagram account insights accept a range of 1 to ${INSTAGRAM_LIMITS.insightsMaxRangeDays} days.`,
    });
  }
  const rows: AccountMetrics[] = [];
  for (const day of days) {
    const since = Math.floor(day.getTime() / 1000);
    const insights = await instagramCall(
      {
        method: "GET",
        path: `/${ctx.externalAccountId}/insights`,
        pathTemplate: "/{ig-id}/insights",
        accessToken: ctx.accessToken,
        query: {
          metric: INSTAGRAM_ACCOUNT_METRICS.join(","),
          period: "day",
          metric_type: "total_value",
          since,
          until: since + 86_400,
        },
        now: ctx.now,
      },
      instagramInsightsSchema,
    );
    rows.push(mapInstagramAccountInsights(day, insights));
  }

  // The follower count is a current value with no history: it belongs to today's row only.
  const today = utcDay(ctx.now?.() ?? new Date());
  const todayRow = rows.find((row) => row.date === today);
  if (todayRow) {
    const profile = await instagramCall(
      {
        method: "GET",
        path: "/me",
        pathTemplate: "/me",
        accessToken: ctx.accessToken,
        query: { fields: "followers_count" },
        now: ctx.now,
      },
      z.union([
        z.object({ data: z.array(z.object({ followers_count: z.number().optional() })).min(1) }).transform((value) => value.data[0]!),
        z.object({ followers_count: z.number().optional() }),
      ]),
    );
    todayRow.followers = profile.followers_count ?? null;
    todayRow.raw.followers_count = todayRow.followers;
  }
  return rows;
}

async function readMediaInsights(ctx: AdapterContext, mediaId: string, metrics: readonly string[]) {
  return instagramCall(
    {
      method: "GET",
      path: `/${mediaId}/insights`,
      pathTemplate: "/{media-id}/insights",
      accessToken: ctx.accessToken,
      query: { metric: metrics.join(",") },
      now: ctx.now,
    },
    instagramInsightsSchema,
  );
}

/**
 * One call per post (two for a Story, whose metric set differs: Instagram rejects feed metrics
 * for it). A post whose insights cannot be read is left out, never reported as zero.
 */
export async function fetchInstagramPostMetrics(ctx: AdapterContext, externalPostIds: string[]): Promise<PostMetrics[]> {
  const capturedAt = ctx.now?.() ?? new Date();
  const rows: PostMetrics[] = [];
  for (const mediaId of externalPostIds) {
    try {
      let insights;
      try {
        insights = await readMediaInsights(ctx, mediaId, INSTAGRAM_MEDIA_METRICS);
      } catch (cause) {
        if (toSocialApiError(cause, "instagram").category !== "validation") throw cause;
        insights = await readMediaInsights(ctx, mediaId, INSTAGRAM_STORY_METRICS);
      }
      rows.push(mapInstagramMediaInsights(mediaId, insights, capturedAt));
    } catch (cause) {
      const error = toSocialApiError(cause, "instagram");
      if (error.category !== "validation") throw error;
      logger.warn("social.instagram.media_insights_unavailable", { error: error.toJSON() });
    }
  }
  return rows;
}
