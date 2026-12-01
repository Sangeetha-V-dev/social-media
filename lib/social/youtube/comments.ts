import "server-only";

import type { AdapterContext, ExternalRef, NormalisedComment, Page, ReplyInput, SyncCursor } from "../types";

import { googleCall, googleRaw } from "./client";
import { YOUTUBE_API_BASE } from "./constants";
import { flattenYouTubeThreads, youtubeCommentSchema, youtubeCommentThreadListSchema } from "./mappers";

/**
 * YouTube comments (scope `youtube.force-ssl`). Checked 2026-11-29:
 * https://developers.google.com/youtube/v3/docs/commentThreads/list
 * https://developers.google.com/youtube/v3/docs/comments/setModerationStatus
 *
 * There is no push for comments: they are polled. Quota: list 1 unit; reply and moderation
 * 50 units each, out of 10,000 per day for the whole project.
 *
 * - hide   = `setModerationStatus=heldForReview` (unhide = `published`)
 * - delete = `setModerationStatus=rejected`. `comments.delete` exists, but the docs do not say
 *   that a channel owner may delete other people's comments with it (UNVERIFIED); rejecting
 *   is the documented moderation path.
 */

export async function fetchYouTubeComments(ctx: AdapterContext, cursor: SyncCursor): Promise<Page<NormalisedComment>> {
  const list = await googleCall(
    {
      method: "GET",
      url: `${YOUTUBE_API_BASE}/commentThreads`,
      pathTemplate: "/youtube/v3/commentThreads",
      query: {
        part: "snippet,replies",
        // One video, or every thread on the channel's videos.
        ...(cursor.externalPostId
          ? { videoId: cursor.externalPostId }
          : { allThreadsRelatedToChannelId: ctx.externalAccountId }),
        order: "time",
        textFormat: "plainText",
        maxResults: Math.min(cursor.limit ?? 100, 100),
        pageToken: cursor.cursor,
      },
      accessToken: ctx.accessToken,
      now: ctx.now,
    },
    youtubeCommentThreadListSchema,
  );
  const all = flattenYouTubeThreads(list, ctx.externalAccountId);
  const since = cursor.since;
  const items = since ? all.filter((comment) => comment.platformCreatedAt.getTime() > since.getTime()) : all;
  // Threads come newest first: when a page has nothing new, later pages have nothing new either.
  const exhausted = since !== null && all.length > 0 && items.length === 0;
  return { items, nextCursor: exhausted ? null : (list.nextPageToken ?? null) };
}

export async function replyToYouTubeComment(ctx: AdapterContext, input: ReplyInput): Promise<ExternalRef> {
  const reply = await googleCall(
    {
      method: "POST",
      url: `${YOUTUBE_API_BASE}/comments`,
      pathTemplate: "/youtube/v3/comments",
      query: { part: "snippet" },
      accessToken: ctx.accessToken,
      body: {
        type: "json",
        // Replies attach to the top-level comment. A reply's own id is `<parent>.<reply>`.
        value: { snippet: { parentId: input.externalCommentId.split(".")[0], textOriginal: input.text } },
      },
      commit: true,
      now: ctx.now,
    },
    youtubeCommentSchema.pick({ id: true }),
  );
  return {
    externalId: reply.id,
    url: `https://www.youtube.com/watch?v=${encodeURIComponent(input.externalPostId)}&lc=${encodeURIComponent(reply.id)}`,
  };
}

async function setModerationStatus(
  ctx: AdapterContext,
  id: string,
  moderationStatus: "heldForReview" | "published" | "rejected",
): Promise<void> {
  // Answers `204 No Content`.
  await googleRaw({
    method: "POST",
    url: `${YOUTUBE_API_BASE}/comments/setModerationStatus`,
    pathTemplate: "/youtube/v3/comments/setModerationStatus",
    query: { id, moderationStatus },
    accessToken: ctx.accessToken,
    now: ctx.now,
  });
}

export function setYouTubeCommentHidden(ctx: AdapterContext, id: string, hidden: boolean): Promise<void> {
  return setModerationStatus(ctx, id, hidden ? "heldForReview" : "published");
}

export function deleteYouTubeComment(ctx: AdapterContext, id: string): Promise<void> {
  return setModerationStatus(ctx, id, "rejected");
}
