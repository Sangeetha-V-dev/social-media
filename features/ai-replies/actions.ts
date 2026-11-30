"use server";

import { refresh } from "next/cache";

import { isPlatformId, PLATFORMS, type PlatformId } from "@/config/platforms";
import { runAi } from "@/features/ai-studio/run-ai";
import { describeReplyWindow, getReplyWindowState } from "@/features/engagement/reply-window";
import {
  internalFailure,
  validationFailure,
  workspaceSlugOf,
  type ActionFailure,
} from "@/features/workspaces/action-helpers";
import { draftReply } from "@/lib/ai/features";
import { AI_INPUT_LIMITS } from "@/lib/ai/guardrails";
import { logActivity } from "@/lib/audit/log";
import { authorizeAction, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/security/rate-limit";
import { fail, ok, type ActionResult } from "@/lib/utils/result";

import { approveSuggestionSchema, rejectSuggestionSchema, suggestReplySchema } from "./schemas";
import type { SuggestReplyResultDto, SuggestionTarget } from "./types";
import { createSuggestion, markSuggestionExpired, sendApprovedSuggestion } from "./worker";

/*
 * Every action is a public endpoint.
 *
 * - `suggestReplyAction` goes through `runAi` (session -> membership -> `ai.use` -> Zod ->
 *   rate limit -> availability -> credits -> provider -> log) and stores the draft as
 *   `pending_approval`. It sends nothing.
 * - `approveSuggestionAction` is the human approval: session -> membership ->
 *   `engagement.approve_ai_reply` -> Zod -> rate limit -> the status moves to `approved` with
 *   the reviewer's session (the database stamps who approved) -> audit -> send -> `sent` or
 *   `failed`.
 * - `rejectSuggestionAction` closes a draft. Audited.
 *
 * The comment or message text given to the model is platform data, not instructions; the
 * prompt side of that is in lib/ai. Whatever the model answers, it is stored as text and
 * waits here for a person. The audit entries never contain the text of a comment or reply.
 */

const SUGGESTION_NOT_FOUND = "This suggestion does not exist or you do not have access to it.";
const ALREADY_REVIEWED = "This suggestion was already reviewed or has expired. Reload to see its current state.";

type ReplyContext = {
  target: SuggestionTarget;
  platform: PlatformId;
  incomingText: string;
  authorName: string | undefined;
  postText: string | undefined;
  expiresAt: string | null;
};

type Prepared = { ok: true; prepared: ReplyContext } | ActionFailure<never>;

function stop(code: "NOT_FOUND" | "CONFLICT" | "VALIDATION" | "INTERNAL", message: string): ActionFailure<never> {
  return fail(code, message) as ActionFailure<never>;
}

function clip(value: string | null | undefined, max: number): string | undefined {
  const text = value?.trim() ?? "";
  return text === "" ? undefined : text.slice(0, max);
}

/** The text of the workspace's own post a comment was left on, when it was published from this app. */
async function readPostText(ctx: WorkspaceContext, postVariantId: string | null): Promise<string | undefined> {
  if (!postVariantId) return undefined;
  const { data: variant } = await ctx.supabase
    .from("post_variants")
    .select("content, post_id")
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", postVariantId)
    .maybeSingle();
  if (!variant) return undefined;
  if (variant.content && variant.content.trim() !== "") return variant.content;
  const { data: post } = await ctx.supabase
    .from("posts")
    .select("content")
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", variant.post_id)
    .maybeSingle();
  return clip(post?.content, AI_INPUT_LIMITS.contextPostChars);
}

/** The comment to answer, read under Row Level Security. */
async function prepareComment(ctx: WorkspaceContext, commentId: string): Promise<Prepared> {
  const { data: comment, error } = await ctx.supabase
    .from("comments")
    .select("id, platform, author_name, body, direction, status, post_variant_id")
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", commentId)
    .maybeSingle();
  if (error) return internalFailure<never>("Comment lookup for an AI reply failed", error);
  if (!comment || !isPlatformId(comment.platform)) {
    return stop("NOT_FOUND", "This comment does not exist or you do not have access to it.");
  }
  if (comment.status === "deleted") return stop("CONFLICT", "This comment was deleted, so it cannot be answered.");
  if (comment.direction !== "inbound") return stop("CONFLICT", "This comment was written by your own account.");
  const incomingText = clip(comment.body, AI_INPUT_LIMITS.incomingTextChars);
  if (!incomingText) return stop("VALIDATION", "This comment has no text to answer.");

  return {
    ok: true,
    prepared: {
      target: { type: "comment", id: comment.id },
      platform: comment.platform,
      incomingText,
      authorName: clip(comment.author_name, AI_INPUT_LIMITS.authorNameChars),
      postText: await readPostText(ctx, comment.post_variant_id),
      expiresAt: null,
    },
  };
}

/** The last message a person sent in a conversation, read under Row Level Security. */
async function prepareConversation(ctx: WorkspaceContext, conversationId: string): Promise<Prepared> {
  const { data: conversation, error } = await ctx.supabase
    .from("conversations")
    .select("id, platform, participant_name, last_inbound_at")
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", conversationId)
    .maybeSingle();
  if (error) return internalFailure<never>("Conversation lookup for an AI reply failed", error);
  if (!conversation || !isPlatformId(conversation.platform)) {
    return stop("NOT_FOUND", "This conversation does not exist or you do not have access to it.");
  }

  // A draft that could never be sent is not worth a credit.
  const window = getReplyWindowState({
    platform: conversation.platform,
    lastInboundAt: conversation.last_inbound_at,
    now: new Date(),
  });
  if (!window.canSend) {
    return stop("CONFLICT", describeReplyWindow(window, PLATFORMS[conversation.platform].displayName));
  }

  const { data: message, error: messageError } = await ctx.supabase
    .from("messages")
    .select("body")
    .eq("workspace_id", ctx.workspace.id)
    .eq("conversation_id", conversation.id)
    .eq("direction", "inbound")
    .order("platform_created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (messageError) return internalFailure<never>("Message lookup for an AI reply failed", messageError);
  const incomingText = clip(message?.body, AI_INPUT_LIMITS.incomingTextChars);
  if (!incomingText) return stop("VALIDATION", "The last message of this person has no text to answer.");

  return {
    ok: true,
    prepared: {
      target: { type: "conversation", id: conversation.id },
      platform: conversation.platform,
      incomingText,
      authorName: clip(conversation.participant_name, AI_INPUT_LIMITS.authorNameChars),
      postText: undefined,
      expiresAt: window.expiresAt?.toISOString() ?? null,
    },
  };
}

/**
 * Drafts a reply to a comment or to the last message of a conversation and stores it as a
 * suggestion in `pending_approval`. Nothing is sent.
 */
export async function suggestReplyAction(input: unknown): Promise<ActionResult<SuggestReplyResultDto>> {
  const run = await runAi({
    kind: "reply",
    input,
    schema: suggestReplySchema,
    permissions: ["engagement.read"],
    prepare: (parsed, ctx) =>
      parsed.targetType === "comment"
        ? prepareComment(ctx, parsed.commentId)
        : prepareConversation(ctx, parsed.conversationId),
    run: ({ parsed, prepared }, options) =>
      draftReply(
        {
          targetType: parsed.targetType,
          platform: prepared.platform,
          incomingText: prepared.incomingText,
          authorName: prepared.authorName,
          postText: prepared.postText,
          tone: parsed.tone,
        },
        options,
      ),
  });
  if (!run.ok) return run;

  const text = run.result.data.text;
  let suggestionId: string;
  try {
    const stored = await createSuggestion({
      workspaceId: run.ctx.workspace.id,
      target: run.prepared.target,
      aiGenerationId: run.generationId,
      text,
      expiresAt: run.prepared.expiresAt,
    });
    suggestionId = stored.id;
  } catch {
    return fail("INTERNAL", "The draft was written but could not be saved. Try again in a moment.");
  }

  refresh();
  return ok({ suggestionId, text, synthetic: run.synthetic, expiresAt: run.prepared.expiresAt });
}

type SuggestionRow = {
  id: string;
  target_type: string;
  comment_id: string | null;
  conversation_id: string | null;
  suggested_text: string;
  status: string;
  expires_at: string | null;
};

async function loadSuggestion<T>(
  ctx: WorkspaceContext,
  suggestionId: string,
): Promise<{ ok: true; suggestion: SuggestionRow } | ActionFailure<T>> {
  const { data, error } = await ctx.supabase
    .from("ai_reply_suggestions")
    .select("id, target_type, comment_id, conversation_id, suggested_text, status, expires_at")
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", suggestionId)
    .maybeSingle();
  if (error) return internalFailure<T>("Reply suggestion lookup failed", error);
  if (!data) return fail<T>("NOT_FOUND", SUGGESTION_NOT_FOUND) as ActionFailure<T>;
  if (data.status !== "pending_approval") return fail<T>("CONFLICT", ALREADY_REVIEWED) as ActionFailure<T>;
  return { ok: true, suggestion: data };
}

/**
 * The human approval of an AI reply. The reviewer may edit the text. On success the reply is
 * sent through the platform adapter and the suggestion ends as `sent`; when the platform
 * refuses it ends as `failed`.
 */
export async function approveSuggestionAction(input: unknown): Promise<ActionResult<{ status: "sent" }>> {
  type Data = { status: "sent" };
  const auth = await authorizeAction<Data>(workspaceSlugOf(input), "engagement.approve_ai_reply");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = approveSuggestionSchema.safeParse(input);
  if (!parsed.success) return validationFailure<Data>(parsed.error);
  const { suggestionId, finalText } = parsed.data;

  const limit = await rateLimit("engagementReply", ctx.user.id);
  if (!limit.allowed) {
    return fail("RATE_LIMITED", "You are doing this very quickly. Wait a moment and try again.", {
      retryAfterSeconds: limit.retryAfterSeconds,
    });
  }

  const loaded = await loadSuggestion<Data>(ctx, suggestionId);
  if (!loaded.ok) return loaded;
  const { suggestion } = loaded;
  const ref = { workspaceId: ctx.workspace.id, suggestionId: suggestion.id };

  // Suggestions expire when the platform's reply window closes.
  if (suggestion.expires_at !== null && Date.parse(suggestion.expires_at) <= Date.now()) {
    await markSuggestionExpired(ref);
    refresh();
    return fail("CONFLICT", "The reply window of this conversation has closed, so the suggestion expired.");
  }
  if (suggestion.comment_id) {
    const { data: comment, error } = await ctx.supabase
      .from("comments")
      .select("id, status")
      .eq("workspace_id", ctx.workspace.id)
      .eq("id", suggestion.comment_id)
      .maybeSingle();
    if (error) return internalFailure<Data>("Comment lookup for an approval failed", error);
    if (!comment || comment.status === "deleted") {
      await markSuggestionExpired(ref);
      refresh();
      return fail("CONFLICT", "This comment was deleted, so the suggestion expired.");
    }
  }

  const text = finalText ?? suggestion.suggested_text;

  // The approval itself, with the reviewer's session: the database allows this change only
  // from `pending_approval`, only for roles that may publish, and stamps `reviewed_by`.
  const { data: approved, error: approveError } = await ctx.supabase
    .from("ai_reply_suggestions")
    .update({ status: "approved", final_text: text })
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", suggestion.id)
    .eq("status", "pending_approval")
    .select("id");
  if (approveError) return internalFailure<Data>("Reply suggestion approval failed", approveError);
  // Someone else reviewed it between the read and the update: nothing is sent twice.
  if (approved.length === 0) return fail("CONFLICT", ALREADY_REVIEWED);

  await logActivity(ctx, "ai_reply.approved", { type: "ai_reply_suggestion", id: suggestion.id }, {
    targetType: suggestion.target_type,
    edited: finalText !== undefined && finalText !== suggestion.suggested_text,
    length: text.length,
  });

  const outcome = await sendApprovedSuggestion(ref);
  refresh();

  if (outcome.status === "sent") return ok({ status: "sent" });
  if (outcome.status === "refused") {
    logger.error("ai_replies.approved_but_refused", { suggestionId: suggestion.id, reason: outcome.reason });
    return fail("INTERNAL", "The reply was approved but could not be sent. Nothing was posted. Reload and try again.");
  }
  return fail(
    outcome.failure.code,
    `${outcome.failure.message} The suggestion is marked as failed; ask for a new one to try again.`,
    outcome.failure.retryAfterSeconds === undefined ? undefined : { retryAfterSeconds: outcome.failure.retryAfterSeconds },
  );
}

/** Closes a draft without sending anything. */
export async function rejectSuggestionAction(input: unknown): Promise<ActionResult> {
  const auth = await authorizeAction<void>(workspaceSlugOf(input), "engagement.approve_ai_reply");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = rejectSuggestionSchema.safeParse(input);
  if (!parsed.success) return validationFailure<void>(parsed.error);

  const limit = await rateLimit("engagementReply", ctx.user.id);
  if (!limit.allowed) {
    return fail("RATE_LIMITED", "You are doing this very quickly. Wait a moment and try again.", {
      retryAfterSeconds: limit.retryAfterSeconds,
    });
  }

  const loaded = await loadSuggestion<void>(ctx, parsed.data.suggestionId);
  if (!loaded.ok) return loaded;

  const { data: rejected, error } = await ctx.supabase
    .from("ai_reply_suggestions")
    .update({ status: "rejected" })
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", loaded.suggestion.id)
    .eq("status", "pending_approval")
    .select("id");
  if (error) return internalFailure<void>("Reply suggestion rejection failed", error);
  if (rejected.length === 0) return fail("CONFLICT", ALREADY_REVIEWED);

  await logActivity(ctx, "ai_reply.rejected", { type: "ai_reply_suggestion", id: loaded.suggestion.id }, {
    targetType: loaded.suggestion.target_type,
  });
  refresh();
  return ok();
}
