"use server";

import { refresh } from "next/cache";

import { PLATFORMS, isPlatformId, type PlatformId } from "@/config/platforms";
import { resolveEngagementCapabilities, type EngagementCapabilities } from "@/features/engagement/capabilities";
import { describePlatformError } from "@/features/engagement/platform-errors";
import { describeReplyWindow, getReplyWindowState } from "@/features/engagement/reply-window";
import {
  internalFailure,
  validationFailure,
  workspaceSlugOf,
  type ActionFailure,
} from "@/features/workspaces/action-helpers";
import { logActivity } from "@/lib/audit/log";
import { routes } from "@/lib/constants/routes";
import { can, isRole } from "@/lib/dal/permissions";
import { authorizeAction, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { notify } from "@/lib/notifications/notify";
import { rateLimit } from "@/lib/security/rate-limit";
import { toSocialApiError } from "@/lib/social/errors";
import { getAdapterContext } from "@/lib/social/oauth/tokens";
import { getAdapter } from "@/lib/social/registry";
import { fail, ok, type ActionResult } from "@/lib/utils/result";

import { messageTextLimit } from "./queries";
import {
  assignConversationSchema,
  markConversationReadSchema,
  measureMessage,
  sendMessageSchema,
  setConversationStatusSchema,
} from "./schemas";
import type { MessageDto } from "./types";
import { recordSentMessage } from "./worker";

/*
 * Every action is a public endpoint and runs the same steps:
 * session → membership → permission (authorizeAction) → Zod → rate limit → work → audit.
 *
 * A message goes to the platform first and is recorded only after the platform accepted it.
 * The reply window is decided here, on the server clock; the reply box only mirrors it.
 * The audit entry never contains the text of a message.
 */

const NOT_FOUND_MESSAGE = "This conversation does not exist or you do not have access to it.";

type ConversationTarget = {
  conversation: {
    id: string;
    social_account_id: string;
    participant_external_id: string | null;
    last_inbound_at: string | null;
    status: string;
  };
  account: { id: string; external_account_id: string; status: string };
  platform: PlatformId;
  capabilities: EngagementCapabilities;
};

async function loadTarget<T>(
  ctx: WorkspaceContext,
  conversationId: string,
): Promise<{ ok: true; target: ConversationTarget } | ActionFailure<T>> {
  const { data: conversation, error } = await ctx.supabase
    .from("conversations")
    .select("id, social_account_id, participant_external_id, last_inbound_at, status")
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", conversationId)
    .maybeSingle();
  if (error) return internalFailure<T>("Conversation lookup failed", error);
  if (!conversation) return fail<T>("NOT_FOUND", NOT_FOUND_MESSAGE) as ActionFailure<T>;

  const { data: account, error: accountError } = await ctx.supabase
    .from("social_accounts")
    .select("id, platform, external_account_id, status, capabilities")
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", conversation.social_account_id)
    .maybeSingle();
  if (accountError) return internalFailure<T>("Conversation account lookup failed", accountError);
  if (!account || !isPlatformId(account.platform)) {
    return fail<T>("NOT_FOUND", NOT_FOUND_MESSAGE) as ActionFailure<T>;
  }

  return {
    ok: true,
    target: {
      conversation,
      account,
      platform: account.platform,
      capabilities: resolveEngagementCapabilities(account.platform, account.capabilities),
    },
  };
}

function platformFailure<T>(error: unknown, platform: PlatformId): ActionFailure<T> {
  logger.warn("Message platform call failed", { platform, error: toSocialApiError(error, platform).toJSON() });
  const failure = describePlatformError(error, platform, "message");
  return fail<T>(
    failure.code,
    failure.message,
    failure.retryAfterSeconds === undefined ? undefined : { retryAfterSeconds: failure.retryAfterSeconds },
  ) as ActionFailure<T>;
}

/**
 * Sends a text message in a conversation.
 *
 * `CONFLICT` with an explanation when the platform's reply window is closed (Messenger and
 * Instagram: 24 hours after the person's last message) — nothing is sent in that case.
 */
export async function sendMessageAction(input: unknown): Promise<ActionResult<MessageDto>> {
  const auth = await authorizeAction<MessageDto>(workspaceSlugOf(input), "engagement.reply");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = sendMessageSchema.safeParse(input);
  if (!parsed.success) return validationFailure<MessageDto>(parsed.error);
  const { conversationId, text } = parsed.data;

  const limit = await rateLimit("engagementReply", ctx.user.id);
  if (!limit.allowed) {
    return fail("RATE_LIMITED", "You are sending messages very quickly. Wait a moment and try again.", {
      retryAfterSeconds: limit.retryAfterSeconds,
    });
  }

  const loaded = await loadTarget<MessageDto>(ctx, conversationId);
  if (!loaded.ok) return loaded;
  const { target } = loaded;
  const platformName = PLATFORMS[target.platform].displayName;

  if (!target.capabilities.messaging.send.allowed) {
    return fail(
      "NOT_SUPPORTED",
      target.capabilities.messaging.send.reason ?? `${platformName} direct messages are not available in this app.`,
    );
  }
  if (!target.conversation.participant_external_id) {
    return fail("CONFLICT", `${platformName} did not tell us who this person is, so a message cannot be addressed to them.`);
  }

  const now = new Date();
  const window = getReplyWindowState({
    platform: target.platform,
    lastInboundAt: target.conversation.last_inbound_at,
    now,
  });
  if (!window.canSend) {
    return fail("CONFLICT", describeReplyWindow(window, platformName));
  }

  const textLimit = messageTextLimit(target.platform);
  if (textLimit && measureMessage(text, textLimit.unit) > textLimit.max) {
    const message = `${platformName} messages can be at most ${textLimit.max.toLocaleString("en-US")} ${textLimit.unit}. Shorten the message and try again.`;
    return fail("VALIDATION", message, { fieldErrors: { text: [message] } });
  }

  let externalMessageId: string;
  try {
    const adapter = getAdapter(target.platform);
    if (!adapter.sendMessage) {
      return fail("NOT_SUPPORTED", `${platformName} direct messages are not available in this app.`);
    }
    const adapterCtx = await getAdapterContext({
      socialAccountId: target.account.id,
      workspaceId: ctx.workspace.id,
    });
    const sent = await adapter.sendMessage(adapterCtx, {
      recipientExternalId: target.conversation.participant_external_id,
      text,
      lastInboundAt: target.conversation.last_inbound_at ? new Date(target.conversation.last_inbound_at) : null,
    });
    externalMessageId = sent.externalId;
  } catch (error) {
    return platformFailure<MessageDto>(error, target.platform);
  }

  // The message has left: audit it whatever happens next.
  await logActivity(ctx, "message.sent", { type: "conversation", id: target.conversation.id }, {
    platform: target.platform,
    socialAccountId: target.account.id,
    length: text.length,
  });

  let messageId: string;
  try {
    const stored = await recordSentMessage({
      account: {
        id: target.account.id,
        workspaceId: ctx.workspace.id,
        platform: target.platform,
        externalAccountId: target.account.external_account_id,
      },
      conversationId: target.conversation.id,
      externalMessageId,
      text,
      userId: ctx.user.id,
      now,
    });
    messageId = stored.id;
  } catch (error) {
    logger.error("Message was sent but not stored", {
      conversationId: target.conversation.id,
      reason: error instanceof Error ? error.name : "unknown",
    });
    return fail(
      "INTERNAL",
      `Your message was sent on ${platformName}, but it could not be saved here. It will appear after the next sync. Do not send it again.`,
    );
  }

  refresh();
  return ok({
    id: messageId,
    direction: "outbound",
    senderType: "member",
    sentBy: ctx.user.id,
    messageType: "text",
    body: text,
    attachments: [],
    status: "sent",
    sentAt: now.toISOString(),
  });
}

/**
 * Clears the unread count of a conversation.
 *
 * The count is shared by the whole workspace, and the database lets only owners, admins and
 * editors change it. For a read-only role this succeeds without changing anything: reading
 * as a viewer does not mark the conversation as read for the team.
 */
export async function markConversationReadAction(input: unknown): Promise<ActionResult> {
  const auth = await authorizeAction<void>(workspaceSlugOf(input), "engagement.read");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = markConversationReadSchema.safeParse(input);
  if (!parsed.success) return validationFailure<void>(parsed.error);

  if (!can(ctx.role, "engagement.reply")) return ok();

  const { error } = await ctx.supabase
    .from("conversations")
    .update({ unread_count: 0 })
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", parsed.data.conversationId)
    .gt("unread_count", 0);
  if (error) return internalFailure<void>("Mark conversation read failed", error);

  refresh();
  return ok();
}

/** Assigning and status changes are local writes, limited per user so they cannot be flooded. */
async function checkTriageRate(userId: string): Promise<ActionFailure<void> | null> {
  const limit = await rateLimit("engagementTriage", userId);
  if (limit.allowed) return null;
  return fail<void>("RATE_LIMITED", "You are making changes too quickly. Wait a moment and try again.", {
    retryAfterSeconds: limit.retryAfterSeconds,
  }) as ActionFailure<void>;
}

/** Gives a conversation to a member who can reply, or clears the assignment (`assigneeId: null`). */
export async function assignConversationAction(input: unknown): Promise<ActionResult> {
  const auth = await authorizeAction<void>(workspaceSlugOf(input), "engagement.assign");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkTriageRate(ctx.user.id);
  if (limited) return limited;

  const parsed = assignConversationSchema.safeParse(input);
  if (!parsed.success) return validationFailure<void>(parsed.error);
  const { conversationId, assigneeId } = parsed.data;

  if (assigneeId !== null) {
    const { data: member, error } = await ctx.supabase
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", ctx.workspace.id)
      .eq("user_id", assigneeId)
      .eq("status", "active")
      .maybeSingle();
    if (error) return internalFailure<void>("Assignee lookup failed", error);
    if (!member || !isRole(member.role) || !can(member.role, "engagement.reply")) {
      return fail("VALIDATION", "Choose an active member who can reply to messages.", {
        fieldErrors: { assigneeId: ["Choose an active member who can reply to messages."] },
      });
    }
  }

  const { data, error } = await ctx.supabase
    .from("conversations")
    .update({ assigned_to: assigneeId })
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", conversationId)
    .select("id");
  if (error) return internalFailure<void>("Conversation assignment failed", error);
  if (data.length === 0) return fail("NOT_FOUND", NOT_FOUND_MESSAGE);

  if (assigneeId !== null && assigneeId !== ctx.user.id) {
    await notify([assigneeId], {
      workspaceId: ctx.workspace.id,
      type: "conversation.assigned",
      title: "A conversation was assigned to you",
      entityType: "conversation",
      entityId: conversationId,
      actionUrl: routes.workspace(ctx.workspace.slug).conversation(conversationId),
    });
  }

  refresh();
  return ok();
}

/** Sets a conversation to open, pending, closed or spam. Nothing is sent to the platform. */
export async function setConversationStatusAction(input: unknown): Promise<ActionResult> {
  const auth = await authorizeAction<void>(workspaceSlugOf(input), "engagement.reply");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkTriageRate(ctx.user.id);
  if (limited) return limited;

  const parsed = setConversationStatusSchema.safeParse(input);
  if (!parsed.success) return validationFailure<void>(parsed.error);
  const { conversationId, status } = parsed.data;

  const { data, error } = await ctx.supabase
    .from("conversations")
    .update({ status })
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", conversationId)
    .select("id");
  if (error) return internalFailure<void>("Conversation status change failed", error);
  if (data.length === 0) return fail("NOT_FOUND", NOT_FOUND_MESSAGE);

  refresh();
  return ok();
}
