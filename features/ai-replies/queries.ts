import "server-only";

import { isPlatformId, type PlatformId } from "@/config/platforms";
import { getAiStatusOrNull } from "@/features/ai-studio/queries";
import { requireWorkspacePermission, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { uuidSchema } from "@/lib/validations/common";

import {
  isSuggestionStatus,
  type PendingSuggestionDto,
  type ReplyAiStatusDto,
  type ReplySuggestionDto,
  type SuggestionTarget,
  type SuggestionTargetType,
} from "./types";

/**
 * Reads of AI reply suggestions, with the caller's session (Row Level Security applies) and
 * the workspace of the verified membership.
 *
 * A suggestion that can no longer be approved is not listed even before the cron job has
 * closed it: its reply window passed, its comment was deleted, or someone answered by hand
 * after the draft was written.
 */

const COLUMNS =
  "id, target_type, comment_id, conversation_id, suggested_text, final_text, status, created_at, expires_at";

type SuggestionRow = {
  id: string;
  target_type: string;
  comment_id: string | null;
  conversation_id: string | null;
  suggested_text: string;
  final_text: string | null;
  status: string;
  created_at: string;
  expires_at: string | null;
};

function toDto(row: SuggestionRow): ReplySuggestionDto | null {
  const targetType: SuggestionTargetType = row.target_type === "message" ? "message" : "comment";
  const targetId = targetType === "comment" ? row.comment_id : row.conversation_id;
  if (!targetId || !isSuggestionStatus(row.status)) return null;
  return {
    id: row.id,
    targetType,
    targetId,
    text: row.final_text ?? row.suggested_text,
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

function windowOpen(row: Pick<SuggestionRow, "expires_at">, now: Date): boolean {
  return row.expires_at === null || Date.parse(row.expires_at) > now.getTime();
}

function fail(event: string, ctx: WorkspaceContext, code: string | null | undefined): never {
  logger.error(event, { workspaceId: ctx.workspace.id, code: code ?? null });
  throw new Error("The reply suggestions could not be read.");
}

/**
 * What the "Suggest reply" control needs to know about AI. Null when the member's role may
 * not use AI: the control is then not rendered at all.
 */
export async function getReplyAiStatus(workspaceSlug: string): Promise<ReplyAiStatusDto | null> {
  const status = await getAiStatusOrNull(workspaceSlug);
  if (!status) return null;
  const outOfCredits = status.usage !== null && status.usage.remaining !== null && status.usage.remaining <= 0;
  return {
    available: status.available,
    synthetic: status.synthetic,
    disabledReason: !status.available
      ? (status.unavailableReason ?? "AI is not available right now.")
      : outOfCredits
        ? "This workspace has used all of its AI credits for this month."
        : null,
  };
}

const QUEUE_LIMIT = 50;

/**
 * The approval queue: drafts waiting for a reviewer, oldest first, each with the comment or
 * message it answers.
 */
export async function listPendingSuggestions(workspaceSlug: string): Promise<PendingSuggestionDto[]> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "engagement.read");
  const now = new Date();

  const { data: rows, error } = await ctx.supabase
    .from("ai_reply_suggestions")
    .select(COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .eq("status", "pending_approval")
    .order("created_at", { ascending: true })
    .limit(QUEUE_LIMIT);
  if (error) fail("ai_replies.queue_read_failed", ctx, error.code);
  const waiting = rows.filter((row) => windowOpen(row, now));
  if (waiting.length === 0) return [];

  const commentIds = waiting.flatMap((row) => (row.comment_id ? [row.comment_id] : []));
  const conversationIds = waiting.flatMap((row) => (row.conversation_id ? [row.conversation_id] : []));

  const [comments, conversations] = await Promise.all([
    commentIds.length > 0
      ? ctx.supabase
          .from("comments")
          .select("id, social_account_id, platform, author_name, body, status, updated_at")
          .eq("workspace_id", ctx.workspace.id)
          .in("id", commentIds)
      : null,
    conversationIds.length > 0
      ? ctx.supabase
          .from("conversations")
          .select("id, social_account_id, platform, participant_name, last_message_at, last_inbound_at")
          .eq("workspace_id", ctx.workspace.id)
          .in("id", conversationIds)
      : null,
  ]);
  if (comments?.error) fail("ai_replies.queue_comments_failed", ctx, comments.error.code);
  if (conversations?.error) fail("ai_replies.queue_conversations_failed", ctx, conversations.error.code);
  const commentsById = new Map((comments?.data ?? []).map((row) => [row.id, row]));
  const conversationsById = new Map((conversations?.data ?? []).map((row) => [row.id, row]));

  // The message being answered: the newest inbound message of each conversation.
  const inboundByConversation = new Map<string, string | null>();
  await Promise.all(
    [...conversationsById.keys()].map(async (conversationId) => {
      const { data } = await ctx.supabase
        .from("messages")
        .select("body")
        .eq("workspace_id", ctx.workspace.id)
        .eq("conversation_id", conversationId)
        .eq("direction", "inbound")
        .order("platform_created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      inboundByConversation.set(conversationId, data?.body ?? null);
    }),
  );

  const accountIds = [
    ...new Set([
      ...[...commentsById.values()].map((row) => row.social_account_id),
      ...[...conversationsById.values()].map((row) => row.social_account_id),
    ]),
  ];
  const accounts =
    accountIds.length > 0
      ? await ctx.supabase
          .from("social_accounts")
          .select("id, display_name")
          .eq("workspace_id", ctx.workspace.id)
          .in("id", accountIds)
      : null;
  if (accounts?.error) fail("ai_replies.queue_accounts_failed", ctx, accounts.error.code);
  const accountNames = new Map((accounts?.data ?? []).map((row) => [row.id, row.display_name]));

  const items: PendingSuggestionDto[] = [];
  for (const row of waiting) {
    const dto = toDto(row);
    if (!dto) continue;
    const created = Date.parse(row.created_at);

    let context: { platform: string; accountId: string; authorName: string | null; incomingText: string | null };
    if (row.comment_id) {
      const comment = commentsById.get(row.comment_id);
      // Deleted, or answered by hand after the draft was written: nothing to approve.
      if (!comment || comment.status === "deleted") continue;
      if (comment.status === "replied" && Date.parse(comment.updated_at) > created) continue;
      context = {
        platform: comment.platform,
        accountId: comment.social_account_id,
        authorName: comment.author_name,
        incomingText: comment.body,
      };
    } else if (row.conversation_id) {
      const conversation = conversationsById.get(row.conversation_id);
      if (!conversation) continue;
      const last = conversation.last_message_at ? Date.parse(conversation.last_message_at) : null;
      const inbound = conversation.last_inbound_at ? Date.parse(conversation.last_inbound_at) : null;
      if (last !== null && last > created && (inbound === null || last > inbound)) continue;
      context = {
        platform: conversation.platform,
        accountId: conversation.social_account_id,
        authorName: conversation.participant_name,
        incomingText: inboundByConversation.get(conversation.id) ?? null,
      };
    } else {
      continue;
    }
    if (!isPlatformId(context.platform)) continue;
    const platform: PlatformId = context.platform;

    items.push({
      ...dto,
      platform,
      accountName: accountNames.get(context.accountId) ?? "Account",
      authorName: context.authorName,
      incomingText: context.incomingText,
    });
  }
  return items;
}

/**
 * The draft that is waiting for the given comment or conversation, if any. Null for an id
 * that is not a UUID, belongs to another workspace, or has no open draft.
 */
export async function getSuggestionFor(
  workspaceSlug: string,
  target: SuggestionTarget,
): Promise<ReplySuggestionDto | null> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "engagement.read");
  if (!uuidSchema.safeParse(target.id).success) return null;

  const { data, error } = await ctx.supabase
    .from("ai_reply_suggestions")
    .select(COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .eq(target.type === "comment" ? "comment_id" : "conversation_id", target.id)
    .eq("status", "pending_approval")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) fail("ai_replies.suggestion_read_failed", ctx, error.code);
  if (!data || !windowOpen(data, new Date())) return null;
  return toDto(data);
}
