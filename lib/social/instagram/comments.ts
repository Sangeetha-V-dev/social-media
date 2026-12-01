import "server-only";

import { SocialApiError } from "../errors";
import { metaIdSchema, metaNextCursor, metaSuccessSchema } from "../meta-shared/graph";
import type { AdapterContext, ExternalRef, NormalisedComment, Page, ReplyInput, SyncCursor } from "../types";

import { instagramCall } from "./client";
import { flattenInstagramComments, instagramCommentListSchema } from "./mappers";

/**
 * Instagram comments (needs `instagram_business_manage_comments`). Checked 2026-11-29:
 * https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media/comments
 * The API returns top-level comments newest first, at most 50 per page, with no time filter.
 * A reply to a reply attaches to the top-level comment. Hidden comments cannot be replied to.
 */

const REPLY_FIELDS = "id,text,timestamp,username,from,parent_id,hidden";
const COMMENT_FIELDS = `${REPLY_FIELDS},replies{${REPLY_FIELDS}}`;

export async function fetchInstagramComments(ctx: AdapterContext, cursor: SyncCursor): Promise<Page<NormalisedComment>> {
  if (!cursor.externalPostId) {
    throw new SocialApiError({
      category: "validation",
      platform: "instagram",
      code: "post_id_required",
      message: "Instagram comments are read per post.",
    });
  }
  const list = await instagramCall(
    {
      method: "GET",
      path: `/${cursor.externalPostId}/comments`,
      pathTemplate: "/{media-id}/comments",
      accessToken: ctx.accessToken,
      query: { fields: COMMENT_FIELDS, limit: Math.min(cursor.limit ?? 50, 50), after: cursor.cursor },
      now: ctx.now,
    },
    instagramCommentListSchema,
  );
  const all = flattenInstagramComments(list.data, cursor.externalPostId, ctx.externalAccountId);
  const since = cursor.since;
  const items = since ? all.filter((comment) => comment.platformCreatedAt.getTime() > since.getTime()) : all;
  // Newest first: once a whole page is older than `since`, later pages are older still.
  const exhausted = since !== null && all.length > 0 && items.length === 0;
  return { items, nextCursor: exhausted ? null : metaNextCursor(list.paging) };
}

export async function replyToInstagramComment(ctx: AdapterContext, input: ReplyInput): Promise<ExternalRef> {
  const reply = await instagramCall(
    {
      method: "POST",
      path: `/${input.externalCommentId}/replies`,
      pathTemplate: "/{comment-id}/replies",
      accessToken: ctx.accessToken,
      form: { message: input.text },
      commit: true,
      now: ctx.now,
    },
    metaIdSchema,
  );
  return { externalId: reply.id, url: null };
}

export async function setInstagramCommentHidden(ctx: AdapterContext, id: string, hidden: boolean): Promise<void> {
  await instagramCall(
    {
      method: "POST",
      path: `/${id}`,
      pathTemplate: "/{comment-id}",
      accessToken: ctx.accessToken,
      form: { hide: String(hidden) },
      now: ctx.now,
    },
    metaSuccessSchema,
  );
}

export async function deleteInstagramComment(ctx: AdapterContext, id: string): Promise<void> {
  await instagramCall(
    { method: "DELETE", path: `/${id}`, pathTemplate: "/{comment-id}", accessToken: ctx.accessToken, now: ctx.now },
    metaSuccessSchema,
  );
}
