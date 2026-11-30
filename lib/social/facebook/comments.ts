import "server-only";

import { SocialApiError } from "../errors";
import { metaIdSchema, metaNextCursor, metaSuccessSchema } from "../meta-shared/graph";
import type { AdapterContext, ExternalRef, NormalisedComment, Page, ReplyInput, SyncCursor } from "../types";

import { facebookCall } from "./client";
import { facebookCommentListSchema, mapFacebookComment } from "./mappers";

/**
 * Comments on Page posts (checked 2026-11-29):
 * https://developers.facebook.com/docs/graph-api/reference/object/comments/
 * https://developers.facebook.com/docs/graph-api/reference/comment/
 * Needs `pages_read_engagement` + `pages_read_user_content` to read and
 * `pages_manage_engagement` to reply, hide or delete.
 */

const COMMENT_FIELDS = "id,message,created_time,from{id,name},parent{id},is_hidden";

export async function fetchFacebookComments(
  ctx: AdapterContext,
  cursor: SyncCursor,
): Promise<Page<NormalisedComment>> {
  if (!cursor.externalPostId) {
    throw new SocialApiError({
      category: "validation",
      platform: "facebook",
      code: "post_id_required",
      message: "Facebook comments are read per post.",
    });
  }
  const list = await facebookCall(
    {
      method: "GET",
      path: `/${cursor.externalPostId}/comments`,
      pathTemplate: "/{post-id}/comments",
      accessToken: ctx.accessToken,
      // `stream` returns replies too, in one flat list.
      query: { fields: COMMENT_FIELDS, filter: "stream", limit: cursor.limit ?? 50, after: cursor.cursor },
      now: ctx.now,
    },
    facebookCommentListSchema,
  );
  const items: NormalisedComment[] = [];
  for (const raw of list.data) {
    const comment = mapFacebookComment(raw, cursor.externalPostId, ctx.externalAccountId);
    if (!comment) continue;
    if (cursor.since && comment.platformCreatedAt.getTime() <= cursor.since.getTime()) continue;
    items.push(comment);
  }
  return { items, nextCursor: metaNextCursor(list.paging) };
}

export async function replyToFacebookComment(ctx: AdapterContext, input: ReplyInput): Promise<ExternalRef> {
  const reply = await facebookCall(
    {
      method: "POST",
      path: `/${input.externalCommentId}/comments`,
      pathTemplate: "/{comment-id}/comments",
      accessToken: ctx.accessToken,
      form: { message: input.text },
      commit: true,
      now: ctx.now,
    },
    metaIdSchema,
  );
  return { externalId: reply.id, url: null };
}

export async function setFacebookCommentHidden(ctx: AdapterContext, id: string, hidden: boolean): Promise<void> {
  await facebookCall(
    {
      method: "POST",
      path: `/${id}`,
      pathTemplate: "/{comment-id}",
      accessToken: ctx.accessToken,
      form: { is_hidden: String(hidden) },
      now: ctx.now,
    },
    metaSuccessSchema,
  );
}

export async function deleteFacebookComment(ctx: AdapterContext, id: string): Promise<void> {
  await facebookCall(
    { method: "DELETE", path: `/${id}`, pathTemplate: "/{comment-id}", accessToken: ctx.accessToken, now: ctx.now },
    metaSuccessSchema,
  );
}
