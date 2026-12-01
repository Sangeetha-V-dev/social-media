import "server-only";

import { z } from "zod";

import { metaPagingSchema } from "../meta-shared/graph";
import { parseDate, toNumberOrNull, utcDay } from "../parse";
import {
  emptyMetricValues,
  type AccountMetrics,
  type ConnectableAccount,
  type NormalisedComment,
  type PostMetrics,
} from "../types";

/** Zod schemas for every Instagram response the adapter reads, and the mapping to internal types. */

/** Some documented samples are wrapped as `{data:[{…}]}` and others are flat: accept both. */
function wrappedOrFlat<Schema extends z.ZodType>(schema: Schema) {
  return z.union([z.object({ data: z.array(schema).min(1) }).transform((value) => value.data[0] as z.output<Schema>), schema]);
}

const idText = z.union([z.string().min(1), z.number()]).transform(String);

/**
 * Short-lived token. Documented as `{data:[{access_token,user_id,permissions}]}` with
 * `permissions` a comma-separated string; a flat object with an array is accepted too.
 */
export const instagramShortLivedTokenSchema = wrappedOrFlat(
  z.object({
    access_token: z.string().min(1),
    user_id: idText,
    permissions: z
      .union([z.string(), z.array(z.string())])
      .optional()
      .transform((value) =>
        (typeof value === "string" ? value.split(",") : (value ?? [])).map((item) => item.trim()).filter(Boolean),
      ),
  }),
);

export const instagramLongLivedTokenSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  /** Seconds (5,184,000 = 60 days). */
  expires_in: z.number(),
});

export const instagramProfileSchema = wrappedOrFlat(
  z.object({
    /** The Instagram professional account id (equals `entry[].id` in webhooks). `id` is app-scoped. */
    user_id: idText,
    /**
     * The app-scoped user id. Stored as `metadata.metaUserId` so a Meta data-deletion request
     * finds the account whichever of the two ids its `user_id` carries.
     * UNVERIFIED: the data-deletion page does not say which id an Instagram Login app receives.
     */
    id: idText.optional(),
    username: z.string().min(1),
    name: z.string().optional(),
    account_type: z.string().optional(),
    profile_picture_url: z.string().optional(),
    followers_count: z.number().optional(),
  }),
);

export function mapInstagramProfile(profile: z.output<typeof instagramProfileSchema>): ConnectableAccount {
  return {
    externalAccountId: profile.user_id,
    // `account_type` is `Business` or `Media_Creator`.
    accountType: profile.account_type === "Media_Creator" ? "creator" : "business",
    displayName: profile.name || profile.username,
    username: profile.username,
    avatarUrl: profile.profile_picture_url ?? null,
    profileUrl: `https://www.instagram.com/${profile.username}/`,
    metadata: {
      accountType: profile.account_type ?? null,
      ...(profile.id ? { metaUserId: profile.id } : {}),
    },
    tokens: null,
    unavailableReason: null,
  };
}

export const instagramContainerStatusSchema = z.object({
  /** `EXPIRED`, `ERROR`, `FINISHED`, `IN_PROGRESS` or `PUBLISHED`. */
  status_code: z.string(),
  status: z.string().optional(),
});

/** `{"data":[{"quota_usage":2,"config":{"quota_total":50,"quota_duration":86400}}]}` */
export const instagramPublishingLimitSchema = z.object({
  data: z
    .array(
      z.object({
        quota_usage: z.number(),
        config: z.object({ quota_total: z.number(), quota_duration: z.number().optional() }).optional(),
      }),
    )
    .min(1),
});

export const instagramMediaSchema = z.object({
  id: z.string().min(1),
  caption: z.string().optional(),
  permalink: z.string().optional(),
  timestamp: z.string().optional(),
});

export const instagramMediaListSchema = z.object({ data: z.array(instagramMediaSchema), paging: metaPagingSchema });

const commentFields = {
  id: z.string().min(1),
  text: z.string().optional(),
  timestamp: z.string().optional(),
  username: z.string().optional(),
  from: z.object({ id: z.string(), username: z.string().optional() }).optional(),
  parent_id: z.string().optional(),
  hidden: z.boolean().optional(),
};

export const instagramCommentSchema = z.object({
  ...commentFields,
  replies: z.object({ data: z.array(z.object(commentFields)) }).optional(),
});

export const instagramCommentListSchema = z.object({
  data: z.array(instagramCommentSchema),
  paging: metaPagingSchema,
});

type RawComment = z.infer<typeof instagramCommentSchema>;

export function mapInstagramComment(
  raw: Omit<RawComment, "replies">,
  externalPostId: string,
  accountId: string,
  parentId: string | null = null,
): NormalisedComment | null {
  const createdAt = parseDate(raw.timestamp);
  if (!createdAt) return null;
  return {
    externalCommentId: raw.id,
    externalPostId,
    externalParentId: raw.parent_id ?? parentId,
    authorExternalId: raw.from?.id ?? null,
    authorName: raw.from?.username ?? raw.username ?? null,
    authorAvatarUrl: null,
    body: raw.text ?? "",
    isHidden: raw.hidden ?? false,
    isOwn: raw.from?.id === accountId,
    platformCreatedAt: createdAt,
  };
}

/** Top-level comments followed by their replies, as one flat list. */
export function flattenInstagramComments(list: RawComment[], externalPostId: string, accountId: string): NormalisedComment[] {
  const comments: NormalisedComment[] = [];
  for (const raw of list) {
    const top = mapInstagramComment(raw, externalPostId, accountId);
    if (top) comments.push(top);
    for (const reply of raw.replies?.data ?? []) {
      const mapped = mapInstagramComment(reply, externalPostId, accountId, raw.id);
      if (mapped) comments.push(mapped);
    }
  }
  return comments;
}

/** Account: `total_value.value`. Media: `values[0].value`. Both shapes are accepted on both. */
export const instagramInsightsSchema = z.object({
  data: z.array(
    z.object({
      name: z.string(),
      total_value: z.object({ value: z.number().optional() }).optional(),
      values: z.array(z.object({ value: z.unknown().optional() })).optional(),
    }),
  ),
});

type Insights = z.infer<typeof instagramInsightsSchema>;

function metricValue(metric: Insights["data"][number]): number | null {
  return toNumberOrNull(metric.total_value?.value ?? metric.values?.[0]?.value);
}

/** One day of account metrics. A metric Instagram did not return stays null (never zero). */
export function mapInstagramAccountInsights(day: Date, insights: Insights): AccountMetrics {
  const row: AccountMetrics = { ...emptyMetricValues(), date: utcDay(day), raw: {} };
  for (const metric of insights.data) {
    const value = metricValue(metric);
    row.raw[metric.name] = value;
    if (metric.name === "reach") row.reach = value;
    if (metric.name === "views") row.views = value;
    if (metric.name === "likes") row.likes = value;
    if (metric.name === "comments") row.commentsCount = value;
    if (metric.name === "saves") row.saves = value;
    if (metric.name === "shares") row.shares = value;
  }
  return row;
}

export function mapInstagramMediaInsights(externalPostId: string, insights: Insights, capturedAt: Date): PostMetrics {
  const row: PostMetrics = { ...emptyMetricValues(), externalPostId, capturedAt, raw: {} };
  for (const metric of insights.data) {
    const value = metricValue(metric);
    row.raw[metric.name] = value;
    if (metric.name === "reach") row.reach = value;
    if (metric.name === "views") row.views = value;
    if (metric.name === "likes") row.likes = value;
    if (metric.name === "comments") row.commentsCount = value;
    if (metric.name === "saved") row.saves = value;
    if (metric.name === "shares") row.shares = value;
  }
  return row;
}
