import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { PlatformId } from "@/config/platforms";
import type { NormalisedComment, NormalisedMessage } from "@/lib/social/types";
import type { Database, Json } from "@/types/database.types";

import { toSafeHref } from "./linkify";
import { computeReplyWindowExpiry } from "./reply-window";

/**
 * Idempotent writes of comments, conversations and messages, shared by webhook processing,
 * the sync job and the reply actions (docs/SECURITY_ARCHITECTURE.md section 11, rule 5).
 *
 * Every write is keyed on the platform's own id, so the same event can arrive any number of
 * times — by webhook, by polling, or both — and still gives one row.
 *
 * The caller passes a secret-key client and an `account` that came from the database (never
 * from request input): every statement is filtered by that account's `workspace_id`.
 */

export type EngagementDb = SupabaseClient<Database>;

/** A connected account, read from `social_accounts`. */
export type IngestAccount = {
  id: string;
  workspaceId: string;
  platform: PlatformId;
  externalAccountId: string;
};

export class IngestError extends Error {
  constructor(
    readonly step: string,
    readonly dbCode: string | null,
  ) {
    super(`Engagement write failed: ${step}`);
    this.name = "IngestError";
  }
}

type DbError = { code?: string | null } | null;

function check(step: string, error: DbError): void {
  if (error) throw new IngestError(step, error.code ?? null);
}

const PREVIEW_MAX = 140;

const ATTACHMENT_LABELS: Readonly<Record<string, string>> = {
  image: "Image",
  video: "Video",
  audio: "Audio message",
  file: "File",
  template: "Template message",
  system: "System message",
  text: "Message",
};

/** At most 140 characters (the column's check constraint counts code points). */
export function buildMessagePreview(message: Pick<NormalisedMessage, "body" | "messageType">): string {
  const text = message.body?.replace(/\s+/g, " ").trim() ?? "";
  if (text === "") return `[${ATTACHMENT_LABELS[message.messageType] ?? "Message"}]`;
  const points = Array.from(text);
  return points.length <= PREVIEW_MAX ? text : `${points.slice(0, PREVIEW_MAX - 1).join("")}…`;
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

export type IngestCommentOptions = {
  /** The member who wrote the reply in this app. */
  repliedBy?: string | null;
  /**
   * Whether `comment.isHidden` is the platform's real state. True for a comment read through
   * the API; false for a webhook, whose payload does not carry the flag.
   */
  trustHidden?: boolean;
  /**
   * Mark the parent comment as replied when this is the account's own comment (default).
   * False when the caller marks the comment that was really answered itself.
   */
  markParentReplied?: boolean;
};

export type IngestResult = { id: string; inserted: boolean };

async function findCommentId(db: EngagementDb, account: IngestAccount, externalCommentId: string): Promise<string | null> {
  const { data, error } = await db
    .from("comments")
    .select("id")
    .eq("workspace_id", account.workspaceId)
    .eq("social_account_id", account.id)
    .eq("external_comment_id", externalCommentId)
    .maybeSingle();
  check("comments.find", error);
  return data?.id ?? null;
}

async function findPostVariantId(db: EngagementDb, account: IngestAccount, externalPostId: string): Promise<string | null> {
  const { data, error } = await db
    .from("post_variants")
    .select("id")
    .eq("workspace_id", account.workspaceId)
    .eq("social_account_id", account.id)
    .eq("external_post_id", externalPostId)
    .limit(1);
  check("post_variants.find", error);
  return data?.[0]?.id ?? null;
}

/**
 * Inserts the comment, or refreshes the platform-owned columns of the existing row.
 * `status` and `assigned_to` belong to the team and are never overwritten here.
 */
export async function ingestComment(
  db: EngagementDb,
  account: IngestAccount,
  comment: NormalisedComment,
  options: IngestCommentOptions = {},
): Promise<IngestResult> {
  const [parentId, postVariantId] = await Promise.all([
    comment.externalParentId ? findCommentId(db, account, comment.externalParentId) : Promise.resolve(null),
    findPostVariantId(db, account, comment.externalPostId),
  ]);

  const { data: created, error: insertError } = await db
    .from("comments")
    .upsert(
      {
        workspace_id: account.workspaceId,
        social_account_id: account.id,
        post_variant_id: postVariantId,
        platform: account.platform,
        external_comment_id: comment.externalCommentId,
        external_post_id: comment.externalPostId,
        parent_comment_id: parentId,
        external_parent_id: comment.externalParentId,
        direction: comment.isOwn ? "outbound" : "inbound",
        author_external_id: comment.authorExternalId,
        author_name: comment.authorName,
        author_avatar_url: comment.authorAvatarUrl,
        body: comment.body,
        // The account's own comments need no attention.
        status: comment.isOwn ? "read" : "new",
        is_hidden: comment.isHidden,
        replied_by: comment.isOwn ? (options.repliedBy ?? null) : null,
        platform_created_at: comment.platformCreatedAt.toISOString(),
      },
      { onConflict: "social_account_id,external_comment_id", ignoreDuplicates: true },
    )
    .select("id");
  check("comments.insert", insertError);

  const insertedId = created?.[0]?.id;
  if (insertedId) {
    if (comment.isOwn && parentId && options.markParentReplied !== false) {
      await markCommentReplied(db, account, parentId, options.repliedBy ?? null);
    }
    return { id: insertedId, inserted: true };
  }

  // Already stored: refresh what the platform owns.
  const { data: updated, error: updateError } = await db
    .from("comments")
    .update({
      body: comment.body,
      ...(comment.authorName ? { author_name: comment.authorName } : {}),
      ...(comment.authorAvatarUrl ? { author_avatar_url: comment.authorAvatarUrl } : {}),
      ...(parentId ? { parent_comment_id: parentId } : {}),
      ...(postVariantId ? { post_variant_id: postVariantId } : {}),
      ...(options.trustHidden ? { is_hidden: comment.isHidden } : {}),
      ...(comment.isOwn && options.repliedBy ? { replied_by: options.repliedBy } : {}),
    })
    .eq("workspace_id", account.workspaceId)
    .eq("social_account_id", account.id)
    .eq("external_comment_id", comment.externalCommentId)
    .select("id");
  check("comments.update", updateError);

  const existingId = updated?.[0]?.id;
  if (!existingId) throw new IngestError("comments.missing_after_conflict", null);
  if (comment.isOwn && parentId && options.repliedBy && options.markParentReplied !== false) {
    await markCommentReplied(db, account, parentId, options.repliedBy);
  }
  return { id: existingId, inserted: false };
}

/** Marks an inbound comment as answered, unless the team archived it or it was deleted. */
export async function markCommentReplied(
  db: EngagementDb,
  account: Pick<IngestAccount, "workspaceId">,
  commentId: string,
  repliedBy: string | null,
): Promise<void> {
  const { error } = await db
    .from("comments")
    .update({ status: "replied", ...(repliedBy ? { replied_by: repliedBy } : {}) })
    .eq("workspace_id", account.workspaceId)
    .eq("id", commentId)
    .eq("direction", "inbound")
    .in("status", ["new", "read"]);
  check("comments.mark_replied", error);
}

/** The platform removed the comment. Returns false when the comment was never stored. */
export async function markCommentDeleted(
  db: EngagementDb,
  account: IngestAccount,
  externalCommentId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from("comments")
    .update({ status: "deleted" })
    .eq("workspace_id", account.workspaceId)
    .eq("social_account_id", account.id)
    .eq("external_comment_id", externalCommentId)
    .select("id");
  check("comments.mark_deleted", error);
  return (data?.length ?? 0) > 0;
}

export async function setCommentHiddenFlag(
  db: EngagementDb,
  account: IngestAccount,
  externalCommentId: string,
  hidden: boolean,
): Promise<boolean> {
  const { data, error } = await db
    .from("comments")
    .update({ is_hidden: hidden })
    .eq("workspace_id", account.workspaceId)
    .eq("social_account_id", account.id)
    .eq("external_comment_id", externalCommentId)
    .select("id");
  check("comments.set_hidden", error);
  return (data?.length ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Conversations and messages
// ---------------------------------------------------------------------------

export type ConversationInput = {
  /** The platform's conversation id. Webhooks do not carry one. */
  externalConversationId: string | null;
  participantExternalId: string | null;
  participantName?: string | null;
  participantAvatarUrl?: string | null;
};

const SYNTHETIC_PREFIX = "participant:";

/**
 * Stable key for a conversation known only by the person's id (webhook deliveries). The
 * database function `ensure_conversation` stores the same value.
 */
export function syntheticConversationId(participantExternalId: string): string {
  return `${SYNTHETIC_PREFIX}${participantExternalId}`;
}

/** Arguments left out of an RPC call fall back to the function's default (null). */
function optional<T>(value: T | null | undefined): T | undefined {
  return value === null || value === undefined || value === "" ? undefined : value;
}

/**
 * Finds the conversation with this person on this account, or creates it, in one database
 * call (`ensure_conversation`): there is one conversation per person and account, however many
 * deliveries arrive at the same time. A conversation first seen through a webhook (no platform
 * id) is matched by the person's id, and takes the platform's id when the sync job later reads
 * it.
 */
export async function ensureConversation(
  db: EngagementDb,
  account: IngestAccount,
  input: ConversationInput,
): Promise<{ id: string; created: boolean }> {
  if (!input.externalConversationId && !input.participantExternalId) {
    throw new IngestError("conversations.no_key", null);
  }

  const { data, error } = await db.rpc("ensure_conversation", {
    p_workspace_id: account.workspaceId,
    p_social_account_id: account.id,
    p_external_conversation_id: optional(input.externalConversationId),
    p_participant_external_id: optional(input.participantExternalId),
    p_participant_name: optional(input.participantName),
    p_participant_avatar_url: optional(input.participantAvatarUrl),
  });
  check("conversations.ensure", error);

  const row = data?.[0];
  if (!row) throw new IngestError("conversations.ensure_returned_nothing", null);
  return { id: row.conversation_id, created: row.created };
}

export type IngestMessageOptions = {
  /** The member who sent the message from this app. */
  sentBy?: string | null;
  senderType?: "member" | "automation";
};

function attachmentsJson(message: NormalisedMessage): NonNullable<Json> {
  return message.attachments.map((attachment) => ({
    type: attachment.type,
    // Only http(s) URLs are kept; anything else could not be opened safely.
    url: attachment.url ? toSafeHref(attachment.url) : null,
  }));
}

/**
 * Stores the message once and moves the conversation's summary columns (last message, unread
 * count, last inbound time, reply window) in the same transaction (`ingest_message`).
 *
 * - A message that is already stored changes nothing, so a repeated delivery never counts twice.
 * - The unread count is incremented in the database, so two deliveries at the same time cannot
 *   lose one; the preview only advances when this message is at least as new as the newest
 *   one stored. An older message that arrives late (first sync, retries) is history.
 * - Either the message and the summary are both written or neither is: there is no half-done
 *   state for a retry to repair.
 */
export async function ingestMessage(
  db: EngagementDb,
  account: IngestAccount,
  conversationId: string,
  message: NormalisedMessage,
  options: IngestMessageOptions = {},
): Promise<IngestResult> {
  const inbound = message.direction === "inbound";
  const { data, error } = await db.rpc("ingest_message", {
    p_workspace_id: account.workspaceId,
    p_conversation_id: conversationId,
    p_external_message_id: message.externalMessageId,
    p_direction: message.direction,
    p_message_type: message.messageType,
    p_platform_created_at: message.platformCreatedAt.toISOString(),
    p_preview: buildMessagePreview(message),
    p_body: message.body ?? undefined,
    p_attachments: attachmentsJson(message),
    // The reply window depends on the platform's messaging policy, which lives in the app.
    p_reply_window_expires_at: inbound
      ? (computeReplyWindowExpiry(account.platform, message.platformCreatedAt)?.toISOString() ?? undefined)
      : undefined,
    p_sender_type: inbound ? undefined : (options.senderType ?? "member"),
    p_sent_by: inbound ? undefined : optional(options.sentBy),
  });
  check("messages.ingest", error);

  const row = data?.[0];
  if (!row) throw new IngestError("messages.ingest_returned_nothing", null);
  return { id: row.message_id, inserted: row.inserted };
}
