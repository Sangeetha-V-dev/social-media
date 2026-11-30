import "server-only";

import { logger } from "@/lib/logger";

import { SocialApiError, toSocialApiError } from "../errors";
import type { AccountMetrics, AdapterContext, DateRange, PostMetrics } from "../types";

import { facebookCall } from "./client";
import { FACEBOOK_LIMITS, FACEBOOK_PAGE_METRICS, FACEBOOK_POST_METRICS } from "./constants";
import { facebookInsightsSchema, mapFacebookPageInsights, mapFacebookPostInsights } from "./mappers";

/**
 * Page and post insights (needs `read_insights` + `pages_read_engagement`). Checked 2026-11-29:
 * https://developers.facebook.com/docs/graph-api/reference/page/insights/
 *
 * Not available from the API any more: impressions (`page_impressions*`, `post_impressions*`),
 * fans (`page_fans*`) and engaged users. `impressions` therefore stays null; `views` and
 * `reach` come from the media-view metrics that replaced them.
 * Insights exist only for Pages with 100 or more likes; smaller Pages return no data.
 */

export async function fetchFacebookAccountMetrics(ctx: AdapterContext, range: DateRange): Promise<AccountMetrics[]> {
  const days = (range.until.getTime() - range.since.getTime()) / 86_400_000;
  if (days <= 0 || days > FACEBOOK_LIMITS.insightsMaxRangeDays) {
    throw new SocialApiError({
      category: "validation",
      platform: "facebook",
      code: "invalid_range",
      message: `Facebook Page insights accept a range of 1 to ${FACEBOOK_LIMITS.insightsMaxRangeDays} days.`,
    });
  }
  const insights = await facebookCall(
    {
      method: "GET",
      path: `/${ctx.externalAccountId}/insights`,
      pathTemplate: "/{page-id}/insights",
      accessToken: ctx.accessToken,
      query: {
        metric: FACEBOOK_PAGE_METRICS.join(","),
        period: "day",
        since: Math.floor(range.since.getTime() / 1000),
        until: Math.floor(range.until.getTime() / 1000),
      },
      now: ctx.now,
    },
    facebookInsightsSchema,
  );
  return mapFacebookPageInsights(insights);
}

/** One call per post. A post whose insights cannot be read is left out, not reported as zero. */
export async function fetchFacebookPostMetrics(ctx: AdapterContext, externalPostIds: string[]): Promise<PostMetrics[]> {
  const capturedAt = ctx.now?.() ?? new Date();
  const rows: PostMetrics[] = [];
  for (const postId of externalPostIds) {
    try {
      const insights = await facebookCall(
        {
          method: "GET",
          path: `/${postId}/insights`,
          pathTemplate: "/{post-id}/insights",
          accessToken: ctx.accessToken,
          query: { metric: FACEBOOK_POST_METRICS.join(",") },
          now: ctx.now,
        },
        facebookInsightsSchema,
      );
      rows.push(mapFacebookPostInsights(postId, insights, capturedAt));
    } catch (cause) {
      const error = toSocialApiError(cause, "facebook");
      // Problems with the account or the rate limit stop the whole batch; a single post does not.
      if (error.category !== "validation") throw error;
      logger.warn("social.facebook.post_insights_unavailable", { error: error.toJSON() });
    }
  }
  return rows;
}
