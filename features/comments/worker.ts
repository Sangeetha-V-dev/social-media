import "server-only";

import { IngestError, ingestComment, markCommentReplied, type IngestAccount } from "@/features/engagement/ingest";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Server-side writes for the comment actions. `comments` rows can be inserted, and
 * `is_hidden` / `replied_by` changed, only with the secret key, so these run here after the
 * action has checked the session, the membership, the permission and the input.
 *
 * Every function takes ids that the action read from the database under Row Level Security,
 * and filters by that workspace id again.
 */

export type RecordReplyInput = {
  account: IngestAccount;
  /** The comment the member answered. */
  answeredCommentId: string;
  /** The top-level comment of the thread: the stored reply hangs under it. */
  threadExternalCommentId: string;
  externalPostId: string;
  /** The id the platform gave the new reply. */
  externalReplyId: string;
  text: string;
  userId: string;
  /** Display name of the connected account, shown as the author. */
  accountName: string;
  now: Date;
};

/** Stores a reply the platform has accepted and marks the answered comment as replied. */
export async function recordCommentReply(input: RecordReplyInput): Promise<{ id: string }> {
  const admin = createAdminClient();
  const stored = await ingestComment(
    admin,
    input.account,
    {
      externalCommentId: input.externalReplyId,
      externalPostId: input.externalPostId,
      externalParentId: input.threadExternalCommentId,
      authorExternalId: input.account.externalAccountId,
      authorName: input.accountName,
      authorAvatarUrl: null,
      body: input.text,
      isHidden: false,
      isOwn: true,
      platformCreatedAt: input.now,
    },
    // The comment that was answered is marked below; the thread root only when it is that comment.
    { repliedBy: input.userId, markParentReplied: false },
  );
  await markCommentReplied(admin, input.account, input.answeredCommentId, input.userId);
  return { id: stored.id };
}

type CommentRef = { workspaceId: string; commentId: string };

export async function recordCommentHidden(ref: CommentRef, hidden: boolean): Promise<void> {
  const { error } = await createAdminClient()
    .from("comments")
    .update({ is_hidden: hidden })
    .eq("workspace_id", ref.workspaceId)
    .eq("id", ref.commentId);
  if (error) throw new IngestError("comments.record_hidden", error.code ?? null);
}

/** The comment is gone from the platform: it and its stored replies leave the lists. */
export async function recordCommentDeleted(ref: CommentRef): Promise<void> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("comments")
    .update({ status: "deleted" })
    .eq("workspace_id", ref.workspaceId)
    .eq("id", ref.commentId);
  if (error) throw new IngestError("comments.record_deleted", error.code ?? null);

  // Platforms remove the replies together with their parent.
  const { error: repliesError } = await admin
    .from("comments")
    .update({ status: "deleted" })
    .eq("workspace_id", ref.workspaceId)
    .eq("parent_comment_id", ref.commentId);
  if (repliesError) throw new IngestError("comments.record_deleted_replies", repliesError.code ?? null);
}
