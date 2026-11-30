import "server-only";

import { PAGINATION } from "@/config/limits";
import { isPlatformId, type PlatformId } from "@/config/platforms";
import { resolveEngagementCapabilities } from "@/features/engagement/capabilities";
import { decodeCursor, encodeCursor, keysetAfter } from "@/features/engagement/cursor";
import { toSafeHref, toSafeImageSrc } from "@/features/engagement/linkify";
import { requireWorkspacePermission, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { FACEBOOK_LIMITS } from "@/lib/social/facebook/constants";
import { INSTAGRAM_LIMITS } from "@/lib/social/instagram/constants";
import { uuidSchema } from "@/lib/validations/common";

import { conversationFiltersSchema } from "./schemas";
import {
  CONVERSATION_STATUSES,
  MESSAGE_TYPES,
  type ConversationAccountDto,
  type ConversationDto,
  type ConversationFilters,
  type ConversationListDto,
  type ConversationStatus,
  type MessageAttachmentDto,
  type MessageDto,
  type MessageType,
} from "./types";

/*
 * Reads use the user-session client, so Row Level Security applies; every query also filters
 * by the workspace id of the verified membership.
 */

/** Messages loaded with a conversation: the most recent ones. */
export const THREAD_MESSAGE_LIMIT = 50;

/** The platform's documented limit of one text message. */
export function messageTextLimit(platform: PlatformId): ConversationDto["textLimit"] {
  if (platform === "instagram") return { max: INSTAGRAM_LIMITS.maxMessageBytes, unit: "bytes" };
  if (platform === "facebook") return { max: FACEBOOK_LIMITS.maxMessageLength, unit: "characters" };
  return null;
}

function toStatus(value: string): ConversationStatus {
  return (CONVERSATION_STATUSES as readonly string[]).includes(value) ? (value as ConversationStatus) : "open";
}

function toMessageType(value: unknown): MessageType {
  return typeof value === "string" && (MESSAGE_TYPES as readonly string[]).includes(value)
    ? (value as MessageType)
    : "file";
}

const MESSAGE_STATUSES = ["received", "queued", "sent", "delivered", "read", "failed"] as const;

function toMessageStatus(value: string): MessageDto["status"] {
  return (MESSAGE_STATUSES as readonly string[]).includes(value) ? (value as MessageDto["status"]) : "sent";
}

/** `messages.attachments` is JSON written by the server from platform data: still read defensively. */
function toAttachments(value: unknown): MessageAttachmentDto[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): MessageAttachmentDto[] => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    return [
      {
        type: toMessageType(record.type),
        url: typeof record.url === "string" ? toSafeHref(record.url) : null,
      },
    ];
  });
}

type AccountRow = {
  id: string;
  platform: string;
  display_name: string;
  username: string | null;
  avatar_url: string | null;
  capabilities: unknown;
};

async function loadAccounts(ctx: WorkspaceContext, ids: readonly string[]): Promise<Map<string, AccountRow>> {
  const accounts = new Map<string, AccountRow>();
  if (ids.length === 0) return accounts;
  const { data, error } = await ctx.supabase
    .from("social_accounts")
    .select("id, platform, display_name, username, avatar_url, capabilities")
    .eq("workspace_id", ctx.workspace.id)
    .in("id", [...new Set(ids)]);
  if (error) {
    logger.error("Inbox accounts query failed", { code: error.code, message: error.message });
    throw new Error("Inbox accounts query failed");
  }
  for (const row of data) accounts.set(row.id, row);
  return accounts;
}

/**
 * Conversations, most recent message first.
 *
 * @param filters Untrusted (search params): anything invalid is ignored. Default status: open.
 * @param cursor  `nextCursor` of the previous page.
 */
export async function listConversations(
  workspaceSlug: string,
  filters: ConversationFilters = {},
  cursor?: string | null,
): Promise<ConversationListDto> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "engagement.read");
  const parsed = conversationFiltersSchema.safeParse(filters);
  const { status = "open", accountId } = parsed.success ? parsed.data : {};
  const limit = PAGINATION.defaultLimit;

  let query = ctx.supabase
    .from("conversations")
    .select(
      "id, social_account_id, platform, participant_name, participant_avatar_url, status, unread_count, last_message_at, last_message_preview, assigned_to",
    )
    .eq("workspace_id", ctx.workspace.id)
    .eq("status", status)
    // A conversation without any message has nothing to show yet.
    .not("last_message_at", "is", null);
  if (accountId) query = query.eq("social_account_id", accountId);

  const after = decodeCursor(cursor);
  // The plain bound lets the index skip everything before the cursor; the `or` breaks ties.
  if (after) query = query.lte("last_message_at", after.at).or(keysetAfter("last_message_at", after));

  const { data, error } = await query
    .order("last_message_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (error) {
    logger.error("Conversation list failed", { code: error.code, message: error.message });
    throw new Error("Conversation list failed");
  }

  const rows = data.slice(0, limit);
  const last = rows.at(-1);
  const nextCursor =
    data.length > limit && last?.last_message_at ? encodeCursor(last.last_message_at, last.id) : null;

  const accounts = await loadAccounts(
    ctx,
    rows.map((row) => row.social_account_id),
  );

  return {
    items: rows.flatMap((row) => {
      const account = accounts.get(row.social_account_id);
      if (!account || !isPlatformId(account.platform)) return [];
      return [
        {
          id: row.id,
          platform: account.platform,
          accountName: account.display_name,
          participantName: row.participant_name,
          participantAvatarUrl: toSafeImageSrc(row.participant_avatar_url),
          status: toStatus(row.status),
          unreadCount: row.unread_count,
          lastMessageAt: row.last_message_at,
          lastMessagePreview: row.last_message_preview,
          assignedTo: row.assigned_to,
        },
      ];
    }),
    nextCursor,
  };
}

/**
 * One conversation with its most recent messages (oldest first). Null when it does not exist
 * in this workspace (or the id is not a UUID).
 */
export async function getConversation(workspaceSlug: string, conversationId: string): Promise<ConversationDto | null> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "engagement.read");
  const id = uuidSchema.safeParse(conversationId);
  if (!id.success) return null;

  const { data: row, error } = await ctx.supabase
    .from("conversations")
    .select(
      "id, social_account_id, platform, participant_name, participant_avatar_url, status, unread_count, assigned_to, last_message_at, last_inbound_at, created_at",
    )
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", id.data)
    .maybeSingle();
  if (error) {
    logger.error("Conversation query failed", { code: error.code, message: error.message });
    throw new Error("Conversation query failed");
  }
  if (!row) return null;

  const [messages, accounts] = await Promise.all([
    ctx.supabase
      .from("messages")
      .select(
        "id, direction, sender_type, sent_by, message_type, body, attachments, status, platform_created_at, created_at",
      )
      .eq("workspace_id", ctx.workspace.id)
      .eq("conversation_id", row.id)
      .order("platform_created_at", { ascending: false, nullsFirst: true })
      .order("created_at", { ascending: false })
      .limit(THREAD_MESSAGE_LIMIT + 1),
    loadAccounts(ctx, [row.social_account_id]),
  ]);
  if (messages.error) {
    logger.error("Message list failed", { code: messages.error.code, message: messages.error.message });
    throw new Error("Message list failed");
  }

  const accountRow = accounts.get(row.social_account_id);
  if (!accountRow || !isPlatformId(accountRow.platform)) return null;
  const platform = accountRow.platform;

  const account: ConversationAccountDto = {
    id: accountRow.id,
    platform,
    displayName: accountRow.display_name,
    username: accountRow.username,
    avatarUrl: toSafeImageSrc(accountRow.avatar_url),
  };
  const capabilities = resolveEngagementCapabilities(platform, accountRow.capabilities);

  const recent = messages.data.slice(0, THREAD_MESSAGE_LIMIT).reverse();

  return {
    id: row.id,
    platform,
    account,
    participantName: row.participant_name,
    participantAvatarUrl: toSafeImageSrc(row.participant_avatar_url),
    status: toStatus(row.status),
    unreadCount: row.unread_count,
    assignedTo: row.assigned_to,
    lastMessageAt: row.last_message_at,
    lastInboundAt: row.last_inbound_at,
    createdAt: row.created_at,
    send: capabilities.messaging.send,
    textLimit: messageTextLimit(platform),
    messages: recent.map((message) => ({
      id: message.id,
      direction: message.direction === "outbound" ? "outbound" : "inbound",
      senderType:
        message.sender_type === "member" || message.sender_type === "automation" ? message.sender_type : "contact",
      sentBy: message.sent_by,
      messageType: toMessageType(message.message_type),
      body: message.body,
      attachments: toAttachments(message.attachments),
      status: toMessageStatus(message.status),
      sentAt: message.platform_created_at ?? message.created_at,
    })),
    hasOlderMessages: messages.data.length > THREAD_MESSAGE_LIMIT,
  };
}

/** How many open or pending conversations have unread messages. */
export async function countUnread(workspaceSlug: string): Promise<number> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "engagement.read");

  const { count, error } = await ctx.supabase
    .from("conversations")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", ctx.workspace.id)
    .in("status", ["open", "pending"])
    .gt("unread_count", 0);
  if (error) {
    logger.error("Unread count failed", { code: error.code, message: error.message });
    throw new Error("Unread count failed");
  }
  return count ?? 0;
}
