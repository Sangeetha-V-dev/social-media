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
  type TokenSet,
} from "../types";
import { Secret } from "../types";

import { FACEBOOK_REQUIRED_PAGE_TASKS } from "./constants";

/** Zod schemas for every Facebook response the adapter reads, and the mapping to internal types. */

export const facebookTokenSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  /** Seconds. Absent for tokens that do not expire. */
  expires_in: z.number().optional(),
});

export const facebookPermissionsSchema = z.object({
  data: z.array(z.object({ permission: z.string(), status: z.string() })),
});

export const facebookPageSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  access_token: z.string().min(1).optional(),
  category: z.string().optional(),
  tasks: z.array(z.string()).optional(),
  link: z.string().optional(),
  picture: z.object({ data: z.object({ url: z.string().optional() }).optional() }).optional(),
});

export const facebookAccountsSchema = z.object({
  data: z.array(facebookPageSchema),
  paging: metaPagingSchema,
});

export function mapFacebookPage(
  page: z.infer<typeof facebookPageSchema>,
  userTokens: Pick<TokenSet, "scopes" | "obtainedAt">,
  /** App-scoped id of the login that manages the Page; matched by Meta data-deletion requests. */
  metaUserId: string | null = null,
): ConnectableAccount {
  const tasks = page.tasks ?? [];
  const hasTask = FACEBOOK_REQUIRED_PAGE_TASKS.some((task) => tasks.includes(task));
  const unavailableReason = !page.access_token
    ? "Facebook did not return access to this Page."
    : !hasTask
      ? "You need permission to create content or moderate on this Page."
      : null;
  return {
    externalAccountId: page.id,
    accountType: "page",
    displayName: page.name,
    username: null,
    avatarUrl: page.picture?.data?.url ?? null,
    profileUrl: page.link ?? `https://www.facebook.com/${page.id}`,
    metadata: {
      category: page.category ?? null,
      tasks: tasks.join(","),
      ...(metaUserId ? { metaUserId } : {}),
    },
    tokens: page.access_token
      ? {
          accessToken: new Secret(page.access_token),
          refreshToken: null,
          tokenType: "page",
          // A Page token from a long-lived user token has no expiry date.
          accessTokenExpiresAt: null,
          refreshTokenExpiresAt: null,
          scopes: userTokens.scopes,
          obtainedAt: userTokens.obtainedAt,
        }
      : null,
    unavailableReason,
  };
}

export const facebookPhotoSchema = z.object({ id: z.string().min(1), post_id: z.string().optional() });

export const facebookReelStartSchema = z.object({
  video_id: z.string().min(1),
  upload_url: z.string().min(1),
});

/** `GET /{video-id}?fields=status`. The docs show partial examples only, so inner fields are optional. */
export const facebookVideoStatusSchema = z.object({
  status: z
    .object({
      video_status: z.string().optional(),
      uploading_phase: z.object({ status: z.string().optional() }).optional(),
      processing_phase: z
        .object({ status: z.string().optional(), error: z.object({ message: z.string().optional() }).optional() })
        .optional(),
      publishing_phase: z
        .object({ status: z.string().optional(), publish_status: z.string().optional() })
        .optional(),
    })
    .optional(),
  permalink_url: z.string().optional(),
});

export const facebookPostSchema = z.object({
  id: z.string().min(1),
  message: z.string().optional(),
  created_time: z.string().optional(),
  permalink_url: z.string().optional(),
});

export const facebookPostListSchema = z.object({ data: z.array(facebookPostSchema), paging: metaPagingSchema });

/** Permalinks come back absolute for posts and as a path for videos. */
export function absoluteFacebookUrl(value: string | undefined): string | null {
  if (!value) return null;
  if (value.startsWith("https://")) return value;
  return value.startsWith("/") ? `https://www.facebook.com${value}` : null;
}

/**
 * `message`, `from`, `created_time` and `is_hidden` are requested explicitly. They were not
 * listed as read fields in the comment reference as fetched on 2026-11-29 (UNVERIFIED), so
 * all are optional and a comment without a usable date is skipped.
 */
export const facebookCommentSchema = z.object({
  id: z.string().min(1),
  message: z.string().optional(),
  created_time: z.string().optional(),
  from: z.object({ id: z.string(), name: z.string().optional() }).optional(),
  parent: z.object({ id: z.string() }).optional(),
  is_hidden: z.boolean().optional(),
});

export const facebookCommentListSchema = z.object({
  data: z.array(facebookCommentSchema),
  paging: metaPagingSchema,
});

export function mapFacebookComment(
  raw: z.infer<typeof facebookCommentSchema>,
  externalPostId: string,
  pageId: string,
): NormalisedComment | null {
  const createdAt = parseDate(raw.created_time);
  if (!createdAt) return null;
  return {
    externalCommentId: raw.id,
    externalPostId,
    externalParentId: raw.parent?.id ?? null,
    authorExternalId: raw.from?.id ?? null,
    authorName: raw.from?.name ?? null,
    authorAvatarUrl: null,
    body: raw.message ?? "",
    isHidden: raw.is_hidden ?? false,
    isOwn: raw.from?.id === pageId,
    platformCreatedAt: createdAt,
  };
}

/** `{data:[{name, period, values:[{value, end_time}]}]}`; `value` is a number or a breakdown map. */
export const facebookInsightsSchema = z.object({
  data: z.array(
    z.object({
      name: z.string(),
      period: z.string().optional(),
      values: z.array(
        z.object({
          value: z.union([z.number(), z.record(z.string(), z.number())]).optional(),
          end_time: z.string().optional(),
        }),
      ),
    }),
  ),
});

type Insights = z.infer<typeof facebookInsightsSchema>;

function sumBreakdown(value: number | Record<string, number> | undefined): number | null {
  if (value === undefined) return null;
  if (typeof value === "number") return toNumberOrNull(value);
  const parts = Object.values(value);
  // An empty breakdown means "no reactions were reported", which Meta sends as `{}`.
  return parts.reduce((total, part) => total + part, 0);
}

/**
 * Page metrics, one row per day. `end_time` is treated as the END of the day the value covers,
 * so the row is dated the day before it. UNVERIFIED on 2026-11-29: the insights reference
 * names `end_time` but does not spell this out; confirm against a staging account.
 */
export function mapFacebookPageInsights(insights: Insights): AccountMetrics[] {
  const byDay = new Map<string, AccountMetrics>();
  for (const metric of insights.data) {
    for (const point of metric.values) {
      const end = parseDate(point.end_time);
      if (!end) continue;
      const date = utcDay(new Date(end.getTime() - 24 * 3_600_000));
      const row = byDay.get(date) ?? { ...emptyMetricValues(), date, raw: {} };
      const value = sumBreakdown(point.value);
      row.raw[metric.name] = value;
      if (metric.name === "page_media_view") row.views = value;
      if (metric.name === "page_total_media_view_unique") row.reach = value;
      if (metric.name === "page_follows") row.followers = value;
      byDay.set(date, row);
    }
  }
  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Lifetime post metrics. `likes` is the total of all reaction types (Like, Love, Wow, …). */
export function mapFacebookPostInsights(externalPostId: string, insights: Insights, capturedAt: Date): PostMetrics {
  const row: PostMetrics = { ...emptyMetricValues(), externalPostId, capturedAt, raw: {} };
  for (const metric of insights.data) {
    const value = sumBreakdown(metric.values[0]?.value);
    row.raw[metric.name] = value;
    if (metric.name === "post_media_view") row.views = value;
    if (metric.name === "post_total_media_view_unique") row.reach = value;
    if (metric.name === "post_clicks") row.clicks = value;
    if (metric.name === "post_reactions_by_type_total") row.likes = value;
  }
  return row;
}
