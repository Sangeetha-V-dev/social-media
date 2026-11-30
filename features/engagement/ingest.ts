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

/** Stable key for a conversation known only by the person's id (webhook deliveries). */
export function syntheticConversationId(participantExternalId: string): string {
  return `${SYNTHETIC_PREFIX}${participantExternalId}`;
}

type ConversationKey = { id: string; external_conversation_id: string; participant_name: string | null };

async function findConversation(
  db: EngagementDb,
  account: IngestAccount,
  input: ConversationInput,
): Promise<ConversationKey | null> {
  const columns = "id, external_conversation_id, participant_name";
  if (input.externalConversationId) {
    const { data, error } = await db
      .from("conversations")
      .select(columns)
      .eq("workspace_id", account.workspaceId)
      .eq("social_account_id", account.id)
      .eq("external_conversation_id", input.externalConversationId)
      .maybeSingle();
    check("conversations.find", error);
    if (data) return data;
  }
  if (input.participantExternalId) {
    const { data, error } = await db
      .from("conversations")
      .select(columns)
      .eq("workspace_id", account.workspaceId)
      .eq("social_account_id", account.id)
      .eq("participant_external_id", input.participantExternalId)
      .order("created_at", { ascending: true })
      .limit(1);
    check("conversations.find_by_participant", error);
    if (data?.[0]) return data[0];
  }
  return null;
}

/**
 * Finds the conversation with this person on this account, or creates it. A conversation
 * first seen through a webhook (no platform id) is matched by the person's id, and takes the
 * platform's id when the sync job later reads it.
 */
export async function ensureConversation(
  db: EngagementDb,
  account: IngestAccount,
  input: ConversationInput,
): Promise<{ id: string; created: boolean }> {
  const externalId =
    input.externalConversationId ??
    (input.participantExternalId ? syntheticConversationId(input.participantExternalId) : null);
  if (!externalId) throw new IngestError("conversations.no_key", null);

  const existing = await findConversation(db, account, input);
  if (existing) {
    const adoptExternalId =
      input.externalConversationId !== null &&
      existing.external_conversation_id.startsWith(SYNTHETIC_PREFIX) &&
      existing.external_conversation_id !== input.externalConversationId;
    const patch = {
      ...(input.participantName && input.participantName !== existing.participant_name
        ? { participant_name: input.participantName }
        : {}),
      ...(input.participantAvatarUrl ? { participant_avatar_url: input.participantAvatarUrl } : {}),
      ...(adoptExternalId && input.externalConversationId
        ? { external_conversation_id: input.externalConversationId }
        : {}),
    };
    if (Object.keys(patch).length > 0) {
      const { error } = await db
        .from("conversations")
        .update(patch)
        .eq("workspace_id", account.workspaceId)
        .eq("id", existing.id);
      // 23505: another row already holds the platform id. Keep this row as it is.
      if (error && error.code !== "23505") check("conversations.update", error);
    }
    return { id: existing.id, created: false };
  }

  const { data: created, error } = await db
    .from("conversations")
    .upsert(
      {
        workspace_id: account.workspaceId,
        social_account_id: account.id,
        platform: account.platform,
        external_conversation_id: externalId,
        participant_external_id: input.participantExternalId,
        participant_name: input.participantName ?? null,
        participant_avatar_url: input.participantAvatarUrl ?? null,
      },
      { onConflict: "social_account_id,external_conversation_id", ignoreDuplicates: true },
    )
    .select("id");
  check("conversations.insert", error);
  if (created?.[0]) return { id: created[0].id, created: true };

  // Lost a race with another delivery of the same conversation.
  const raced = await findConversation(db, account, { ...input, externalConversationId: externalId });
  if (!raced) throw new IngestError("conversations.missing_after_conflict", null);
  return { id: raced.id, created: false };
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
 * Inserts the message once and, when it is new, updates the conversation's summary columns:
 * last message, unread count, last inbound time and the reply window.
 */
export async function ingestMessage(
  db: EngagementDb,
  account: IngestAccount,
  conversationId: string,
  message: NormalisedMessage,
  options: IngestMessageOptions = {},
): Promise<IngestResult> {
  const inbound = message.direction === "inbound";
  const { data: created, error: insertError } = await db
    .from("messages")
    .upsert(
      {
        workspace_id: account.workspaceId,
        conversation_id: conversationId,
        external_message_id: message.externalMessageId,
        direction: message.direction,
        sender_type: inbound ? "contact" : (options.senderType ?? "member"),
        sent_by: inbound ? null : (options.sentBy ?? null),
        message_type: message.messageType,
        body: message.body,
        attachments: attachmentsJson(message),
        status: inbound ? "received" : "sent",
        platform_created_at: message.platformCreatedAt.toISOString(),
      },
      { onConflict: "conversation_id,external_message_id", ignoreDuplicates: true },
    )
    .select("id");
  check("messages.insert", insertError);

  const insertedId = created?.[0]?.id;
  if (!insertedId) {
    // Already stored (webhook echo of a message sent from this app, or a repeated delivery).
    if (!inbound && options.sentBy) {
      const { error } = await db
        .from("messages")
        .update({ sent_by: options.sentBy, sender_type: options.senderType ?? "member" })
        .eq("workspace_id", account.workspaceId)
        .eq("conversation_id", conversationId)
        .eq("external_message_id", message.externalMessageId)
        .is("sent_by", null);
      check("messages.update_sender", error);
    }
    const { data: existing, error } = await db
      .from("messages")
      .select("id")
      .eq("workspace_id", account.workspaceId)
      .eq("conversation_id", conversationId)
      .eq("external_message_id", message.externalMessageId)
      .maybeSingle();
    check("messages.find", error);
    if (!existing) throw new IngestError("messages.missing_after_conflict", null);
    // An earlier attempt may have stored the message and failed before the summary: finish it.
    await applyMessageToConversation(db, account, conversationId, message, { repair: true });
    return { id: existing.id, inserted: false };
  }

  await applyMessageToConversation(db, account, conversationId, message);
  return { id: insertedId, inserted: true };
}

async function applyMessageToConversation(
  db: EngagementDb,
  account: IngestAccount,
  conversationId: string,
  message: NormalisedMessage,
  options: { repair?: boolean } = {},
): Promise<void> {
  const { data: conversation, error: readError } = await db
    .from("conversations")
    .select("unread_count, last_message_at, last_inbound_at, status")
    .eq("workspace_id", account.workspaceId)
    .eq("id", conversationId)
    .maybeSingle();
  check("conversations.read", readError);
  if (!conversation) return;

  const at = message.platformCreatedAt.getTime();
  const lastMessageAt = conversation.last_message_at ? Date.parse(conversation.last_message_at) : null;
  const lastInboundAt = conversation.last_inbound_at ? Date.parse(conversation.last_inbound_at) : null;
  // Repair (the message was already stored): the summary is behind only when it is strictly
  // older than this message. Applying it a second time would count the message twice.
  if (options.repair && lastMessageAt !== null && at <= lastMessageAt) return;
  const isNewest = lastMessageAt === null || at >= lastMessageAt;
  const inbound = message.direction === "inbound";

  const patch: Database["public"]["Tables"]["conversations"]["Update"] = {};
  if (isNewest) {
    patch.last_message_at = message.platformCreatedAt.toISOString();
    patch.last_message_preview = buildMessagePreview(message);
  }
  if (inbound) {
    if (lastInboundAt === null || at > lastInboundAt) {
      patch.last_inbound_at = message.platformCreatedAt.toISOString();
      patch.reply_window_expires_at =
        computeReplyWindowExpiry(account.platform, message.platformCreatedAt)?.toISOString() ?? null;
    }
    // Older messages that arrive late (first sync, retries) are history, not unread mail.
    if (isNewest) {
      patch.unread_count = conversation.unread_count + 1;
      if (conversation.status === "closed") patch.status = "open";
    }
  } else if (isNewest && conversation.unread_count > 0) {
    // The account answered after the last inbound message: nothing is waiting.
    patch.unread_count = 0;
  }

  if (Object.keys(patch).length === 0) return;
  const { error } = await db
    .from("conversations")
    .update(patch)
    .eq("workspace_id", account.workspaceId)
    .eq("id", conversationId);
  check("conversations.apply_message", error);
}
