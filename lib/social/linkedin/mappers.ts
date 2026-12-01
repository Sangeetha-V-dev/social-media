import "server-only";

import { z } from "zod";

import { toNumberOrNull, utcDay } from "../parse";
import {
  emptyMetricValues,
  type AccountMetrics,
  type ConnectableAccount,
  type NormalisedComment,
  type PostMetrics,
} from "../types";

/** Zod schemas for every LinkedIn response the adapter reads, and the mapping to internal types. */

export const linkedinTokenSchema = z.object({
  access_token: z.string().min(1),
  /** Seconds (60 days). */
  expires_in: z.number(),
  /** Only for approved Marketing Developer Platform partners. */
  refresh_token: z.string().min(1).optional(),
  refresh_token_expires_in: z.number().optional(),
  /** Space-delimited in the token response (comma-delimited in introspection). */
  scope: z.string().optional(),
});

export function splitLinkedInScopes(scope: string | undefined): string[] {
  return (scope ?? "").split(/[\s,]+/).filter(Boolean);
}

/** `GET /v2/userinfo` (OpenID Connect). `sub` is the member id, specific to this app. */
export const linkedinUserInfoSchema = z.object({
  sub: z.string().min(1),
  name: z.string().optional(),
  given_name: z.string().optional(),
  family_name: z.string().optional(),
  picture: z.string().optional(),
});

export function mapLinkedInMember(user: z.infer<typeof linkedinUserInfoSchema>): ConnectableAccount {
  const fullName = [user.given_name, user.family_name].filter(Boolean).join(" ");
  return {
    // The Share on LinkedIn page points to this endpoint for the Person URN; no page spells
    // out `urn:li:person:{sub}` literally (verified by implication only).
    externalAccountId: `urn:li:person:${user.sub}`,
    accountType: "profile",
    displayName: user.name || fullName || "LinkedIn member",
    username: null,
    avatarUrl: user.picture ?? null,
    // The API gives no public profile address for the self-serve scopes.
    profileUrl: null,
    metadata: {},
    tokens: null,
    unavailableReason: null,
  };
}

export const linkedinImageUploadSchema = z.object({
  value: z.object({
    uploadUrl: z.string().min(1),
    image: z.string().regex(/^urn:li:image:/),
    uploadUrlExpiresAt: z.number().optional(),
  }),
});

const commentSchema = z.object({
  id: z.string().min(1),
  commentUrn: z.string().optional(),
  actor: z.string().optional(),
  object: z.string().optional(),
  parentComment: z.string().optional(),
  message: z.object({ text: z.string().optional() }).optional(),
  created: z.object({ time: z.number().optional() }).optional(),
});

export const linkedinCommentListSchema = z.object({
  elements: z.array(commentSchema),
});

export const linkedinCreatedCommentSchema = commentSchema.partial();

export function mapLinkedInComment(
  raw: z.infer<typeof commentSchema>,
  externalPostId: string,
  accountUrn: string,
): NormalisedComment | null {
  if (raw.created?.time === undefined || !raw.commentUrn) return null;
  return {
    // The comment URN is used as the id: replying and deleting both need it.
    externalCommentId: raw.commentUrn,
    externalPostId,
    externalParentId: raw.parentComment ?? null,
    authorExternalId: raw.actor ?? null,
    // The Comments API returns the author's URN only; names need a separate lookup.
    authorName: null,
    authorAvatarUrl: null,
    body: raw.message?.text ?? "",
    isHidden: false,
    isOwn: raw.actor === accountUrn,
    platformCreatedAt: new Date(raw.created.time),
  };
}

const shareStatisticsSchema = z.object({
  impressionCount: z.number().optional(),
  // Optional: absent in some elements (one documented sample even misspells it).
  uniqueImpressionsCount: z.number().optional(),
  clickCount: z.number().optional(),
  likeCount: z.number().optional(),
  commentCount: z.number().optional(),
  shareCount: z.number().optional(),
  engagement: z.number().optional(),
});

export const linkedinShareStatisticsSchema = z.object({
  elements: z.array(
    z.object({
      totalShareStatistics: shareStatisticsSchema,
      timeRange: z.object({ start: z.number(), end: z.number().optional() }).optional(),
      share: z.string().optional(),
      ugcPost: z.string().optional(),
    }),
  ),
});

type ShareStatistics = z.infer<typeof shareStatisticsSchema>;

function applyShareStatistics<Row extends AccountMetrics | PostMetrics>(row: Row, stats: ShareStatistics): Row {
  row.impressions = toNumberOrNull(stats.impressionCount);
  row.reach = toNumberOrNull(stats.uniqueImpressionsCount);
  row.clicks = toNumberOrNull(stats.clickCount);
  row.likes = toNumberOrNull(stats.likeCount);
  row.commentsCount = toNumberOrNull(stats.commentCount);
  row.shares = toNumberOrNull(stats.shareCount);
  for (const [name, value] of Object.entries(stats)) row.raw[name] = toNumberOrNull(value);
  return row;
}

export function mapLinkedInOrganizationDays(stats: z.infer<typeof linkedinShareStatisticsSchema>): AccountMetrics[] {
  return stats.elements
    .filter((element) => element.timeRange !== undefined)
    .map((element) =>
      applyShareStatistics(
        { ...emptyMetricValues(), date: utcDay(new Date(element.timeRange!.start)), raw: {} },
        element.totalShareStatistics,
      ),
    )
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Posts with no activity are omitted by LinkedIn; they are omitted here too (not zero). */
export function mapLinkedInOrganizationPosts(
  stats: z.infer<typeof linkedinShareStatisticsSchema>,
  capturedAt: Date,
): PostMetrics[] {
  const rows: PostMetrics[] = [];
  for (const element of stats.elements) {
    const externalPostId = element.share ?? element.ugcPost;
    if (!externalPostId) continue;
    rows.push(
      applyShareStatistics({ ...emptyMetricValues(), externalPostId, capturedAt, raw: {} }, element.totalShareStatistics),
    );
  }
  return rows;
}

/** `memberCreatorPostAnalytics`: one element with the total `count` for the requested metric. */
export const linkedinMemberAnalyticsSchema = z.object({
  elements: z.array(z.object({ count: z.number() })),
});
