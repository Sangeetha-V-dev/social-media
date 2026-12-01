import "server-only";

import { logger } from "@/lib/logger";

import { notSupportedError, toSocialApiError } from "../errors";
import { emptyMetricValues, type AccountMetrics, type AdapterContext, type DateRange, type PostMetrics } from "../types";

import { linkedinCall } from "./client";
import { encodeUrn, isLinkedInOrganization } from "./constants";
import {
  linkedinMemberAnalyticsSchema,
  linkedinShareStatisticsSchema,
  mapLinkedInOrganizationDays,
  mapLinkedInOrganizationPosts,
} from "./mappers";

/**
 * LinkedIn statistics (checked 2026-11-29). Both need the vetted Community Management API:
 * - Company Page: `organizationalEntityShareStatistics` (`rw_organization_admin`), rolling
 *   12 months. https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics
 * - Member posts: `memberCreatorPostAnalytics` (`r_member_postAnalytics`).
 *   https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics
 * A member profile connected with the self-serve scopes has no statistics at all.
 * Follower totals are not returned by these endpoints, so `followers` stays null.
 */

const STATS_PATH = "/rest/organizationalEntityShareStatistics";

export async function fetchLinkedInAccountMetrics(ctx: AdapterContext, range: DateRange): Promise<AccountMetrics[]> {
  if (!isLinkedInOrganization(ctx.externalAccountId)) {
    throw notSupportedError("linkedin", "account statistics for a member profile");
  }
  const query =
    `q=organizationalEntity&organizationalEntity=${encodeUrn(ctx.externalAccountId)}` +
    `&timeIntervals=(timeRange:(start:${range.since.getTime()},end:${range.until.getTime()}),timeGranularityType:DAY)`;
  const stats = await linkedinCall(
    { method: "GET", path: `${STATS_PATH}?${query}`, pathTemplate: STATS_PATH, accessToken: ctx.accessToken, now: ctx.now },
    linkedinShareStatisticsSchema,
  );
  return mapLinkedInOrganizationDays(stats);
}

/** `queryType` → the metric column it fills. One request per metric and post. */
const MEMBER_METRICS = [
  ["IMPRESSION", "impressions"],
  ["MEMBERS_REACHED", "reach"],
  ["REACTION", "likes"],
  ["COMMENT", "commentsCount"],
  ["RESHARE", "shares"],
] as const;

async function fetchMemberPost(ctx: AdapterContext, postUrn: string, capturedAt: Date): Promise<PostMetrics> {
  const entity = postUrn.startsWith("urn:li:ugcPost:") ? `(ugc:${encodeUrn(postUrn)})` : `(share:${encodeUrn(postUrn)})`;
  const row: PostMetrics = { ...emptyMetricValues(), externalPostId: postUrn, capturedAt, raw: {} };
  for (const [queryType, column] of MEMBER_METRICS) {
    const result = await linkedinCall(
      {
        method: "GET",
        path: `/rest/memberCreatorPostAnalytics?q=entity&entity=${entity}&queryType=${queryType}&aggregation=TOTAL`,
        pathTemplate: "/rest/memberCreatorPostAnalytics",
        accessToken: ctx.accessToken,
        now: ctx.now,
      },
      linkedinMemberAnalyticsSchema,
    );
    // No element means LinkedIn has no value for this metric: it stays "not available".
    const count = result.elements[0]?.count ?? null;
    row[column] = count;
    row.raw[queryType] = count;
  }
  return row;
}

export async function fetchLinkedInPostMetrics(ctx: AdapterContext, externalPostIds: string[]): Promise<PostMetrics[]> {
  const capturedAt = ctx.now?.() ?? new Date();
  if (externalPostIds.length === 0) return [];

  if (isLinkedInOrganization(ctx.externalAccountId)) {
    const shares = externalPostIds.filter((urn) => urn.startsWith("urn:li:share:"));
    const ugcPosts = externalPostIds.filter((urn) => urn.startsWith("urn:li:ugcPost:"));
    const rows: PostMetrics[] = [];
    for (const [parameter, urns] of [["shares", shares], ["ugcPosts", ugcPosts]] as const) {
      if (urns.length === 0) continue;
      const query =
        `q=organizationalEntity&organizationalEntity=${encodeUrn(ctx.externalAccountId)}` +
        `&${parameter}=List(${urns.map(encodeUrn).join(",")})`;
      const stats = await linkedinCall(
        { method: "GET", path: `${STATS_PATH}?${query}`, pathTemplate: STATS_PATH, accessToken: ctx.accessToken, now: ctx.now },
        linkedinShareStatisticsSchema,
      );
      rows.push(...mapLinkedInOrganizationPosts(stats, capturedAt));
    }
    return rows;
  }

  if (!ctx.grantedScopes.includes("r_member_postAnalytics")) {
    throw notSupportedError("linkedin", "post statistics for a member profile without the r_member_postAnalytics permission");
  }
  const rows: PostMetrics[] = [];
  for (const postUrn of externalPostIds) {
    try {
      rows.push(await fetchMemberPost(ctx, postUrn, capturedAt));
    } catch (cause) {
      const error = toSocialApiError(cause, "linkedin");
      if (error.category !== "validation") throw error;
      logger.warn("social.linkedin.post_analytics_unavailable", { error: error.toJSON() });
    }
  }
  return rows;
}
