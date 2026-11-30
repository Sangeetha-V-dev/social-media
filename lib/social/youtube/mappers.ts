import "server-only";

import { z } from "zod";

import { parseDate, toNumberOrNull } from "../parse";
import {
  emptyMetricValues,
  type AccountMetrics,
  type ConnectableAccount,
  type NormalisedComment,
  type PostMetrics,
} from "../types";

/** Zod schemas for every Google/YouTube response the adapter reads, and the mapping to internal types. */

export const googleTokenSchema = z.object({
  access_token: z.string().min(1),
  /** Seconds (about one hour). */
  expires_in: z.number(),
  /** Only on the first authorisation (or with `prompt=consent`). Never on a refresh. */
  refresh_token: z.string().min(1).optional(),
  /** Only when the person granted time-limited access. */
  refresh_token_expires_in: z.number().optional(),
  /** Space-delimited. May be fewer scopes than requested (granular consent). */
  scope: z.string().optional(),
  token_type: z.string().optional(),
});

/**
 * `channels.list?mine=true`. `items` is absent when the Google account has no channel.
 * Field names inside `snippet`/`statistics` were not re-read on 2026-11-29 (UNVERIFIED), so
 * everything except `id` is optional. Statistics are strings in JSON.
 */
export const youtubeChannelListSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().min(1),
        snippet: z
          .object({
            title: z.string().optional(),
            customUrl: z.string().optional(),
            thumbnails: z.object({ default: z.object({ url: z.string().optional() }).optional() }).optional(),
          })
          .optional(),
        statistics: z
          .object({
            subscriberCount: z.union([z.string(), z.number()]).optional(),
            hiddenSubscriberCount: z.boolean().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

type Channel = NonNullable<z.infer<typeof youtubeChannelListSchema>["items"]>[number];

export function mapYouTubeChannel(channel: Channel): ConnectableAccount {
  const handle = channel.snippet?.customUrl ?? null;
  return {
    externalAccountId: channel.id,
    accountType: "channel",
    displayName: channel.snippet?.title || "YouTube channel",
    username: handle,
    avatarUrl: channel.snippet?.thumbnails?.default?.url ?? null,
    profileUrl: `https://www.youtube.com/channel/${channel.id}`,
    metadata: {},
    tokens: null,
    unavailableReason: null,
  };
}

/** The video resource returned when a resumable upload completes. */
export const youtubeVideoSchema = z.object({
  id: z.string().min(1),
  status: z.object({ uploadStatus: z.string().optional(), privacyStatus: z.string().optional() }).optional(),
});

const commentSchema = z.object({
  id: z.string().min(1),
  snippet: z.object({
    videoId: z.string().optional(),
    textOriginal: z.string().optional(),
    textDisplay: z.string().optional(),
    authorDisplayName: z.string().optional(),
    authorProfileImageUrl: z.string().optional(),
    authorChannelId: z.object({ value: z.string().optional() }).optional(),
    parentId: z.string().optional(),
    moderationStatus: z.string().optional(),
    publishedAt: z.string().optional(),
  }),
});

export const youtubeCommentSchema = commentSchema;

export const youtubeCommentThreadListSchema = z.object({
  nextPageToken: z.string().optional(),
  items: z
    .array(
      z.object({
        id: z.string(),
        snippet: z.object({ videoId: z.string().optional(), topLevelComment: commentSchema }),
        // May hold only some of the replies; the rest need `comments.list?parentId=`.
        replies: z.object({ comments: z.array(commentSchema) }).optional(),
      }),
    )
    .default([]),
});

export function mapYouTubeComment(
  raw: z.infer<typeof commentSchema>,
  videoId: string | undefined,
  channelId: string,
): NormalisedComment | null {
  const createdAt = parseDate(raw.snippet.publishedAt);
  const externalPostId = raw.snippet.videoId ?? videoId;
  if (!createdAt || !externalPostId) return null;
  const authorId = raw.snippet.authorChannelId?.value ?? null;
  return {
    externalCommentId: raw.id,
    externalPostId,
    externalParentId: raw.snippet.parentId ?? null,
    authorExternalId: authorId,
    authorName: raw.snippet.authorDisplayName ?? null,
    authorAvatarUrl: raw.snippet.authorProfileImageUrl ?? null,
    // `textOriginal` is the plain text the author typed; `textDisplay` may contain HTML.
    body: raw.snippet.textOriginal ?? raw.snippet.textDisplay ?? "",
    isHidden: raw.snippet.moderationStatus === "heldForReview" || raw.snippet.moderationStatus === "rejected",
    isOwn: authorId === channelId,
    platformCreatedAt: createdAt,
  };
}

export function flattenYouTubeThreads(
  list: z.infer<typeof youtubeCommentThreadListSchema>,
  channelId: string,
): NormalisedComment[] {
  const comments: NormalisedComment[] = [];
  for (const thread of list.items) {
    const top = mapYouTubeComment(thread.snippet.topLevelComment, thread.snippet.videoId, channelId);
    if (top) comments.push(top);
    for (const reply of thread.replies?.comments ?? []) {
      const mapped = mapYouTubeComment(reply, thread.snippet.videoId, channelId);
      if (mapped) comments.push(mapped);
    }
  }
  return comments;
}

/** `{columnHeaders:[{name}], rows:[[…]]}`. `rows` is omitted when there is no data. */
export const youtubeAnalyticsSchema = z.object({
  columnHeaders: z.array(z.object({ name: z.string() })),
  rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))).default([]),
});

/**
 * One row per day. The Analytics API has no thumbnail-impression or reach metric, so
 * `impressions` and `reach` stay null. `followers` is not a daily value here either
 * (only gains and losses, kept in `raw`).
 */
export function mapYouTubeAnalyticsDays(report: z.infer<typeof youtubeAnalyticsSchema>): AccountMetrics[] {
  const names = report.columnHeaders.map((header) => header.name);
  const rows: AccountMetrics[] = [];
  for (const cells of report.rows) {
    const day = cells[names.indexOf("day")];
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const row: AccountMetrics = { ...emptyMetricValues(), date: day, raw: {} };
    names.forEach((name, index) => {
      if (name === "day") return;
      const value = toNumberOrNull(cells[index]);
      row.raw[name] = value;
      if (name === "views") row.views = value;
      if (name === "likes") row.likes = value;
      if (name === "comments") row.commentsCount = value;
      if (name === "shares") row.shares = value;
    });
    rows.push(row);
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

/** `videos.list?part=statistics`. Counts are strings; likes and comments can be hidden (absent). */
export const youtubeVideoStatisticsSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        statistics: z
          .object({
            viewCount: z.union([z.string(), z.number()]).optional(),
            likeCount: z.union([z.string(), z.number()]).optional(),
            commentCount: z.union([z.string(), z.number()]).optional(),
          })
          .optional(),
      }),
    )
    .default([]),
});

export function mapYouTubeVideoStatistics(
  list: z.infer<typeof youtubeVideoStatisticsSchema>,
  capturedAt: Date,
): PostMetrics[] {
  return list.items.map((video) => {
    const views = toNumberOrNull(video.statistics?.viewCount);
    const likes = toNumberOrNull(video.statistics?.likeCount);
    const commentsCount = toNumberOrNull(video.statistics?.commentCount);
    return {
      ...emptyMetricValues(),
      externalPostId: video.id,
      capturedAt,
      views,
      likes,
      commentsCount,
      raw: { viewCount: views, likeCount: likes, commentCount: commentsCount },
    };
  });
}
