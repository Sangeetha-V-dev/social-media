import { PLATFORMS, type PlatformId } from "@/config/platforms";
import { computeReplyWindowExpiry, getReplyWindowState } from "@/features/engagement/reply-window";
import { platformAllowsAutoSend } from "@/lib/automations/constants";
import type { AutomationAction } from "@/lib/automations/definition";
import type { AutomationTriggerType } from "@/lib/automations/types";

import type { StepResult, StepStatus } from "./types";

/**
 * One small function per action type. Everything that reads, writes or sends goes through
 * `ExecutorDeps`, so the functions are tested with fakes and the worker supplies the real
 * implementations (admin client, adapters, AI library).
 *
 * Rules that live here:
 * - A reply or message leaves only (a) through the approval queue, or (b) directly when the
 *   workflow has the audited auto-send opt-in, the platform allows automated replies, the
 *   platform's reply window is open and the per-day cap is not reached.
 * - AI drafts always go to the approval queue.
 * - In a dry run (`ctx.dryRun`) no dependency is called at all.
 * - Result messages are written here in plain language and never contain comment or message text.
 */

export type ActionAccount = {
  id: string;
  platform: PlatformId;
  displayName: string;
  externalAccountId: string;
  canReplyToComments: boolean;
  canSendMessages: boolean;
};

export type CommentTarget = {
  kind: "comment";
  id: string;
  externalCommentId: string;
  externalPostId: string;
  /** External id of the top-level comment of the thread (the comment itself when it is top-level). */
  threadExternalCommentId: string;
  /** Untrusted platform text. Passed to the AI draft only. */
  body: string;
  authorName: string | null;
  postText: string | null;
};

export type ConversationTarget = {
  kind: "conversation";
  /** `conversations.id` */
  id: string;
  messageId: string;
  /** Untrusted platform text. Passed to the AI draft only. */
  body: string | null;
  participantExternalId: string | null;
  participantName: string | null;
  /** ISO time of the person's last message: the start of the platform's reply window. */
  lastInboundAt: string | null;
};

export type ActionTarget = CommentTarget | ConversationTarget;

export type ActionContext = {
  runId: string;
  workflowId: string;
  workflowName: string;
  workspaceId: string;
  workspaceSlug: string;
  trigger: AutomationTriggerType;
  account: ActionAccount | null;
  target: ActionTarget | null;
  autoSend: { enabled: boolean; dailyCap: number | null };
  now: Date;
  /** True for `testWorkflowAction`: describe what would happen, call nothing. */
  dryRun: boolean;
};

export type DraftReplyInput = {
  workspaceId: string;
  targetType: "comment" | "message";
  platform: PlatformId;
  incomingText: string;
  authorName: string | null;
  postText: string | null;
  tone?: string;
  brandNotes?: string;
};

export type DraftReplyOutcome =
  | { status: "drafted"; text: string; generationId: string | null }
  /** AI is not configured or the plan's credits are used up. Nothing was generated. */
  | { status: "unavailable"; reason: string };

export type SuggestionInput = {
  workspaceId: string;
  runId: string;
  targetType: "comment" | "message";
  commentId: string | null;
  conversationId: string | null;
  text: string;
  aiGenerationId: string | null;
  /** When the platform's reply window closes; null when there is none. */
  expiresAt: Date | null;
};

export type NotifyInput = {
  workspaceId: string;
  type: string;
  severity?: "info" | "success" | "warning" | "error";
  title: string;
  body?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  actionUrl?: string | null;
  dedupeKey?: string | null;
};

export type ExecutorDeps = {
  /** User ids of active members: owners and admins, or everyone. */
  listRecipients(workspaceId: string, group: "admins" | "all_members"): Promise<string[]>;
  notify(userIds: readonly string[], payload: NotifyInput): Promise<{ ok: boolean; recipients: number }>;
  isActiveMember(workspaceId: string, userId: string): Promise<boolean>;
  assign(workspaceId: string, target: { kind: "comment" | "conversation"; id: string }, userId: string): Promise<void>;
  archive(workspaceId: string, target: { kind: "comment" | "conversation"; id: string }): Promise<void>;
  draftReply(input: DraftReplyInput): Promise<DraftReplyOutcome>;
  /** Inserts an `ai_reply_suggestions` row in `pending_approval`. */
  createSuggestion(input: SuggestionInput): Promise<{ id: string }>;
  /** Takes one slot of today's auto-send cap atomically. False when the cap is reached. */
  reserveAutoSend(workflowId: string, dailyCap: number): Promise<boolean>;
  /**
   * Gives a reserved slot back, for a send that certainly did not happen. False when the
   * counter could not be changed (the slot then stays used).
   */
  releaseAutoSend(workflowId: string): Promise<boolean>;
  /** Sends through the adapter and stores the reply as the account's own (automation) comment. */
  sendCommentReply(ctx: ActionContext, account: ActionAccount, target: CommentTarget, text: string): Promise<{ externalId: string }>;
  /** Sends through the adapter and stores the message with `sender_type = 'automation'`. */
  sendMessage(ctx: ActionContext, account: ActionAccount, target: ConversationTarget, text: string): Promise<{ externalId: string }>;
  createDraftPost(input: { workspaceId: string; title: string | null; content: string; accountIds: string[] }): Promise<{ postId: string }>;
};

type ActionOf<T extends AutomationAction["type"]> = Extract<AutomationAction, { type: T }>;
type Outcome = { status: StepStatus; message: string; suggestionId?: string; autoSent?: boolean };

const done = (message: string): Outcome => ({ status: "succeeded", message });
const skipped = (message: string): Outcome => ({ status: "skipped", message });
const failed = (message: string): Outcome => ({ status: "failed", message });

const NO_TARGET = "This trigger has no comment or message to act on.";

function platformName(account: ActionAccount): string {
  return PLATFORMS[account.platform].displayName;
}

/** A short, safe reason from a thrown error: its name and, for platform errors, its sanitised message. */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    // `SocialApiError` messages are sanitised by the adapters (no tokens, no query strings).
    if (error.name === "SocialApiError") return error.message.slice(0, 300);
    return error.name;
  }
  return "UnknownError";
}

/** Categories with which a platform says "no" before anything is published. */
const REFUSED_BEFORE_SENDING: readonly string[] = ["auth", "rate_limit", "validation", "quota", "media"];

/**
 * True when a failed send certainly published nothing: the platform refused the request, or
 * the step failed before the platform was called (no adapter, no usable token). A timeout, a
 * gateway error or anything unexpected is NOT certain: the reply may be out, so the slot of
 * the daily cap stays used.
 */
export function sendCertainlyDidNotHappen(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "AutomationStoreError") return true;
  if (error.name !== "SocialApiError") return false;
  const category = (error as { category?: unknown }).category;
  return typeof category === "string" && REFUSED_BEFORE_SENDING.includes(category);
}

// ---------------------------------------------------------------------------
// Internal actions
// ---------------------------------------------------------------------------

export async function executeCreateNotification(
  action: ActionOf<"create_notification">,
  index: number,
  ctx: ActionContext,
  deps: ExecutorDeps,
): Promise<Outcome> {
  const who = action.recipients === "admins" ? "the owners and admins" : "every member";
  if (ctx.dryRun) return done(`Would notify ${who}.`);

  const userIds = await deps.listRecipients(ctx.workspaceId, action.recipients);
  if (userIds.length === 0) return skipped("There is nobody to notify.");

  const result = await deps.notify(userIds, {
    workspaceId: ctx.workspaceId,
    type: "automation.notification",
    severity: "info",
    title: action.title,
    body: action.body ?? `From the automation "${ctx.workflowName}".`,
    entityType: ctx.target?.kind ?? "automation_workflow",
    entityId: ctx.target?.id ?? ctx.workflowId,
    // One notification per run and step, however often the step is repeated.
    dedupeKey: `automation:${ctx.runId}:${index}`,
  });
  if (!result.ok) return failed("The notification could not be saved.");
  return done(`Notified ${result.recipients} ${result.recipients === 1 ? "person" : "people"}.`);
}

export async function executeAssignToMember(
  action: ActionOf<"assign_to_member">,
  _index: number,
  ctx: ActionContext,
  deps: ExecutorDeps,
): Promise<Outcome> {
  if (!ctx.target) return skipped(NO_TARGET);
  const what = ctx.target.kind === "comment" ? "comment" : "conversation";
  if (ctx.dryRun) return done(`Would assign the ${what} to the chosen member.`);

  if (!(await deps.isActiveMember(ctx.workspaceId, action.userId))) {
    return failed("The chosen member is no longer an active member of this workspace.");
  }
  await deps.assign(ctx.workspaceId, { kind: ctx.target.kind, id: ctx.target.id }, action.userId);
  return done(`Assigned the ${what} to the chosen member.`);
}

export async function executeArchive(
  _action: ActionOf<"archive">,
  _index: number,
  ctx: ActionContext,
  deps: ExecutorDeps,
): Promise<Outcome> {
  if (!ctx.target) return skipped(NO_TARGET);
  const what = ctx.target.kind === "comment" ? "Archived the comment." : "Closed the conversation.";
  if (ctx.dryRun) return done(ctx.target.kind === "comment" ? "Would archive the comment." : "Would close the conversation.");

  await deps.archive(ctx.workspaceId, { kind: ctx.target.kind, id: ctx.target.id });
  return done(what);
}

export async function executeCreateDraftPost(
  action: ActionOf<"create_draft_post">,
  _index: number,
  ctx: ActionContext,
  deps: ExecutorDeps,
): Promise<Outcome> {
  if (ctx.dryRun) return done("Would create a draft post. Nothing is published.");
  await deps.createDraftPost({
    workspaceId: ctx.workspaceId,
    title: action.title && action.title !== "" ? action.title : null,
    content: action.content,
    accountIds: action.accountIds,
  });
  return done("Created a draft post. Nothing was published.");
}

// ---------------------------------------------------------------------------
// Replies and messages
// ---------------------------------------------------------------------------

/** Why the account cannot answer this target, or null when it can. */
function cannotAnswer(account: ActionAccount | null, target: ActionTarget | null): string | null {
  if (!target) return NO_TARGET;
  if (!account) return "The account of this event is no longer connected.";
  if (target.kind === "comment" && !account.canReplyToComments) {
    return `${platformName(account)} does not let this account reply to comments through its API.`;
  }
  if (target.kind === "conversation") {
    if (!account.canSendMessages) return `${platformName(account)} does not let this account send messages through its API.`;
    if (!target.participantExternalId) return `${platformName(account)} did not say who this person is, so a message cannot be addressed.`;
  }
  return null;
}

/** Puts a text into the approval queue. A message whose reply window is already closed is not queued. */
async function queueForApproval(
  text: string,
  aiGenerationId: string | null,
  ctx: ActionContext,
  account: ActionAccount,
  target: ActionTarget,
  deps: ExecutorDeps,
  why: string,
): Promise<Outcome> {
  let expiresAt: Date | null = null;
  if (target.kind === "conversation") {
    const window = getReplyWindowState({ platform: account.platform, lastInboundAt: target.lastInboundAt, now: ctx.now });
    if (!window.canSend) {
      return skipped(`${platformName(account)}'s reply window for this conversation is closed, so no reply was prepared.`);
    }
    expiresAt = computeReplyWindowExpiry(account.platform, target.lastInboundAt);
  }
  if (ctx.dryRun) return { status: "waiting_approval", message: `Would wait in the approval queue. ${why}` };

  const suggestion = await deps.createSuggestion({
    workspaceId: ctx.workspaceId,
    runId: ctx.runId,
    targetType: target.kind === "comment" ? "comment" : "message",
    commentId: target.kind === "comment" ? target.id : null,
    conversationId: target.kind === "conversation" ? target.id : null,
    text,
    aiGenerationId,
    expiresAt,
  });
  return { status: "waiting_approval", message: `Waiting in the approval queue. ${why}`, suggestionId: suggestion.id };
}

/**
 * A fixed-text reply or message. Without the opt-in it goes to the approval queue. With it,
 * it is sent only on a platform that allows automated replies, inside the reply window and
 * under today's cap; at the cap it falls back to the approval queue.
 */
export async function executeOutbound(
  action: ActionOf<"send_reply" | "send_message" | "send_template_reply">,
  _index: number,
  ctx: ActionContext,
  deps: ExecutorDeps,
): Promise<Outcome> {
  const { account, target } = ctx;
  const blocked = cannotAnswer(account, target);
  if (blocked || !account || !target) return skipped(blocked ?? NO_TARGET);
  if (action.type === "send_reply" && target.kind !== "comment") return skipped("This action answers comments only.");
  if (action.type === "send_message" && target.kind !== "conversation") return skipped("This action answers messages only.");

  if (!ctx.autoSend.enabled || ctx.autoSend.dailyCap === null) {
    return queueForApproval(action.text, null, ctx, account, target, deps, "Nothing is sent until a person approves it.");
  }
  if (!platformAllowsAutoSend(account.platform)) {
    return queueForApproval(
      action.text, null, ctx, account, target, deps,
      `Sending without approval is not offered for ${platformName(account)}.`,
    );
  }

  if (target.kind === "conversation") {
    const window = getReplyWindowState({ platform: account.platform, lastInboundAt: target.lastInboundAt, now: ctx.now });
    if (!window.canSend) {
      return skipped(`Not sent: ${platformName(account)}'s reply window for this conversation is closed.`);
    }
  }

  if (ctx.dryRun) {
    return {
      status: "succeeded",
      message: `Would send without approval (auto-send is on, up to ${ctx.autoSend.dailyCap} a day). Nothing was sent in this test.`,
    };
  }

  if (!(await deps.reserveAutoSend(ctx.workflowId, ctx.autoSend.dailyCap))) {
    return queueForApproval(
      action.text, null, ctx, account, target, deps,
      `Today's auto-send limit of ${ctx.autoSend.dailyCap} is reached.`,
    );
  }

  try {
    if (target.kind === "comment") await deps.sendCommentReply(ctx, account, target, action.text);
    else await deps.sendMessage(ctx, account, target, action.text);
  } catch (error) {
    const what = target.kind === "comment" ? "reply" : "message";
    const reason = `${platformName(account)} did not accept the ${what}: ${describeError(error)}`;
    // A send that certainly did not happen must not use up the daily cap.
    if (!sendCertainlyDidNotHappen(error)) {
      return failed(`${reason} It still counts towards today's auto-send limit, because it is not certain that nothing was sent.`);
    }
    const released = await deps.releaseAutoSend(ctx.workflowId).catch(() => false);
    return failed(
      released
        ? reason
        : `${reason} It still counts towards today's auto-send limit: the slot could not be given back.`,
    );
  }
  return {
    status: "succeeded",
    message: target.kind === "comment" ? "Sent the reply without approval (auto-send)." : "Sent the message without approval (auto-send).",
    autoSent: true,
  };
}

/** An AI draft. Always ends in the approval queue; skipped with the reason when AI cannot run. */
export async function executeDraftAiReply(
  action: ActionOf<"draft_ai_reply">,
  _index: number,
  ctx: ActionContext,
  deps: ExecutorDeps,
): Promise<Outcome> {
  const { account, target } = ctx;
  const blocked = cannotAnswer(account, target);
  if (blocked || !account || !target) return skipped(blocked ?? NO_TARGET);

  const incoming = target.body?.trim() ?? "";
  if (incoming === "") return skipped("There is no text to answer.");
  if (ctx.dryRun) {
    return { status: "waiting_approval", message: "Would draft a reply with AI and wait in the approval queue. No AI call was made in this test." };
  }

  const draft = await deps.draftReply({
    workspaceId: ctx.workspaceId,
    targetType: target.kind === "comment" ? "comment" : "message",
    platform: account.platform,
    incomingText: incoming,
    authorName: target.kind === "comment" ? target.authorName : target.participantName,
    postText: target.kind === "comment" ? target.postText : null,
    tone: action.tone,
    brandNotes: action.brandNotes && action.brandNotes !== "" ? action.brandNotes : undefined,
  });
  if (draft.status === "unavailable") return skipped(draft.reason);

  return queueForApproval(draft.text, draft.generationId, ctx, account, target, deps, "An AI draft is never sent without a person approving it.");
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

async function dispatch(action: AutomationAction, index: number, ctx: ActionContext, deps: ExecutorDeps): Promise<Outcome> {
  switch (action.type) {
    case "create_notification":
      return executeCreateNotification(action, index, ctx, deps);
    case "assign_to_member":
      return executeAssignToMember(action, index, ctx, deps);
    case "archive":
      return executeArchive(action, index, ctx, deps);
    case "draft_ai_reply":
      return executeDraftAiReply(action, index, ctx, deps);
    case "send_reply":
    case "send_message":
    case "send_template_reply":
      return executeOutbound(action, index, ctx, deps);
    case "create_draft_post":
      return executeCreateDraftPost(action, index, ctx, deps);
  }
}

/** Runs one action and returns its step result. A thrown error becomes a failed step. */
export async function executeAction(action: AutomationAction, index: number, ctx: ActionContext, deps: ExecutorDeps): Promise<StepResult> {
  let outcome: Outcome;
  try {
    outcome = await dispatch(action, index, ctx, deps);
  } catch (error) {
    outcome = failed(`The step stopped with an error (${describeError(error)}).`);
  }
  return { kind: "action", index, type: action.type, ...outcome, at: ctx.now.toISOString() };
}
