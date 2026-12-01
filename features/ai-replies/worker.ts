import "server-only";

import { PLATFORMS, isPlatformId, type PlatformId } from "@/config/platforms";
import { resolveEngagementCapabilities } from "@/features/engagement/capabilities";
import { ingestComment, ingestMessage, markCommentReplied, type EngagementDb } from "@/features/engagement/ingest";
import { describePlatformError, type PlatformFailure } from "@/features/engagement/platform-errors";
import { describeReplyWindow, getReplyWindowState } from "@/features/engagement/reply-window";
import { messageTextLimit } from "@/features/inbox/queries";
import { isAIError, isAIUnavailableError } from "@/lib/ai/errors";
import { classifySentimentBatch } from "@/lib/ai/features";
import { AI_INPUT_LIMITS } from "@/lib/ai/guardrails";
import { getAIAvailability } from "@/lib/ai/registry";
import type { AIProvider } from "@/lib/ai/types";
import {
  generationRecordFromError,
  generationRecordFromResult,
  recordGeneration,
  type GenerationRecord,
  type TrustedAIContext,
} from "@/lib/ai/usage";
import { logActivity } from "@/lib/audit/log";
import { logger } from "@/lib/logger";
import { toSocialApiError } from "@/lib/social/errors";
import { getAdapterContext } from "@/lib/social/oauth/tokens";
import { getAdapter as getRegisteredAdapter } from "@/lib/social/registry";
import type { AdapterContext, SocialAdapter } from "@/lib/social/types";
import { createAdminClient } from "@/lib/supabase/admin";

import type { SuggestionTarget } from "./types";

/**
 * Server-side work of AI reply suggestions, with the secret key (Row Level Security does not
 * apply here, so every statement filters by a workspace id that the caller verified).
 *
 * THE RULE OF THIS FILE: `sendApprovedSuggestion` is the only place an AI-written reply
 * reaches a platform, and it sends only a row that is `approved` and carries the reviewer
 * who approved it. The status moves to `approved` only through a user-session update that
 * the database guards (`ai_reply_suggestions_guard` stamps `reviewed_by`). There is no
 * auto-send path.
 */

export type AiRepliesDeps = {
  admin?: EngagementDb;
  now?: () => Date;
  /** Adapter lookup. Defaults to the registry. */
  getAdapter?: (platform: PlatformId) => SocialAdapter;
  /** Token loading. Defaults to `getAdapterContext`. */
  getContext?: (ref: { socialAccountId: string; workspaceId: string }) => Promise<AdapterContext>;
};

const SUGGESTION_COLUMNS =
  "id, workspace_id, target_type, comment_id, conversation_id, suggested_text, final_text, status, reviewed_by, created_at, expires_at";

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export type CreateSuggestionInput = {
  /** From the verified membership of the calling action. */
  workspaceId: string;
  /** Read under Row Level Security by the calling action. */
  target: SuggestionTarget;
  aiGenerationId: string | null;
  /** AI output that passed the guardrails of lib/ai. Stored as plain text. */
  text: string;
  /** End of the platform's reply window, when it has one. */
  expiresAt: string | null;
};

/**
 * Stores a draft as `pending_approval`. An older draft for the same target that is still
 * waiting is closed as `expired`: only the newest draft can be approved.
 * `ai_reply_suggestions` has no insert grant for users, so this runs with the secret key.
 */
export async function createSuggestion(
  input: CreateSuggestionInput,
  deps: AiRepliesDeps = {},
): Promise<{ id: string; createdAt: string }> {
  const admin = deps.admin ?? createAdminClient();
  const column = input.target.type === "comment" ? "comment_id" : "conversation_id";

  const { error: closeError } = await admin
    .from("ai_reply_suggestions")
    .update({ status: "expired" })
    .eq("workspace_id", input.workspaceId)
    .eq(column, input.target.id)
    .eq("status", "pending_approval");
  if (closeError) {
    logger.error("ai_replies.supersede_failed", { code: closeError.code });
    throw new Error("The reply suggestion could not be saved.");
  }

  const { data, error } = await admin
    .from("ai_reply_suggestions")
    .insert({
      workspace_id: input.workspaceId,
      target_type: input.target.type === "comment" ? "comment" : "message",
      comment_id: input.target.type === "comment" ? input.target.id : null,
      conversation_id: input.target.type === "conversation" ? input.target.id : null,
      ai_generation_id: input.aiGenerationId,
      suggested_text: input.text,
      status: "pending_approval",
      expires_at: input.expiresAt,
    })
    .select("id, created_at")
    .maybeSingle();
  if (error || !data) {
    logger.error("ai_replies.insert_failed", { code: error?.code ?? null });
    throw new Error("The reply suggestion could not be saved.");
  }
  return { id: data.id, createdAt: data.created_at };
}

/** Closes one waiting suggestion whose reply window has passed. */
export async function markSuggestionExpired(
  ref: { workspaceId: string; suggestionId: string },
  deps: AiRepliesDeps = {},
): Promise<void> {
  const admin = deps.admin ?? createAdminClient();
  const { error } = await admin
    .from("ai_reply_suggestions")
    .update({ status: "expired" })
    .eq("workspace_id", ref.workspaceId)
    .eq("id", ref.suggestionId)
    .eq("status", "pending_approval");
  if (error) logger.error("ai_replies.expire_failed", { code: error.code });
}

// ---------------------------------------------------------------------------
// Send (approved suggestions only)
// ---------------------------------------------------------------------------

export type SendOutcome =
  | { status: "sent" }
  /** The suggestion is now `failed`. `failure` is what to tell the reviewer. */
  | { status: "failed"; failure: PlatformFailure }
  /** Nothing was sent and nothing changed: the row is missing or was not approved by a person. */
  | { status: "refused"; reason: "not_found" | "not_approved" };

type SuggestionRef = { workspaceId: string; suggestionId: string };

function conflict(message: string): PlatformFailure {
  return { code: "CONFLICT", message };
}

function measure(text: string, unit: "bytes" | "characters"): number {
  return unit === "bytes" ? new TextEncoder().encode(text).length : Array.from(text).length;
}

/**
 * Sends one approved suggestion through the platform adapter, the same way the reply and
 * message actions of the comments and inbox features send, then marks it `sent` or `failed`.
 *
 * Refuses anything that is not `approved` with a reviewer: a draft, a rejected or expired
 * suggestion, or a row that was already sent, is never sent from here.
 */
export async function sendApprovedSuggestion(ref: SuggestionRef, deps: AiRepliesDeps = {}): Promise<SendOutcome> {
  const admin = deps.admin ?? createAdminClient();
  const now = deps.now?.() ?? new Date();

  const { data: suggestion, error } = await admin
    .from("ai_reply_suggestions")
    .select(SUGGESTION_COLUMNS)
    .eq("workspace_id", ref.workspaceId)
    .eq("id", ref.suggestionId)
    .maybeSingle();
  if (error) {
    logger.error("ai_replies.send_lookup_failed", { code: error.code });
    return { status: "refused", reason: "not_found" };
  }
  if (!suggestion) return { status: "refused", reason: "not_found" };
  if (suggestion.status !== "approved" || !suggestion.reviewed_by) {
    logger.warn("ai_replies.send_refused", { suggestionId: suggestion.id, status: suggestion.status });
    return { status: "refused", reason: "not_approved" };
  }
  const reviewerId = suggestion.reviewed_by;

  const finish = async (status: "sent" | "failed"): Promise<void> => {
    const { error: updateError } = await admin
      .from("ai_reply_suggestions")
      .update(status === "sent" ? { status, sent_at: now.toISOString() } : { status })
      .eq("workspace_id", ref.workspaceId)
      .eq("id", suggestion.id)
      .eq("status", "approved");
    if (updateError) logger.error("ai_replies.status_update_failed", { status, code: updateError.code });
  };
  const failWith = async (failure: PlatformFailure): Promise<SendOutcome> => {
    await finish("failed");
    return { status: "failed", failure };
  };

  const text = (suggestion.final_text ?? suggestion.suggested_text).trim();
  if (text === "") return failWith({ code: "VALIDATION", message: "The reply has no text." });

  const loadAccount = async (accountId: string) => {
    const { data: account } = await admin
      .from("social_accounts")
      .select("id, platform, external_account_id, display_name, status, capabilities")
      .eq("workspace_id", ref.workspaceId)
      .eq("id", accountId)
      .maybeSingle();
    return account && isPlatformId(account.platform) ? { ...account, platform: account.platform } : null;
  };
  const connect = async (platform: PlatformId, accountId: string) => {
    const adapter = (deps.getAdapter ?? getRegisteredAdapter)(platform);
    const target = { socialAccountId: accountId, workspaceId: ref.workspaceId };
    const adapterCtx = await (deps.getContext ? deps.getContext(target) : getAdapterContext(target));
    return { adapter, adapterCtx };
  };
  const platformFailure = (cause: unknown, platform: PlatformId, operation: "reply" | "message") => {
    logger.warn("ai_replies.platform_call_failed", {
      operation,
      platform,
      error: toSocialApiError(cause, platform).toJSON(),
    });
    return describePlatformError(cause, platform, operation);
  };

  // --- A public reply to a comment -------------------------------------------------------
  if (suggestion.target_type === "comment" && suggestion.comment_id) {
    const { data: comment } = await admin
      .from("comments")
      .select("id, social_account_id, external_comment_id, external_post_id, parent_comment_id, status")
      .eq("workspace_id", ref.workspaceId)
      .eq("id", suggestion.comment_id)
      .maybeSingle();
    if (!comment || comment.status === "deleted") {
      return failWith(conflict("This comment was deleted, so it cannot be answered."));
    }
    const account = await loadAccount(comment.social_account_id);
    if (!account) return failWith(conflict("The account of this comment is not connected any more."));
    const platformName = PLATFORMS[account.platform].displayName;
    const capabilities = resolveEngagementCapabilities(account.platform, account.capabilities);
    if (!capabilities.comments.reply.allowed) {
      return failWith({
        code: "NOT_SUPPORTED",
        message: capabilities.comments.reply.reason ?? `${platformName} does not support this through its API.`,
      });
    }

    // Replies are stored under the top-level comment so a thread stays two levels deep.
    let threadExternalCommentId = comment.external_comment_id;
    if (comment.parent_comment_id) {
      const { data: parent } = await admin
        .from("comments")
        .select("id, external_comment_id")
        .eq("workspace_id", ref.workspaceId)
        .eq("id", comment.parent_comment_id)
        .maybeSingle();
      if (parent) threadExternalCommentId = parent.external_comment_id;
    }

    let externalReplyId: string;
    try {
      const { adapter, adapterCtx } = await connect(account.platform, account.id);
      if (!adapter.replyToComment) {
        return failWith({ code: "NOT_SUPPORTED", message: `${platformName} does not support this through its API.` });
      }
      const sent = await adapter.replyToComment(adapterCtx, {
        externalCommentId: comment.external_comment_id,
        externalPostId: comment.external_post_id,
        text,
      });
      externalReplyId = sent.externalId;
    } catch (cause) {
      return failWith(platformFailure(cause, account.platform, "reply"));
    }

    // The reply is public from here on: the status and the audit entry come first.
    await finish("sent");
    await logActivity(
      { workspaceId: ref.workspaceId, actorId: reviewerId },
      "comment.replied",
      { type: "comment", id: comment.id },
      { platform: account.platform, socialAccountId: account.id, length: text.length, via: "ai_suggestion", suggestionId: suggestion.id },
    );
    try {
      const ingestAccount = {
        id: account.id,
        workspaceId: ref.workspaceId,
        platform: account.platform,
        externalAccountId: account.external_account_id,
      };
      await ingestComment(
        admin,
        ingestAccount,
        {
          externalCommentId: externalReplyId,
          externalPostId: comment.external_post_id,
          externalParentId: threadExternalCommentId,
          authorExternalId: account.external_account_id,
          authorName: account.display_name,
          authorAvatarUrl: null,
          body: text,
          isHidden: false,
          isOwn: true,
          platformCreatedAt: now,
        },
        { repliedBy: reviewerId, markParentReplied: false },
      );
      await markCommentReplied(admin, ingestAccount, comment.id, reviewerId);
    } catch (cause) {
      // Sent but not stored: the next sync reads the reply from the platform.
      logger.error("ai_replies.reply_not_stored", {
        suggestionId: suggestion.id,
        reason: cause instanceof Error ? cause.name : "unknown",
      });
    }
    return { status: "sent" };
  }

  // --- A direct message ------------------------------------------------------------------
  if (suggestion.target_type === "message" && suggestion.conversation_id) {
    const { data: conversation } = await admin
      .from("conversations")
      .select("id, social_account_id, participant_external_id, last_inbound_at")
      .eq("workspace_id", ref.workspaceId)
      .eq("id", suggestion.conversation_id)
      .maybeSingle();
    if (!conversation) return failWith(conflict("This conversation does not exist any more."));
    const account = await loadAccount(conversation.social_account_id);
    if (!account) return failWith(conflict("The account of this conversation is not connected any more."));
    const platformName = PLATFORMS[account.platform].displayName;
    const capabilities = resolveEngagementCapabilities(account.platform, account.capabilities);
    if (!capabilities.messaging.send.allowed) {
      return failWith({
        code: "NOT_SUPPORTED",
        message: capabilities.messaging.send.reason ?? `${platformName} direct messages are not available in this app.`,
      });
    }
    if (!conversation.participant_external_id) {
      return failWith(
        conflict(`${platformName} did not tell us who this person is, so a message cannot be addressed to them.`),
      );
    }
    const window = getReplyWindowState({ platform: account.platform, lastInboundAt: conversation.last_inbound_at, now });
    if (!window.canSend) return failWith(conflict(describeReplyWindow(window, platformName)));
    const textLimit = messageTextLimit(account.platform);
    if (textLimit && measure(text, textLimit.unit) > textLimit.max) {
      return failWith({
        code: "VALIDATION",
        message: `${platformName} messages can be at most ${textLimit.max.toLocaleString("en-US")} ${textLimit.unit}.`,
      });
    }

    let externalMessageId: string;
    try {
      const { adapter, adapterCtx } = await connect(account.platform, account.id);
      if (!adapter.sendMessage) {
        return failWith({
          code: "NOT_SUPPORTED",
          message: `${platformName} direct messages are not available in this app.`,
        });
      }
      const sent = await adapter.sendMessage(adapterCtx, {
        recipientExternalId: conversation.participant_external_id,
        text,
        lastInboundAt: conversation.last_inbound_at ? new Date(conversation.last_inbound_at) : null,
      });
      externalMessageId = sent.externalId;
    } catch (cause) {
      return failWith(platformFailure(cause, account.platform, "message"));
    }

    await finish("sent");
    await logActivity(
      { workspaceId: ref.workspaceId, actorId: reviewerId },
      "message.sent",
      { type: "conversation", id: conversation.id },
      { platform: account.platform, socialAccountId: account.id, length: text.length, via: "ai_suggestion", suggestionId: suggestion.id },
    );
    try {
      await ingestMessage(
        admin,
        { id: account.id, workspaceId: ref.workspaceId, platform: account.platform, externalAccountId: account.external_account_id },
        conversation.id,
        {
          externalMessageId,
          direction: "outbound",
          messageType: "text",
          body: text,
          attachments: [],
          senderExternalId: account.external_account_id,
          platformCreatedAt: now,
        },
        { sentBy: reviewerId, senderType: "member" },
      );
    } catch (cause) {
      logger.error("ai_replies.message_not_stored", {
        suggestionId: suggestion.id,
        reason: cause instanceof Error ? cause.name : "unknown",
      });
    }
    return { status: "sent" };
  }

  return failWith(conflict("This suggestion has nothing to answer any more."));
}

// ---------------------------------------------------------------------------
// Expiry
// ---------------------------------------------------------------------------

const EXPIRY_SCAN_LIMIT = 200;

export type ExpireStats = {
  /** Waiting suggestions whose reply window closed. */
  expired: number;
  /** Waiting suggestions whose comment was deleted or answered, or whose conversation was answered, in the meantime. */
  superseded: number;
};

/**
 * Closes waiting suggestions that can no longer be approved: the platform's reply window has
 * passed, the comment was deleted, or someone answered by hand after the draft was written.
 * Both cases end as `expired`. Idempotent; run from a cron job.
 */
export async function expireSuggestions(
  options: { limit?: number } = {},
  deps: AiRepliesDeps = {},
): Promise<ExpireStats> {
  const admin = deps.admin ?? createAdminClient();
  const now = deps.now?.() ?? new Date();
  const stats: ExpireStats = { expired: 0, superseded: 0 };

  const { data: closed, error } = await admin
    .from("ai_reply_suggestions")
    .update({ status: "expired" })
    .eq("status", "pending_approval")
    .lt("expires_at", now.toISOString())
    .select("id");
  if (error) logger.error("ai_replies.expire_window_failed", { code: error.code });
  stats.expired = closed?.length ?? 0;

  const { data: waiting, error: waitingError } = await admin
    .from("ai_reply_suggestions")
    .select("id, workspace_id, comment_id, conversation_id, created_at")
    .eq("status", "pending_approval")
    .order("created_at", { ascending: true })
    .limit(Math.max(1, Math.min(options.limit ?? EXPIRY_SCAN_LIMIT, EXPIRY_SCAN_LIMIT)));
  if (waitingError || !waiting || waiting.length === 0) {
    if (waitingError) logger.error("ai_replies.expire_scan_failed", { code: waitingError.code });
    return stats;
  }

  const commentIds = [...new Set(waiting.flatMap((row) => (row.comment_id ? [row.comment_id] : [])))];
  const conversationIds = [...new Set(waiting.flatMap((row) => (row.conversation_id ? [row.conversation_id] : [])))];
  const [comments, conversations] = await Promise.all([
    commentIds.length > 0
      ? admin.from("comments").select("id, status, updated_at").in("id", commentIds)
      : Promise.resolve({ data: [], error: null }),
    conversationIds.length > 0
      ? admin.from("conversations").select("id, last_message_at, last_inbound_at").in("id", conversationIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (comments.error || conversations.error) {
    logger.error("ai_replies.expire_targets_failed", { code: comments.error?.code ?? conversations.error?.code ?? null });
    return stats;
  }
  const commentsById = new Map((comments.data ?? []).map((row) => [row.id, row]));
  const conversationsById = new Map((conversations.data ?? []).map((row) => [row.id, row]));

  const superseded = waiting
    .filter((row) =>
      isSuperseded(row.created_at, {
        comment: row.comment_id ? (commentsById.get(row.comment_id) ?? null) : undefined,
        conversation: row.conversation_id ? (conversationsById.get(row.conversation_id) ?? null) : undefined,
      }),
    )
    .map((row) => row.id);
  if (superseded.length === 0) return stats;

  const { data: updated, error: updateError } = await admin
    .from("ai_reply_suggestions")
    .update({ status: "expired" })
    .eq("status", "pending_approval")
    .in("id", superseded)
    .select("id");
  if (updateError) logger.error("ai_replies.expire_superseded_failed", { code: updateError.code });
  stats.superseded = updated?.length ?? 0;
  return stats;
}

/**
 * True when a waiting suggestion has nothing left to answer: its comment is gone (`null`),
 * was deleted, or was answered after the draft was written; or the account sent the last
 * message of its conversation after the draft was written. `undefined` = not that kind of target.
 */
export function isSuperseded(
  suggestionCreatedAt: string,
  target: {
    comment?: { status: string; updated_at: string } | null;
    conversation?: { last_message_at: string | null; last_inbound_at: string | null } | null;
  },
): boolean {
  const created = Date.parse(suggestionCreatedAt);
  if (target.comment !== undefined) {
    if (target.comment === null || target.comment.status === "deleted") return true;
    return target.comment.status === "replied" && Date.parse(target.comment.updated_at) > created;
  }
  if (target.conversation !== undefined) {
    if (target.conversation === null) return true;
    const last = target.conversation.last_message_at ? Date.parse(target.conversation.last_message_at) : null;
    const inbound = target.conversation.last_inbound_at ? Date.parse(target.conversation.last_inbound_at) : null;
    // The newest message is newer than the person's last one: the account has answered.
    return last !== null && last > created && (inbound === null || last > inbound);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Sentiment batch
// ---------------------------------------------------------------------------

export type SentimentBatchOptions = {
  /** Most comments looked at in one run. Default 100. */
  limit?: number;
  /** No new provider call is started after this long. Default 20 seconds. */
  timeBudgetMs?: number;
};

export type SentimentBatchDeps = Pick<AiRepliesDeps, "admin"> & {
  /** Default: `getAIAvailability().available`. */
  isAvailable?: () => boolean;
  /** Default: the configured provider. Tests pass the fake provider. */
  provider?: AIProvider;
  /** Milliseconds since the run started. */
  elapsedMs?: () => number;
  /** Default: `recordGeneration`. */
  record?: (context: TrustedAIContext, record: GenerationRecord) => Promise<unknown>;
};

export type SentimentBatchStats = {
  /** True when AI is unavailable: nothing was read or written. */
  sentimentSkipped: boolean;
  sentimentClassified: number;
  sentimentBatches: number;
  sentimentBatchesFailed: number;
  sentimentStoppedEarly: boolean;
};

const SENTIMENT_DEFAULT_LIMIT = 100;
const SENTIMENT_MAX_LIMIT = 500;
const SENTIMENT_DEFAULT_BUDGET_MS = 20_000;

/**
 * Labels inbound comments that have no sentiment yet: `comments.sentiment` and
 * `comments.sentiment_score`. Costs no credits (`AI_CREDIT_COSTS.sentiment` is 0) and is
 * logged in `ai_generations` per call.
 *
 * - Skips the whole run when AI is unavailable; a provider outage stops the run early.
 * - One provider call holds comments of ONE workspace, at most 25.
 * - Writes only rows whose sentiment is still null, so a label is never overwritten.
 * - A comment the model left out stays unlabelled and is tried again by a later run.
 * - Comment text is data for classification. Whatever it says, the only thing this function
 *   does with the answer is store one of three labels and a number.
 */
export async function runSentimentBatch(
  options: SentimentBatchOptions = {},
  deps: SentimentBatchDeps = {},
): Promise<SentimentBatchStats> {
  const stats: SentimentBatchStats = {
    sentimentSkipped: false,
    sentimentClassified: 0,
    sentimentBatches: 0,
    sentimentBatchesFailed: 0,
    sentimentStoppedEarly: false,
  };

  let available: boolean;
  try {
    available = deps.isAvailable ? deps.isAvailable() : getAIAvailability().available;
  } catch {
    available = false;
  }
  if (!available) return { ...stats, sentimentSkipped: true };

  const admin = deps.admin ?? createAdminClient();
  const startedAt = Date.now();
  const elapsedMs = deps.elapsedMs ?? (() => Date.now() - startedAt);
  const budget = options.timeBudgetMs ?? SENTIMENT_DEFAULT_BUDGET_MS;
  const record = deps.record ?? ((context, generation) => recordGeneration(context, generation));
  const limit = Math.max(1, Math.min(Math.trunc(options.limit ?? SENTIMENT_DEFAULT_LIMIT), SENTIMENT_MAX_LIMIT));

  const { data: rows, error } = await admin
    .from("comments")
    .select("id, workspace_id, body")
    .is("sentiment", null)
    .eq("direction", "inbound")
    .neq("status", "deleted")
    .neq("body", "")
    .order("platform_created_at", { ascending: false })
    .limit(limit);
  if (error) {
    logger.error("ai_replies.sentiment_query_failed", { code: error.code });
    return stats;
  }

  const byWorkspace = new Map<string, { id: string; text: string }[]>();
  for (const row of rows ?? []) {
    if (row.body.trim() === "") continue;
    const list = byWorkspace.get(row.workspace_id) ?? [];
    list.push({ id: row.id, text: row.body });
    byWorkspace.set(row.workspace_id, list);
  }

  const logGeneration = async (context: TrustedAIContext, generation: GenerationRecord | null) => {
    if (!generation) return;
    try {
      await record(context, generation);
    } catch {
      logger.error("ai_replies.sentiment_log_failed", { workspaceId: context.workspaceId });
    }
  };

  run: for (const [workspaceId, comments] of byWorkspace) {
    const context: TrustedAIContext = { workspaceId, userId: null };
    for (let start = 0; start < comments.length; start += AI_INPUT_LIMITS.sentimentBatchSize) {
      if (elapsedMs() >= budget) {
        stats.sentimentStoppedEarly = true;
        break run;
      }
      const chunk = comments.slice(start, start + AI_INPUT_LIMITS.sentimentBatchSize);
      stats.sentimentBatches += 1;
      try {
        const result = await classifySentimentBatch(
          { comments: chunk },
          deps.provider ? { provider: deps.provider } : undefined,
        );
        for (const item of result.data.results) {
          const { data: updated, error: updateError } = await admin
            .from("comments")
            .update({ sentiment: item.sentiment, sentiment_score: item.score })
            .eq("workspace_id", workspaceId)
            .eq("id", item.id)
            .is("sentiment", null)
            .select("id");
          if (updateError) {
            logger.warn("ai_replies.sentiment_update_failed", { code: updateError.code });
            continue;
          }
          stats.sentimentClassified += updated?.length ?? 0;
        }
        await logGeneration(context, generationRecordFromResult(result));
      } catch (cause) {
        stats.sentimentBatchesFailed += 1;
        if (isAIError(cause)) {
          logger.warn("ai_replies.sentiment_batch_failed", { workspaceId, code: cause.code });
          await logGeneration(context, generationRecordFromError(cause, { commentIds: chunk.map((item) => item.id) }));
          // The provider itself is down: later batches would fail the same way.
          if (isAIUnavailableError(cause)) {
            stats.sentimentStoppedEarly = true;
            break run;
          }
        } else {
          logger.error("ai_replies.sentiment_batch_crashed", {
            workspaceId,
            reason: cause instanceof Error ? cause.name : "unknown",
          });
        }
      }
    }
  }

  return stats;
}
