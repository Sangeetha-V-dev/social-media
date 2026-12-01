// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import type { AutomationAction } from "@/lib/automations/definition";

import {
  executeAction,
  type ActionAccount,
  type ActionContext,
  type CommentTarget,
  type ConversationTarget,
  type ExecutorDeps,
} from "./executors";

const NOW = new Date("2026-11-30T12:00:00.000Z");
const USER = "a0000000-0000-4000-8000-000000000001";
const SUGGESTION = "eeeeeeee-0000-4000-8000-000000000001";

const instagram: ActionAccount = {
  id: "aaaaaaaa-0000-4000-8000-0000000000a2",
  platform: "instagram",
  displayName: "Acme IG",
  externalAccountId: "ig-1",
  canReplyToComments: true,
  canSendMessages: true,
};
const youtube: ActionAccount = { ...instagram, id: "aaaaaaaa-0000-4000-8000-0000000000a4", platform: "youtube", displayName: "Acme YT", canSendMessages: false };

const comment: CommentTarget = {
  kind: "comment",
  id: "cccccccc-0000-4000-8000-000000000001",
  externalCommentId: "ext-c-1",
  externalPostId: "ext-p-1",
  threadExternalCommentId: "ext-c-1",
  body: "Where is my order? <b>angry</b>",
  authorName: "Sam",
  postText: "New product",
};

const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

const conversation = (lastInboundAt: string | null = hoursAgo(1)): ConversationTarget => ({
  kind: "conversation",
  id: "dddddddd-0000-4000-8000-000000000001",
  messageId: "dddddddd-0000-4000-8000-000000000002",
  body: "Hello, are you open today?",
  participantExternalId: "psid-1",
  participantName: "Sam",
  lastInboundAt,
});

function fakeDeps(overrides: Partial<ExecutorDeps> = {}) {
  const deps = {
    listRecipients: vi.fn<ExecutorDeps["listRecipients"]>(async () => [USER, "a0000000-0000-4000-8000-000000000002"]),
    notify: vi.fn<ExecutorDeps["notify"]>(async (userIds) => ({ ok: true, recipients: userIds.length })),
    isActiveMember: vi.fn<ExecutorDeps["isActiveMember"]>(async () => true),
    assign: vi.fn<ExecutorDeps["assign"]>(async () => undefined),
    archive: vi.fn<ExecutorDeps["archive"]>(async () => undefined),
    draftReply: vi.fn<ExecutorDeps["draftReply"]>(async () => ({ status: "drafted", text: "Sorry about that!", generationId: "99999999-0000-4000-8000-000000000001" })),
    createSuggestion: vi.fn<ExecutorDeps["createSuggestion"]>(async () => ({ id: SUGGESTION })),
    reserveAutoSend: vi.fn<ExecutorDeps["reserveAutoSend"]>(async () => true),
    releaseAutoSend: vi.fn<ExecutorDeps["releaseAutoSend"]>(async () => true),
    sendCommentReply: vi.fn<ExecutorDeps["sendCommentReply"]>(async () => ({ externalId: "ext-reply-1" })),
    sendMessage: vi.fn<ExecutorDeps["sendMessage"]>(async () => ({ externalId: "ext-msg-1" })),
    createDraftPost: vi.fn<ExecutorDeps["createDraftPost"]>(async () => ({ postId: "ffffffff-0000-4000-8000-000000000001" })),
  };
  return Object.assign(deps, overrides);
}

function context(overrides: Partial<ActionContext> = {}): ActionContext {
  return {
    runId: "11111111-0000-4000-8000-000000000001",
    workflowId: "22222222-0000-4000-8000-000000000001",
    workflowName: "Negative comments",
    workspaceId: "aaaaaaaa-0000-4000-8000-000000000001",
    workspaceSlug: "acme",
    trigger: "comment_received",
    account: instagram,
    target: comment,
    autoSend: { enabled: false, dailyCap: null },
    now: NOW,
    dryRun: false,
    ...overrides,
  };
}

const optIn = { enabled: true, dailyCap: 20 };
const template: AutomationAction = { type: "send_template_reply", text: "Thanks for reaching out!" };

function expectNothingSent(deps: ReturnType<typeof fakeDeps>) {
  expect(deps.sendCommentReply).not.toHaveBeenCalled();
  expect(deps.sendMessage).not.toHaveBeenCalled();
}

describe("create_notification", () => {
  const action: AutomationAction = { type: "create_notification", recipients: "admins", title: "Negative comment", body: "Take a look." };

  it("notifies the chosen group once per run and step", async () => {
    const deps = fakeDeps();
    const step = await executeAction(action, 0, context(), deps);

    expect(step).toMatchObject({ kind: "action", index: 0, type: "create_notification", status: "succeeded", message: "Notified 2 people." });
    expect(deps.listRecipients).toHaveBeenCalledWith("aaaaaaaa-0000-4000-8000-000000000001", "admins");
    expect(deps.notify.mock.calls[0]?.[1]).toMatchObject({
      workspaceId: "aaaaaaaa-0000-4000-8000-000000000001",
      title: "Negative comment",
      body: "Take a look.",
      entityType: "comment",
      entityId: comment.id,
      dedupeKey: "automation:11111111-0000-4000-8000-000000000001:0",
    });
  });

  it("is skipped when nobody can be notified, and fails when the write fails", async () => {
    expect((await executeAction(action, 0, context(), fakeDeps({ listRecipients: vi.fn(async () => []) }))).status).toBe("skipped");
    expect((await executeAction(action, 0, context(), fakeDeps({ notify: vi.fn(async () => ({ ok: false, recipients: 0 })) }))).status).toBe("failed");
  });
});

describe("assign_to_member", () => {
  const action: AutomationAction = { type: "assign_to_member", userId: USER };

  it("assigns the comment or the conversation", async () => {
    const deps = fakeDeps();
    expect((await executeAction(action, 1, context(), deps)).status).toBe("succeeded");
    expect(deps.assign).toHaveBeenCalledWith("aaaaaaaa-0000-4000-8000-000000000001", { kind: "comment", id: comment.id }, USER);

    await executeAction(action, 1, context({ trigger: "message_received", target: conversation() }), deps);
    expect(deps.assign).toHaveBeenLastCalledWith(expect.any(String), { kind: "conversation", id: conversation().id }, USER);
  });

  it("fails when the member left the workspace, and assigns nothing", async () => {
    const deps = fakeDeps({ isActiveMember: vi.fn(async () => false) });
    const step = await executeAction(action, 1, context(), deps);
    expect(step.status).toBe("failed");
    expect(deps.assign).not.toHaveBeenCalled();
  });

  it("is skipped when the trigger has nothing to assign", async () => {
    expect((await executeAction(action, 0, context({ trigger: "schedule", target: null, account: null }), fakeDeps())).status).toBe("skipped");
  });
});

describe("archive and create_draft_post", () => {
  it("archives a comment and closes a conversation", async () => {
    const deps = fakeDeps();
    expect((await executeAction({ type: "archive" }, 0, context(), deps)).message).toBe("Archived the comment.");
    expect((await executeAction({ type: "archive" }, 0, context({ target: conversation() }), deps)).message).toBe("Closed the conversation.");
    expect(deps.archive).toHaveBeenCalledTimes(2);
  });

  it("creates a draft post and says that nothing was published", async () => {
    const deps = fakeDeps();
    const step = await executeAction({ type: "create_draft_post", content: "Weekly recap", accountIds: [instagram.id] }, 0, context({ trigger: "schedule", target: null, account: null }), deps);
    expect(step).toMatchObject({ status: "succeeded", message: "Created a draft post. Nothing was published." });
    expect(deps.createDraftPost).toHaveBeenCalledWith({
      workspaceId: "aaaaaaaa-0000-4000-8000-000000000001",
      title: null,
      content: "Weekly recap",
      accountIds: [instagram.id],
    });
  });

  it("turns a thrown error into a failed step without the error text", async () => {
    const deps = fakeDeps({ archive: vi.fn(async () => { throw new TypeError("secret detail"); }) });
    const step = await executeAction({ type: "archive" }, 0, context(), deps);
    expect(step.status).toBe("failed");
    expect(step.message).toBe("The step stopped with an error (TypeError).");
  });
});

describe("draft_ai_reply", () => {
  const action: AutomationAction = { type: "draft_ai_reply", tone: "friendly" };

  it("drafts with AI and parks the text in the approval queue", async () => {
    const deps = fakeDeps();
    const step = await executeAction(action, 2, context(), deps);

    expect(step).toMatchObject({ status: "waiting_approval", suggestionId: SUGGESTION });
    expect(deps.draftReply).toHaveBeenCalledWith(
      expect.objectContaining({ targetType: "comment", platform: "instagram", incomingText: comment.body, tone: "friendly", postText: "New product" }),
    );
    expect(deps.createSuggestion).toHaveBeenCalledWith({
      workspaceId: "aaaaaaaa-0000-4000-8000-000000000001",
      runId: "11111111-0000-4000-8000-000000000001",
      targetType: "comment",
      commentId: comment.id,
      conversationId: null,
      text: "Sorry about that!",
      aiGenerationId: "99999999-0000-4000-8000-000000000001",
      expiresAt: null,
    });
    expectNothingSent(deps);
  });

  it("never sends an AI draft directly, even with the auto-send opt-in", async () => {
    const deps = fakeDeps();
    const step = await executeAction(action, 0, context({ autoSend: optIn }), deps);
    expect(step.status).toBe("waiting_approval");
    expect(deps.reserveAutoSend).not.toHaveBeenCalled();
    expectNothingSent(deps);
  });

  it("is skipped with the recorded reason when AI is unavailable or credits are used up", async () => {
    const deps = fakeDeps({ draftReply: vi.fn(async () => ({ status: "unavailable" as const, reason: "Skipped: this month's AI credits of the plan are used up, so no draft was written." })) });
    const step = await executeAction(action, 0, context(), deps);
    expect(step).toMatchObject({ status: "skipped", message: "Skipped: this month's AI credits of the plan are used up, so no draft was written." });
    expect(deps.createSuggestion).not.toHaveBeenCalled();
  });

  it("is skipped when the platform cannot reply, without spending an AI call", async () => {
    const deps = fakeDeps();
    const step = await executeAction(action, 0, context({ account: { ...instagram, canReplyToComments: false } }), deps);
    expect(step.status).toBe("skipped");
    expect(deps.draftReply).not.toHaveBeenCalled();
  });

  it("sets the expiry of a message draft to the end of the reply window", async () => {
    const deps = fakeDeps();
    await executeAction(action, 0, context({ trigger: "message_received", target: conversation(hoursAgo(2)) }), deps);
    expect(deps.createSuggestion.mock.calls[0]?.[0]).toMatchObject({
      targetType: "message",
      conversationId: conversation().id,
      commentId: null,
      expiresAt: new Date(NOW.getTime() + 22 * 3_600_000),
    });
  });
});

describe("outbound actions", () => {
  it("without the opt-in: creates a pending suggestion and sends nothing", async () => {
    const deps = fakeDeps();
    const step = await executeAction(template, 0, context(), deps);

    expect(step).toMatchObject({ status: "waiting_approval", suggestionId: SUGGESTION });
    expect(step.autoSent).toBeUndefined();
    expect(deps.createSuggestion).toHaveBeenCalledWith(expect.objectContaining({ text: "Thanks for reaching out!", aiGenerationId: null, commentId: comment.id }));
    expect(deps.reserveAutoSend).not.toHaveBeenCalled();
    expectNothingSent(deps);
  });

  it("with the opt-in: sends a comment reply through the adapter dependency", async () => {
    const deps = fakeDeps();
    const step = await executeAction(template, 0, context({ autoSend: optIn }), deps);

    expect(step).toMatchObject({ status: "succeeded", autoSent: true });
    expect(deps.reserveAutoSend).toHaveBeenCalledWith("22222222-0000-4000-8000-000000000001", 20);
    expect(deps.sendCommentReply).toHaveBeenCalledWith(expect.objectContaining({ runId: "11111111-0000-4000-8000-000000000001" }), instagram, comment, "Thanks for reaching out!");
    expect(deps.createSuggestion).not.toHaveBeenCalled();
  });

  it("with the opt-in: sends a message inside the reply window", async () => {
    const deps = fakeDeps();
    const target = conversation(hoursAgo(23));
    const step = await executeAction({ type: "send_message", text: "We are open until 6." }, 0, context({ trigger: "message_received", target, autoSend: optIn }), deps);

    expect(step).toMatchObject({ status: "succeeded", autoSent: true });
    expect(deps.sendMessage).toHaveBeenCalledWith(expect.anything(), instagram, target, "We are open until 6.");
  });

  it.each([
    ["after the window closed", hoursAgo(25)],
    ["exactly when the window closes", hoursAgo(24)],
    ["when the person never wrote", null],
  ])("with the opt-in: refuses a message %s", async (_label, lastInboundAt) => {
    const deps = fakeDeps();
    const step = await executeAction(template, 0, context({ trigger: "message_received", target: conversation(lastInboundAt), autoSend: optIn }), deps);

    expect(step.status).toBe("skipped");
    expect(step.message).toContain("reply window");
    expect(deps.reserveAutoSend).not.toHaveBeenCalled();
    expect(deps.createSuggestion).not.toHaveBeenCalled();
    expectNothingSent(deps);
  });

  it("with the opt-in: falls back to the approval queue when today's cap is reached", async () => {
    const deps = fakeDeps({ reserveAutoSend: vi.fn(async () => false) });
    const step = await executeAction(template, 0, context({ autoSend: optIn }), deps);

    expect(step).toMatchObject({ status: "waiting_approval", suggestionId: SUGGESTION });
    expect(step.message).toContain("limit of 20");
    expectNothingSent(deps);
  });

  it("with the opt-in: a platform outside the policy list still goes to approval", async () => {
    const deps = fakeDeps();
    const step = await executeAction(template, 0, context({ account: youtube, autoSend: optIn }), deps);

    expect(step.status).toBe("waiting_approval");
    expect(step.message).toContain("YouTube");
    expect(deps.reserveAutoSend).not.toHaveBeenCalled();
    expectNothingSent(deps);
  });

  it("an opt-in without a cap is treated as no opt-in", async () => {
    const deps = fakeDeps();
    const step = await executeAction(template, 0, context({ autoSend: { enabled: true, dailyCap: null } }), deps);
    expect(step.status).toBe("waiting_approval");
    expectNothingSent(deps);
  });

  it("reports a platform error as a failed step and gives the slot of the daily cap back", async () => {
    const error = Object.assign(new Error("The comment was deleted."), { name: "SocialApiError", category: "validation" });
    const deps = fakeDeps({ sendCommentReply: vi.fn(async () => { throw error; }) });
    const step = await executeAction(template, 0, context({ autoSend: optIn }), deps);
    expect(step).toMatchObject({ status: "failed", message: "Instagram did not accept the reply: The comment was deleted." });
    expect(step.autoSent).toBeUndefined();
    // The platform refused it: nothing was sent, so it does not use up the cap.
    expect(deps.releaseAutoSend).toHaveBeenCalledTimes(1);
    expect(deps.releaseAutoSend).toHaveBeenCalledWith("22222222-0000-4000-8000-000000000001");
  });

  it.each(["auth", "rate_limit", "validation", "quota", "media"])("gives the slot back when the platform refused with %s", async (category) => {
    const error = Object.assign(new Error("Refused."), { name: "SocialApiError", category });
    const deps = fakeDeps({ sendMessage: vi.fn(async () => { throw error; }) });
    const step = await executeAction({ type: "send_message", text: "Hi" }, 0, context({ trigger: "message_received", target: conversation(hoursAgo(1)), autoSend: optIn }), deps);
    expect(step.status).toBe("failed");
    expect(deps.releaseAutoSend).toHaveBeenCalledTimes(1);
  });

  it("gives the slot back when the step failed before the platform was called", async () => {
    const error = Object.assign(new Error("Automation store failed: adapter.reply_not_supported"), { name: "AutomationStoreError" });
    const deps = fakeDeps({ sendCommentReply: vi.fn(async () => { throw error; }) });
    await executeAction(template, 0, context({ autoSend: optIn }), deps);
    expect(deps.releaseAutoSend).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a timeout", Object.assign(new Error("No answer."), { name: "SocialApiError", category: "network" })],
    ["a platform error (5xx)", Object.assign(new Error("Bad gateway."), { name: "SocialApiError", category: "platform" })],
    ["an unknown outcome", Object.assign(new Error("?"), { name: "SocialApiError", category: "unknown" })],
    ["an unexpected error", new TypeError("boom")],
  ])("keeps the slot after %s, because the reply may be out, and says so", async (_label, error) => {
    const deps = fakeDeps({ sendCommentReply: vi.fn(async () => { throw error; }) });
    const step = await executeAction(template, 0, context({ autoSend: optIn }), deps);
    expect(step.status).toBe("failed");
    expect(step.message).toContain("It still counts towards today's auto-send limit, because it is not certain that nothing was sent.");
    expect(deps.releaseAutoSend).not.toHaveBeenCalled();
  });

  it("says so when the slot could not be given back", async () => {
    const error = Object.assign(new Error("The comment was deleted."), { name: "SocialApiError", category: "validation" });
    const deps = fakeDeps({
      sendCommentReply: vi.fn(async () => { throw error; }),
      releaseAutoSend: vi.fn(async () => false),
    });
    const step = await executeAction(template, 0, context({ autoSend: optIn }), deps);
    expect(step).toMatchObject({
      status: "failed",
      message: "Instagram did not accept the reply: The comment was deleted. It still counts towards today's auto-send limit: the slot could not be given back.",
    });
  });

  it("does not touch the cap when the reply was sent", async () => {
    const deps = fakeDeps();
    await executeAction(template, 0, context({ autoSend: optIn }), deps);
    expect(deps.releaseAutoSend).not.toHaveBeenCalled();
  });

  it.each([
    ["the account cannot reply to comments", context({ account: { ...instagram, canReplyToComments: false }, autoSend: optIn })],
    ["the account cannot send messages", context({ target: conversation(), account: youtube, autoSend: optIn })],
    ["the person is not known", context({ target: { ...conversation(), participantExternalId: null }, autoSend: optIn })],
    ["the account is gone", context({ account: null, autoSend: optIn })],
    ["there is nothing to answer", context({ trigger: "schedule", target: null, autoSend: optIn })],
  ])("is skipped when %s", async (_label, ctx) => {
    const deps = fakeDeps();
    const step = await executeAction(template, 0, ctx, deps);
    expect(step.status).toBe("skipped");
    expect(deps.createSuggestion).not.toHaveBeenCalled();
    expectNothingSent(deps);
  });

  it("send_reply answers comments only and send_message answers messages only", async () => {
    const deps = fakeDeps();
    expect((await executeAction({ type: "send_reply", text: "Hi" }, 0, context({ target: conversation(), autoSend: optIn }), deps)).status).toBe("skipped");
    expect((await executeAction({ type: "send_message", text: "Hi" }, 0, context({ autoSend: optIn }), deps)).status).toBe("skipped");
    expectNothingSent(deps);
  });

  it("does not queue a message whose reply window is already closed", async () => {
    const deps = fakeDeps();
    const step = await executeAction(template, 0, context({ trigger: "message_received", target: conversation(hoursAgo(30)) }), deps);
    expect(step.status).toBe("skipped");
    expect(deps.createSuggestion).not.toHaveBeenCalled();
  });
});

describe("dry run", () => {
  const actions: AutomationAction[] = [
    { type: "create_notification", recipients: "admins", title: "x" },
    { type: "assign_to_member", userId: USER },
    { type: "archive" },
    { type: "draft_ai_reply" },
    template,
    { type: "send_reply", text: "Hi" },
    { type: "create_draft_post", content: "x", accountIds: [] },
  ];

  it.each([
    ["without the opt-in", { enabled: false, dailyCap: null }],
    ["with the opt-in", optIn],
  ])("calls no dependency at all %s", async (_label, autoSend) => {
    const deps = fakeDeps();
    for (const [index, action] of actions.entries()) {
      const step = await executeAction(action, index, context({ dryRun: true, autoSend }), deps);
      expect(step.status).not.toBe("failed");
      expect(step.message).toMatch(/^Would /);
      expect(step.suggestionId).toBeUndefined();
      expect(step.autoSent).toBeUndefined();
    }
    for (const dependency of Object.values(deps)) expect(dependency).not.toHaveBeenCalled();
  });
});
