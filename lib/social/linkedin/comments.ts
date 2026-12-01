import "server-only";

import { SocialApiError, notSupportedError } from "../errors";
import type { AdapterContext, ExternalRef, NormalisedComment, Page, ReplyInput, SyncCursor } from "../types";

import { linkedinCall, linkedinRaw } from "./client";
import { encodeUrn, isLinkedInOrganization } from "./constants";
import { linkedinCommentListSchema, linkedinCreatedCommentSchema, mapLinkedInComment } from "./mappers";

/**
 * Comments on Company Page posts (checked 2026-11-29):
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/comments-api
 *
 * Company Pages only, with the Community Management API scopes `r_organization_social_feed`
 * and `w_organization_social_feed`. A member profile cannot read comments (the member read
 * scopes are closed), so every function here refuses a member account.
 * LinkedIn has no hide-comment endpoint, so there is no `setCommentHidden`.
 */

const PAGE_SIZE = 50;

function assertOrganization(ctx: AdapterContext): void {
  if (!isLinkedInOrganization(ctx.externalAccountId)) {
    throw notSupportedError("linkedin", "comments on a member profile (LinkedIn offers them for Company Pages only)");
  }
}

/** `urn:li:comment:(<thread urn>,<id>)` → its two parts. */
export function parseLinkedInCommentUrn(urn: string): { threadUrn: string; id: string } | null {
  const match = /^urn:li:comment:\((.+),([^,()]+)\)$/.exec(urn);
  return match?.[1] && match[2] ? { threadUrn: match[1], id: match[2] } : null;
}

export async function fetchLinkedInComments(ctx: AdapterContext, cursor: SyncCursor): Promise<Page<NormalisedComment>> {
  assertOrganization(ctx);
  if (!cursor.externalPostId) {
    throw new SocialApiError({
      category: "validation",
      platform: "linkedin",
      code: "post_id_required",
      message: "LinkedIn comments are read per post.",
    });
  }
  const start = cursor.cursor && /^\d+$/.test(cursor.cursor) ? Number(cursor.cursor) : 0;
  const count = Math.min(cursor.limit ?? PAGE_SIZE, 100);
  const list = await linkedinCall(
    {
      method: "GET",
      path: `/rest/socialActions/${encodeUrn(cursor.externalPostId)}/comments?start=${start}&count=${count}`,
      pathTemplate: "/rest/socialActions/{post-urn}/comments",
      accessToken: ctx.accessToken,
      now: ctx.now,
    },
    linkedinCommentListSchema,
  );
  const items: NormalisedComment[] = [];
  for (const raw of list.elements) {
    const comment = mapLinkedInComment(raw, cursor.externalPostId, ctx.externalAccountId);
    if (!comment) continue;
    if (cursor.since && comment.platformCreatedAt.getTime() <= cursor.since.getTime()) continue;
    items.push(comment);
  }
  return { items, nextCursor: list.elements.length === count ? String(start + count) : null };
}

/**
 * Replies as the Company Page. `input.externalCommentId` is the comment URN.
 * UNVERIFIED detail: the docs say a reply is posted to the parent comment's `socialActions`
 * with `parentComment` set; the exact value expected in `object` should be confirmed on staging.
 */
export async function replyToLinkedInComment(ctx: AdapterContext, input: ReplyInput): Promise<ExternalRef> {
  assertOrganization(ctx);
  const pathTemplate = "/rest/socialActions/{comment-urn}/comments";
  const response = await linkedinRaw({
    method: "POST",
    path: `/rest/socialActions/${encodeUrn(input.externalCommentId)}/comments`,
    pathTemplate,
    accessToken: ctx.accessToken,
    json: {
      actor: ctx.externalAccountId,
      object: input.externalPostId,
      parentComment: input.externalCommentId,
      message: { text: input.text },
    },
    commit: true,
    now: ctx.now,
  });
  const body = linkedinCreatedCommentSchema.safeParse(response.json);
  const externalId = (body.success ? body.data.commentUrn : undefined) ?? response.headers.get("x-restli-id");
  if (!externalId) {
    throw new SocialApiError({
      category: "platform",
      platform: "linkedin",
      code: "unexpected_response",
      httpStatus: response.status,
      endpoint: pathTemplate,
      outcomeUnknown: true,
      message: "LinkedIn accepted the reply but did not return its id.",
    });
  }
  return { externalId, url: null };
}

/**
 * Deletes a comment as the Company Page. `id` is the comment URN.
 * UNVERIFIED detail: the docs show the post's share/ugcPost URN in the path; the thread URN
 * inside the comment URN is used here because `deleteComment` receives only the comment id.
 */
export async function deleteLinkedInComment(ctx: AdapterContext, id: string): Promise<void> {
  assertOrganization(ctx);
  const parts = parseLinkedInCommentUrn(id);
  if (!parts) {
    throw new SocialApiError({
      category: "validation",
      platform: "linkedin",
      code: "invalid_comment_id",
      message: "This is not a LinkedIn comment id.",
    });
  }
  await linkedinRaw({
    method: "DELETE",
    path: `/rest/socialActions/${encodeUrn(parts.threadUrn)}/comments/${encodeURIComponent(parts.id)}?actor=${encodeUrn(ctx.externalAccountId)}`,
    pathTemplate: "/rest/socialActions/{post-urn}/comments/{comment-id}",
    accessToken: ctx.accessToken,
    now: ctx.now,
  });
}
