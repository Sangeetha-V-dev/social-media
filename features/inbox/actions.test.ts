import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  fakeContext,
  fakeSupabase,
  TEST_IDS,
  type AuthState,
  type FakeResult,
  type FakeSupabase,
} from "@/features/workspaces/test-support";
import type { Role } from "@/lib/dal/permissions";
import { SocialApiError } from "@/lib/social/errors";

import {
  assignConversationAction,
  markConversationReadAction,
  sendMessageAction,
  setConversationStatusAction,
} from "./actions";

const mocks = vi.hoisted(() => ({
  auth: { signedIn: true, ctx: null } as { signedIn: boolean; ctx: unknown },
  refresh: vi.fn(),
  rateLimit: vi.fn(),
  logActivity: vi.fn(),
  notify: vi.fn(),
  getAdapter: vi.fn(),
  getAdapterContext: vi.fn(),
  recordSentMessage: vi.fn(),
  adapter: { sendMessage: vi.fn() },
}));

vi.mock("next/cache", () => ({ refresh: mocks.refresh }));
vi.mock("@/lib/dal/workspace", async () => {
  const support = await import("@/features/workspaces/test-support");
  return {
    authorizeAction: (slug: string, permission: Parameters<ReturnType<typeof support.authorizeWith>>[1]) =>
      support.authorizeWith(mocks.auth as AuthState)(slug, permission),
    // Only reached through ./queries, which the actions import for the text limit.
    requireWorkspacePermission: vi.fn(),
  };
});
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/notifications/notify", () => ({ notify: mocks.notify }));
vi.mock("@/lib/social/registry", () => ({ getAdapter: mocks.getAdapter }));
vi.mock("@/lib/social/oauth/tokens", () => ({ getAdapterContext: mocks.getAdapterContext }));
vi.mock("./worker", () => ({ recordSentMessage: mocks.recordSentMessage }));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const CONVERSATION_ID = "d0000000-0000-4000-8000-000000000001";
const ACCOUNT_ID = "aaaaaaaa-0000-4000-8000-0000000000a1";
const ADAPTER_CONTEXT = { socialAccountId: ACCOUNT_ID };
const NOW = new Date("2026-11-29T12:00:00.000Z");
const HOUR = 3_600_000;

const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR).toISOString();

function conversationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CONVERSATION_ID,
    social_account_id: ACCOUNT_ID,
    participant_external_id: "600000000000001",
    last_inbound_at: hoursAgo(1),
    status: "open",
    ...overrides,
  };
}

function accountRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ACCOUNT_ID,
    platform: "facebook",
    external_account_id: "100000000000001",
    status: "active",
    capabilities: {},
    ...overrides,
  };
}

function signIn(role: Role, tables: Record<string, FakeResult | FakeResult[]> = {}): FakeSupabase {
  const supabase = fakeSupabase({
    conversations: { data: conversationRow() },
    social_accounts: { data: accountRow() },
    ...tables,
  });
  mocks.auth.signedIn = true;
  mocks.auth.ctx = fakeContext(role, supabase.client);
  return supabase;
}

const send = { workspaceSlug: "acme", conversationId: CONVERSATION_ID, text: "Hi, how can we help?" };
const read = { workspaceSlug: "acme", conversationId: CONVERSATION_ID };
const assign = { ...read, assigneeId: TEST_IDS.otherUser };
const status = { ...read, status: "closed" };

function expectNothingSent(supabase?: FakeSupabase) {
  if (supabase) expect(supabase.from).not.toHaveBeenCalled();
  expect(mocks.getAdapterContext).not.toHaveBeenCalled();
  expect(mocks.adapter.sendMessage).not.toHaveBeenCalled();
  expect(mocks.recordSentMessage).not.toHaveBeenCalled();
  expect(mocks.logActivity).not.toHaveBeenCalled();
  expect(mocks.refresh).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.logActivity.mockResolvedValue(true);
  mocks.notify.mockResolvedValue({ ok: true, recipients: 1 });
  mocks.getAdapter.mockReturnValue(mocks.adapter);
  mocks.getAdapterContext.mockResolvedValue(ADAPTER_CONTEXT);
  mocks.adapter.sendMessage.mockResolvedValue({ externalId: "m_sent_1", url: null });
  mocks.recordSentMessage.mockResolvedValue({ id: "e0000000-0000-4000-8000-000000000001" });
});

afterEach(() => {
  vi.useRealTimers();
});

describe.each([
  ["sendMessageAction", sendMessageAction, send, ["viewer", "contributor"]],
  ["assignConversationAction", assignConversationAction, assign, ["viewer", "contributor"]],
  ["setConversationStatusAction", setConversationStatusAction, status, ["viewer", "contributor"]],
  // Reading is allowed for every role; see the tests of the action below.
  ["markConversationReadAction", markConversationReadAction, read, []],
] as const)("%s: guards", (_name, action, validInput, forbiddenRoles) => {
  it("refuses a signed-out caller", async () => {
    mocks.auth.signedIn = false;
    mocks.auth.ctx = null;

    const result = await action(validInput);

    expect(result).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    expectNothingSent();
  });

  it("answers NOT_FOUND to a member of another workspace", async () => {
    const supabase = signIn("owner");

    const result = await action({ ...validInput, workspaceSlug: "globex" });

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expectNothingSent(supabase);
  });

  it.each(forbiddenRoles)("refuses a %s, who can read but not act", async (role) => {
    const supabase = signIn(role);

    const result = await action(validInput);

    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expectNothingSent(supabase);
  });

  it.each([
    ["an id that is not a UUID", { ...validInput, conversationId: "42" }],
    ["a filter injection attempt", { ...validInput, conversationId: "1,workspace_id.neq.x" }],
    ["no conversation", { workspaceSlug: "acme" }],
  ])("rejects %s as invalid input", async (_label, input) => {
    const supabase = signIn("owner");

    const result = await action(input);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("VALIDATION");
      expect(result.error.fieldErrors?.conversationId).toBeDefined();
    }
    expectNothingSent(supabase);
  });
});

describe("invalid input", () => {
  it.each([
    ["an empty message", sendMessageAction, { ...send, text: " \n " }, "text"],
    ["a message that is too long", sendMessageAction, { ...send, text: "x".repeat(2001) }, "text"],
    ["a message that is not text", sendMessageAction, { ...send, text: ["hi"] }, "text"],
    ["an unknown status", setConversationStatusAction, { ...status, status: "deleted" }, "status"],
    ["an assignee that is not a UUID", assignConversationAction, { ...assign, assigneeId: "me" }, "assigneeId"],
  ] as const)("rejects %s", async (_label, action, input, field) => {
    const supabase = signIn("owner");

    const result = await action(input);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("VALIDATION");
      expect(result.error.fieldErrors?.[field]).toBeDefined();
    }
    expectNothingSent(supabase);
  });
});

describe("sendMessageAction", () => {
  it("sends inside the reply window, then records the message, audits it without the text and refreshes", async () => {
    const supabase = signIn("editor");

    const result = await sendMessageAction({ ...send, text: "  Hi, how can we help?  " });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toMatchObject({ direction: "outbound", body: "Hi, how can we help?", status: "sent", sentBy: TEST_IDS.user });
    }

    const lookup = supabase.queriesFor("conversations")[0];
    expect(lookup?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(lookup?.has("eq", "id", CONVERSATION_ID)).toBe(true);
    expect(supabase.queriesFor("social_accounts")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);

    expect(mocks.rateLimit).toHaveBeenCalledWith("engagementReply", TEST_IDS.user);
    expect(mocks.adapter.sendMessage).toHaveBeenCalledWith(ADAPTER_CONTEXT, {
      recipientExternalId: "600000000000001",
      text: "Hi, how can we help?",
      lastInboundAt: new Date(hoursAgo(1)),
    });
    expect(mocks.adapter.sendMessage.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.recordSentMessage.mock.invocationCallOrder[0] ?? 0,
    );
    expect(mocks.recordSentMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        account: expect.objectContaining({ id: ACCOUNT_ID, workspaceId: TEST_IDS.workspace, platform: "facebook" }),
        conversationId: CONVERSATION_ID,
        externalMessageId: "m_sent_1",
        text: "Hi, how can we help?",
        userId: TEST_IDS.user,
      }),
    );

    const [, action, entity, metadata] = mocks.logActivity.mock.calls[0] ?? [];
    expect(action).toBe("message.sent");
    expect(entity).toEqual({ type: "conversation", id: CONVERSATION_ID });
    expect(metadata).toEqual({ platform: "facebook", socialAccountId: ACCOUNT_ID, length: 20 });
    expect(JSON.stringify(mocks.logActivity.mock.calls)).not.toContain("how can we help");
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["exactly 24 hours after the last message", hoursAgo(24)],
    ["a week after the last message", hoursAgo(24 * 7)],
  ])("blocks the message with an explanation %s, and sends nothing", async (_label, lastInboundAt) => {
    signIn("editor", { conversations: { data: conversationRow({ last_inbound_at: lastInboundAt }) } });

    const result = await sendMessageAction(send);

    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    if (!result.ok) {
      expect(result.error.message).toContain("The reply window is closed");
      expect(result.error.message).toContain("Facebook allows a reply only within 24 hours");
    }
    expect(mocks.getAdapterContext).not.toHaveBeenCalled();
    expect(mocks.adapter.sendMessage).not.toHaveBeenCalled();
    expect(mocks.recordSentMessage).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("allows a message one minute before the window closes", async () => {
    signIn("editor", {
      conversations: { data: conversationRow({ last_inbound_at: new Date(NOW.getTime() - 24 * HOUR + 60_000).toISOString() }) },
    });

    expect((await sendMessageAction(send)).ok).toBe(true);
    expect(mocks.adapter.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("blocks a first message: the person has to write first", async () => {
    signIn("editor", { conversations: { data: conversationRow({ last_inbound_at: null }) } });

    const result = await sendMessageAction(send);

    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    if (!result.ok) expect(result.error.message).toContain("has not written yet");
    expect(mocks.adapter.sendMessage).not.toHaveBeenCalled();
  });

  it("decides the window on the server clock, whatever the client sends", async () => {
    signIn("editor", { conversations: { data: conversationRow({ last_inbound_at: hoursAgo(30) }) } });

    const result = await sendMessageAction({ ...send, lastInboundAt: NOW.toISOString(), now: hoursAgo(29) });

    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(mocks.adapter.sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["youtube", "YouTube has no messaging API"],
    ["linkedin", "LinkedIn does not open its messaging API"],
  ])("answers NOT_SUPPORTED on %s, which has no messaging for this app", async (platform, reason) => {
    signIn("editor", { social_accounts: { data: accountRow({ platform }) } });

    const result = await sendMessageAction(send);

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    if (!result.ok) expect(result.error.message).toContain(reason);
    expect(mocks.adapter.sendMessage).not.toHaveBeenCalled();
  });

  it("answers NOT_SUPPORTED when the account was connected without the messaging permission", async () => {
    signIn("editor", { social_accounts: { data: accountRow({ capabilities: { messaging: { send: false } } }) } });

    const result = await sendMessageAction(send);

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    if (!result.ok) expect(result.error.message).toContain("accept the messaging permissions");
    expect(mocks.adapter.sendMessage).not.toHaveBeenCalled();
  });

  it("measures an Instagram message in bytes: 1,000 fit, 1,001 do not", async () => {
    signIn("editor", { social_accounts: { data: accountRow({ platform: "instagram" }) } });
    // 334 × "é" is 668 bytes; with 333 more characters the message is 1,001 bytes but only 667 characters.
    const tooLong = "é".repeat(334) + "x".repeat(333);

    const refused = await sendMessageAction({ ...send, text: tooLong });

    expect(refused).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!refused.ok) expect(refused.error.fieldErrors?.text?.[0]).toContain("at most 1,000 bytes");
    expect(mocks.adapter.sendMessage).not.toHaveBeenCalled();

    const accepted = await sendMessageAction({ ...send, text: "é".repeat(334) + "x".repeat(332) });
    expect(accepted.ok).toBe(true);
  });

  it("is refused when the caller has sent too many messages", async () => {
    const supabase = signIn("editor");
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 9 });

    const result = await sendMessageAction(send);

    expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 9 } });
    expectNothingSent(supabase);
  });

  it("answers NOT_FOUND for a conversation that is not in this workspace", async () => {
    signIn("editor", { conversations: { data: null } });

    expect(await sendMessageAction(send)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(mocks.adapter.sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["auth", "PLATFORM_ERROR", "Reconnect the account"],
    ["rate_limit", "PLATFORM_ERROR", "is limiting requests"],
    ["platform", "PLATFORM_ERROR", "did not answer. Nothing was sent"],
  ] as const)("turns a %s failure into a plain message and records nothing", async (category, code, fragment) => {
    signIn("editor");
    mocks.adapter.sendMessage.mockRejectedValue(
      new SocialApiError({ category, platform: "facebook", message: "(#10) raw platform text", code: "10" }),
    );

    const result = await sendMessageAction(send);

    expect(result).toMatchObject({ ok: false, error: { code } });
    if (!result.ok) {
      expect(result.error.message).toContain(fragment);
      expect(result.error.message).not.toContain("#10");
    }
    expect(mocks.recordSentMessage).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("answers CONFLICT when the platform itself says the window has closed", async () => {
    signIn("editor");
    mocks.adapter.sendMessage.mockRejectedValue(
      new SocialApiError({ category: "validation", platform: "facebook", code: "outside_reply_window", message: "closed" }),
    );

    const result = await sendMessageAction(send);

    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    if (!result.ok) expect(result.error.message).toContain("The reply window is closed");
  });

  it("still audits, and tells the person not to resend, when the sent message could not be stored", async () => {
    signIn("editor");
    mocks.recordSentMessage.mockRejectedValue(new Error("db down"));

    const result = await sendMessageAction(send);

    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    if (!result.ok) expect(result.error.message).toContain("Do not send it again");
    expect(mocks.logActivity).toHaveBeenCalledTimes(1);
  });
});

describe("markConversationReadAction", () => {
  it("clears the unread count of that conversation in that workspace", async () => {
    const supabase = signIn("editor", { conversations: { data: null } });

    const result = await markConversationReadAction(read);

    expect(result).toEqual({ ok: true, data: undefined });
    const update = supabase.queriesFor("conversations")[0];
    expect(update?.argsOf("update")).toEqual([{ unread_count: 0 }]);
    expect(update?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(update?.has("eq", "id", CONVERSATION_ID)).toBe(true);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it.each(["viewer", "contributor"] as const)("changes nothing for a %s: reading does not mark it read for the team", async (role) => {
    const supabase = signIn(role);

    const result = await markConversationReadAction(read);

    expect(result).toEqual({ ok: true, data: undefined });
    expect(supabase.from).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe("triage rate limit", () => {
  it("stops assigning and status changes, with their own rule, before any write", async () => {
    const supabase = signIn("editor", {});
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 20 });

    for (const result of [
      await assignConversationAction(assign),
      await setConversationStatusAction({ ...status, status: "closed" }),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 20 } });
    }
    expect(mocks.rateLimit).toHaveBeenCalledWith("engagementTriage", TEST_IDS.user);
    expect(mocks.rateLimit).not.toHaveBeenCalledWith("engagementReply", expect.anything());
    expect(supabase.from).not.toHaveBeenCalled();
  });
});

describe("assignConversationAction", () => {
  it("assigns to an active member who can reply and notifies them", async () => {
    const supabase = signIn("admin", {
      workspace_members: { data: { role: "editor" } },
      conversations: { data: [{ id: CONVERSATION_ID }] },
    });

    const result = await assignConversationAction(assign);

    expect(result).toEqual({ ok: true, data: undefined });
    expect(supabase.queriesFor("workspace_members")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    const update = supabase.queriesFor("conversations")[0];
    expect(update?.argsOf("update")).toEqual([{ assigned_to: TEST_IDS.otherUser }]);
    expect(update?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(mocks.notify).toHaveBeenCalledWith(
      [TEST_IDS.otherUser],
      expect.objectContaining({ type: "conversation.assigned", actionUrl: `/w/acme/inbox/${CONVERSATION_ID}` }),
    );
  });

  it.each([
    ["someone who is not a member", null],
    ["a contributor, who cannot reply", { role: "contributor" }],
  ])("refuses %s", async (_label, member) => {
    const supabase = signIn("admin", { workspace_members: { data: member } });

    const result = await assignConversationAction(assign);

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.queriesFor("conversations")).toHaveLength(0);
  });

  it("answers NOT_FOUND when no conversation of this workspace was changed", async () => {
    signIn("admin", { conversations: { data: [] } });

    const result = await assignConversationAction({ ...assign, assigneeId: null });

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});

describe("setConversationStatusAction", () => {
  it.each(["open", "pending", "closed", "spam"] as const)("sets %s inside the workspace", async (next) => {
    const supabase = signIn("editor", { conversations: { data: [{ id: CONVERSATION_ID }] } });

    const result = await setConversationStatusAction({ ...status, status: next });

    expect(result).toEqual({ ok: true, data: undefined });
    const update = supabase.queriesFor("conversations")[0];
    expect(update?.argsOf("update")).toEqual([{ status: next }]);
    expect(update?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(update?.has("eq", "id", CONVERSATION_ID)).toBe(true);
    // Nothing is sent to the platform.
    expect(mocks.getAdapterContext).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for a conversation of another workspace", async () => {
    signIn("editor", { conversations: { data: [] } });

    expect(await setConversationStatusAction(status)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});
