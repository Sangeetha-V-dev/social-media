import { beforeEach, describe, expect, it, vi } from "vitest";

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
  assignCommentAction,
  deleteCommentAction,
  hideCommentAction,
  replyToCommentAction,
  setCommentStatusAction,
} from "./actions";

const mocks = vi.hoisted(() => ({
  auth: { signedIn: true, ctx: null } as { signedIn: boolean; ctx: unknown },
  refresh: vi.fn(),
  rateLimit: vi.fn(),
  logActivity: vi.fn(),
  notify: vi.fn(),
  getAdapter: vi.fn(),
  getAdapterContext: vi.fn(),
  recordCommentReply: vi.fn(),
  recordCommentHidden: vi.fn(),
  recordCommentDeleted: vi.fn(),
  adapter: {
    replyToComment: vi.fn(),
    setCommentHidden: vi.fn(),
    deleteComment: vi.fn(),
  },
}));

vi.mock("next/cache", () => ({ refresh: mocks.refresh }));
vi.mock("@/lib/dal/workspace", async () => {
  const support = await import("@/features/workspaces/test-support");
  return {
    authorizeAction: (slug: string, permission: Parameters<ReturnType<typeof support.authorizeWith>>[1]) =>
      support.authorizeWith(mocks.auth as AuthState)(slug, permission),
  };
});
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/notifications/notify", () => ({ notify: mocks.notify }));
vi.mock("@/lib/social/registry", () => ({ getAdapter: mocks.getAdapter }));
vi.mock("@/lib/social/oauth/tokens", () => ({ getAdapterContext: mocks.getAdapterContext }));
vi.mock("./worker", () => ({
  recordCommentReply: mocks.recordCommentReply,
  recordCommentHidden: mocks.recordCommentHidden,
  recordCommentDeleted: mocks.recordCommentDeleted,
}));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const COMMENT_ID = "c0000000-0000-4000-8000-000000000001";
const PARENT_ID = "c0000000-0000-4000-8000-000000000002";
const ACCOUNT_ID = "aaaaaaaa-0000-4000-8000-0000000000a1";
const ADAPTER_CONTEXT = { socialAccountId: ACCOUNT_ID };

function commentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: COMMENT_ID,
    social_account_id: ACCOUNT_ID,
    platform: "facebook",
    external_comment_id: "ext-comment-1",
    external_post_id: "ext-post-1",
    parent_comment_id: null,
    status: "new",
    is_hidden: false,
    ...overrides,
  };
}

function accountRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ACCOUNT_ID,
    platform: "facebook",
    external_account_id: "100000000000001",
    display_name: "Acme Page",
    status: "active",
    capabilities: {},
    ...overrides,
  };
}

function signIn(role: Role, tables: Record<string, FakeResult | FakeResult[]> = {}): FakeSupabase {
  const supabase = fakeSupabase({
    comments: { data: commentRow() },
    social_accounts: { data: accountRow() },
    ...tables,
  });
  mocks.auth.signedIn = true;
  mocks.auth.ctx = fakeContext(role, supabase.client);
  return supabase;
}

const reply = { workspaceSlug: "acme", commentId: COMMENT_ID, text: "Thank you!" };
const hide = { workspaceSlug: "acme", commentId: COMMENT_ID, hidden: true };
const remove = { workspaceSlug: "acme", commentId: COMMENT_ID };
const assign = { workspaceSlug: "acme", commentId: COMMENT_ID, assigneeId: TEST_IDS.otherUser };
const status = { workspaceSlug: "acme", commentIds: [COMMENT_ID], status: "read" };

const ACTIONS = [
  ["replyToCommentAction", replyToCommentAction, reply],
  ["hideCommentAction", hideCommentAction, hide],
  ["deleteCommentAction", deleteCommentAction, remove],
  ["assignCommentAction", assignCommentAction, assign],
  ["setCommentStatusAction", setCommentStatusAction, status],
] as const;

function expectNothingHappened(supabase?: FakeSupabase) {
  if (supabase) expect(supabase.from).not.toHaveBeenCalled();
  expect(mocks.getAdapterContext).not.toHaveBeenCalled();
  expect(mocks.adapter.replyToComment).not.toHaveBeenCalled();
  expect(mocks.adapter.setCommentHidden).not.toHaveBeenCalled();
  expect(mocks.adapter.deleteComment).not.toHaveBeenCalled();
  expect(mocks.recordCommentReply).not.toHaveBeenCalled();
  expect(mocks.recordCommentHidden).not.toHaveBeenCalled();
  expect(mocks.recordCommentDeleted).not.toHaveBeenCalled();
  expect(mocks.logActivity).not.toHaveBeenCalled();
  expect(mocks.refresh).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.logActivity.mockResolvedValue(true);
  mocks.notify.mockResolvedValue({ ok: true, recipients: 1 });
  mocks.getAdapter.mockReturnValue(mocks.adapter);
  mocks.getAdapterContext.mockResolvedValue(ADAPTER_CONTEXT);
  mocks.adapter.replyToComment.mockResolvedValue({ externalId: "ext-reply-1", url: null });
  mocks.adapter.setCommentHidden.mockResolvedValue(undefined);
  mocks.adapter.deleteComment.mockResolvedValue(undefined);
  mocks.recordCommentReply.mockResolvedValue({ id: "c0000000-0000-4000-8000-000000000009" });
  mocks.recordCommentHidden.mockResolvedValue(undefined);
  mocks.recordCommentDeleted.mockResolvedValue(undefined);
});

describe.each(ACTIONS)("%s: guards", (_name, action, validInput) => {
  it("refuses a signed-out caller", async () => {
    mocks.auth.signedIn = false;
    mocks.auth.ctx = null;

    const result = await action(validInput);

    expect(result).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    expectNothingHappened();
  });

  it("answers NOT_FOUND to a member of another workspace", async () => {
    const supabase = signIn("owner");

    const result = await action({ ...validInput, workspaceSlug: "globex" });

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expectNothingHappened(supabase);
  });

  it.each(["viewer", "contributor"] as const)("refuses a %s, who can read but not act", async (role) => {
    const supabase = signIn(role);

    const result = await action(validInput);

    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expectNothingHappened(supabase);
  });

  it.each([
    ["nothing", undefined],
    ["a string", "acme"],
    ["no workspace", { ...validInput, workspaceSlug: undefined }],
  ])("refuses %s before looking anything up", async (_label, input) => {
    const supabase = signIn("owner");

    const result = await action(input);

    expect(result.ok).toBe(false);
    expectNothingHappened(supabase);
  });
});

describe("invalid input", () => {
  it.each([
    ["an id that is not a UUID", replyToCommentAction, { ...reply, commentId: "42" }, "commentId"],
    ["a filter injection attempt", replyToCommentAction, { ...reply, commentId: "1,workspace_id.neq.x" }, "commentId"],
    ["an empty reply", replyToCommentAction, { ...reply, text: "   " }, "text"],
    ["a reply that is too long", replyToCommentAction, { ...reply, text: "x".repeat(2001) }, "text"],
    ["a reply that is not text", replyToCommentAction, { ...reply, text: { $ne: "" } }, "text"],
    ["a hidden flag that is not a boolean", hideCommentAction, { ...hide, hidden: "yes" }, "hidden"],
    ["a delete without an id", deleteCommentAction, { workspaceSlug: "acme" }, "commentId"],
    ["an assignee that is not a UUID", assignCommentAction, { ...assign, assigneeId: "me" }, "assigneeId"],
    ["a missing assignee", assignCommentAction, { workspaceSlug: "acme", commentId: COMMENT_ID }, "assigneeId"],
    ["a status that cannot be set by hand", setCommentStatusAction, { ...status, status: "deleted" }, "status"],
    ["the replied status", setCommentStatusAction, { ...status, status: "replied" }, "status"],
    ["no comments", setCommentStatusAction, { ...status, commentIds: [] }, "commentIds"],
    ["too many comments", setCommentStatusAction, { ...status, commentIds: Array.from({ length: 101 }, () => COMMENT_ID) }, "commentIds"],
  ] as const)("rejects %s", async (_label, action, input, field) => {
    const supabase = signIn("owner");

    const result = await action(input);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("VALIDATION");
      expect(result.error.fieldErrors?.[field]).toBeDefined();
    }
    expectNothingHappened(supabase);
  });
});

describe("replyToCommentAction", () => {
  it("sends the reply to the platform, then records it, audits it without the text and refreshes", async () => {
    const supabase = signIn("editor");

    const result = await replyToCommentAction({ ...reply, text: "  Thank you!  " });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toMatchObject({ direction: "outbound", body: "Thank you!", parentCommentId: COMMENT_ID });
    }

    // Looked up under RLS, by id AND by the workspace of the verified membership.
    const lookup = supabase.queriesFor("comments")[0];
    expect(lookup?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(lookup?.has("eq", "id", COMMENT_ID)).toBe(true);
    expect(supabase.queriesFor("social_accounts")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);

    expect(mocks.rateLimit).toHaveBeenCalledWith("engagementReply", TEST_IDS.user);
    expect(mocks.getAdapterContext).toHaveBeenCalledWith({ socialAccountId: ACCOUNT_ID, workspaceId: TEST_IDS.workspace });
    expect(mocks.adapter.replyToComment).toHaveBeenCalledWith(ADAPTER_CONTEXT, {
      externalCommentId: "ext-comment-1",
      externalPostId: "ext-post-1",
      text: "Thank you!",
    });

    // Recorded only after the platform accepted it.
    expect(mocks.adapter.replyToComment.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.recordCommentReply.mock.invocationCallOrder[0] ?? 0,
    );
    expect(mocks.recordCommentReply).toHaveBeenCalledWith(
      expect.objectContaining({
        account: expect.objectContaining({ id: ACCOUNT_ID, workspaceId: TEST_IDS.workspace, platform: "facebook" }),
        answeredCommentId: COMMENT_ID,
        threadExternalCommentId: "ext-comment-1",
        externalReplyId: "ext-reply-1",
        text: "Thank you!",
        userId: TEST_IDS.user,
      }),
    );

    expect(mocks.logActivity).toHaveBeenCalledTimes(1);
    const [, action, entity, metadata] = mocks.logActivity.mock.calls[0] ?? [];
    expect(action).toBe("comment.replied");
    expect(entity).toEqual({ type: "comment", id: COMMENT_ID });
    expect(metadata).toEqual({ platform: "facebook", socialAccountId: ACCOUNT_ID, length: 10 });
    expect(JSON.stringify(mocks.logActivity.mock.calls)).not.toContain("Thank you");
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("stores a reply to a reply under the top-level comment of the thread", async () => {
    signIn("admin", {
      comments: [
        { data: commentRow({ parent_comment_id: PARENT_ID }) },
        { data: { id: PARENT_ID, external_comment_id: "ext-parent" } },
      ],
    });

    const result = await replyToCommentAction(reply);

    expect(result.ok).toBe(true);
    // The platform is told which comment is answered; the thread keeps two levels.
    expect(mocks.adapter.replyToComment.mock.calls[0]?.[1]).toMatchObject({ externalCommentId: "ext-comment-1" });
    expect(mocks.recordCommentReply.mock.calls[0]?.[0]).toMatchObject({
      answeredCommentId: COMMENT_ID,
      threadExternalCommentId: "ext-parent",
    });
  });

  it("is refused when the caller has sent too many replies", async () => {
    const supabase = signIn("editor");
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 17 });

    const result = await replyToCommentAction(reply);

    expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 17 } });
    expectNothingHappened(supabase);
  });

  it("answers NOT_FOUND for a comment that is not in this workspace", async () => {
    signIn("editor", { comments: { data: null } });

    const result = await replyToCommentAction(reply);

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(mocks.adapter.replyToComment).not.toHaveBeenCalled();
  });

  it("refuses to answer a deleted comment", async () => {
    signIn("editor", { comments: { data: commentRow({ status: "deleted" }) } });

    const result = await replyToCommentAction(reply);

    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(mocks.adapter.replyToComment).not.toHaveBeenCalled();
  });

  it("answers NOT_SUPPORTED, with the reason, when the account lacks the comment permission", async () => {
    signIn("editor", { social_accounts: { data: accountRow({ platform: "linkedin", capabilities: { comments: false } }) } });

    const result = await replyToCommentAction(reply);

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    if (!result.ok) expect(result.error.message).toContain("Reconnect it and accept the comment permissions");
    expect(mocks.getAdapterContext).not.toHaveBeenCalled();
    expect(mocks.adapter.replyToComment).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("answers NOT_SUPPORTED for a platform without comments in its API", async () => {
    signIn("editor", { social_accounts: { data: accountRow({ platform: "pinterest" }) } });

    const result = await replyToCommentAction(reply);

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    expect(mocks.adapter.replyToComment).not.toHaveBeenCalled();
  });

  it.each([
    ["auth", "Reconnect the account on the Accounts page", "facebook", "Facebook"],
    ["rate_limit", "is limiting requests", "instagram", "Instagram"],
    ["quota", "daily YouTube API quota", "youtube", "YouTube"],
    ["network", "did not answer. Nothing was posted", "linkedin", "LinkedIn"],
    ["validation", "did not accept this reply", "facebook", "Facebook"],
  ] as const)(
    "turns a %s failure into a plain message that names the platform, and records nothing",
    async (category, fragment, platform, name) => {
      signIn("editor", { social_accounts: { data: accountRow({ platform }) } });
      mocks.adapter.replyToComment.mockRejectedValue(
        new SocialApiError({ category, platform, message: "(#200) Permissions error access_token=SECRET", code: "200" }),
      );

      const result = await replyToCommentAction(reply);

      expect(result).toMatchObject({ ok: false, error: { code: "PLATFORM_ERROR" } });
      if (!result.ok) {
        expect(result.error.message).toContain(fragment);
        expect(result.error.message).toContain(name);
        // The platform's own text never reaches the person.
        expect(result.error.message).not.toContain("#200");
        expect(result.error.message).not.toContain("SECRET");
      }
      expect(mocks.recordCommentReply).not.toHaveBeenCalled();
      expect(mocks.logActivity).not.toHaveBeenCalled();
      expect(mocks.refresh).not.toHaveBeenCalled();
    },
  );

  it("says that the reply may exist when the platform never confirmed it", async () => {
    signIn("editor");
    mocks.adapter.replyToComment.mockRejectedValue(
      new SocialApiError({ category: "network", platform: "facebook", message: "timeout", outcomeUnknown: true }),
    );

    const result = await replyToCommentAction(reply);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain("may or may not have been posted");
    expect(mocks.recordCommentReply).not.toHaveBeenCalled();
  });

  it("stops before sending when the account must be reconnected", async () => {
    signIn("editor");
    mocks.getAdapterContext.mockRejectedValue(
      new SocialApiError({ category: "auth", platform: "facebook", code: "account_needs_reauth", message: "reconnect" }),
    );

    const result = await replyToCommentAction(reply);

    expect(result).toMatchObject({ ok: false, error: { code: "PLATFORM_ERROR" } });
    expect(mocks.adapter.replyToComment).not.toHaveBeenCalled();
  });

  it("still audits, and tells the person not to resend, when the sent reply could not be stored", async () => {
    signIn("editor");
    mocks.recordCommentReply.mockRejectedValue(new Error("db down"));

    const result = await replyToCommentAction(reply);

    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    if (!result.ok) {
      expect(result.error.message).toContain("was posted on Facebook");
      expect(result.error.message).toContain("Do not send it again");
    }
    expect(mocks.logActivity).toHaveBeenCalledTimes(1);
  });
});

describe("hideCommentAction", () => {
  it("hides the comment on the platform, then records and audits it", async () => {
    signIn("editor");

    const result = await hideCommentAction(hide);

    expect(result).toEqual({ ok: true, data: undefined });
    expect(mocks.adapter.setCommentHidden).toHaveBeenCalledWith(ADAPTER_CONTEXT, "ext-comment-1", true);
    expect(mocks.recordCommentHidden).toHaveBeenCalledWith(
      { workspaceId: TEST_IDS.workspace, commentId: COMMENT_ID },
      true,
    );
    expect(mocks.logActivity.mock.calls[0]?.[1]).toBe("comment.hidden");
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("shows a hidden comment again and audits that too", async () => {
    signIn("owner", { comments: { data: commentRow({ is_hidden: true }) } });

    await hideCommentAction({ ...hide, hidden: false });

    expect(mocks.adapter.setCommentHidden).toHaveBeenCalledWith(ADAPTER_CONTEXT, "ext-comment-1", false);
    expect(mocks.logActivity.mock.calls[0]?.[1]).toBe("comment.unhidden");
  });

  it("answers NOT_SUPPORTED on LinkedIn, which has no hide endpoint, without calling it", async () => {
    signIn("editor", { social_accounts: { data: accountRow({ platform: "linkedin" }) } });

    const result = await hideCommentAction(hide);

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    if (!result.ok) expect(result.error.message).toContain("LinkedIn has no way to hide a comment");
    expect(mocks.getAdapterContext).not.toHaveBeenCalled();
    expect(mocks.adapter.setCommentHidden).not.toHaveBeenCalled();
    expect(mocks.recordCommentHidden).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("records nothing when the platform refuses", async () => {
    signIn("editor");
    mocks.adapter.setCommentHidden.mockRejectedValue(
      new SocialApiError({ category: "platform", platform: "facebook", message: "500" }),
    );

    const result = await hideCommentAction(hide);

    expect(result).toMatchObject({ ok: false, error: { code: "PLATFORM_ERROR" } });
    expect(mocks.recordCommentHidden).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("deleteCommentAction", () => {
  it("deletes the comment on the platform, then records and audits it", async () => {
    signIn("admin");

    const result = await deleteCommentAction(remove);

    expect(result).toEqual({ ok: true, data: undefined });
    expect(mocks.adapter.deleteComment).toHaveBeenCalledWith(ADAPTER_CONTEXT, "ext-comment-1");
    expect(mocks.recordCommentDeleted).toHaveBeenCalledWith({ workspaceId: TEST_IDS.workspace, commentId: COMMENT_ID });
    expect(mocks.logActivity.mock.calls[0]?.[1]).toBe("comment.deleted");
  });

  it("does nothing, successfully, for a comment that is already deleted", async () => {
    signIn("admin", { comments: { data: commentRow({ status: "deleted" }) } });

    const result = await deleteCommentAction(remove);

    expect(result).toEqual({ ok: true, data: undefined });
    expect(mocks.adapter.deleteComment).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("answers NOT_SUPPORTED when the account cannot manage comments", async () => {
    signIn("admin", { social_accounts: { data: accountRow({ capabilities: { comments: { delete: false } } }) } });

    const result = await deleteCommentAction(remove);

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    expect(mocks.adapter.deleteComment).not.toHaveBeenCalled();
  });

  it("keeps the comment when the platform refuses", async () => {
    signIn("admin");
    mocks.adapter.deleteComment.mockRejectedValue(
      new SocialApiError({ category: "rate_limit", platform: "facebook", message: "slow down", retryAfterSeconds: 60 }),
    );

    const result = await deleteCommentAction(remove);

    expect(result).toMatchObject({ ok: false, error: { code: "PLATFORM_ERROR", retryAfterSeconds: 60 } });
    expect(mocks.recordCommentDeleted).not.toHaveBeenCalled();
  });
});

describe("triage rate limit", () => {
  it("stops assigning and status changes, with their own rule, before any write", async () => {
    const supabase = signIn("editor", {});
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 20 });

    for (const result of [await assignCommentAction(assign), await setCommentStatusAction({ ...status, status: "read" })]) {
      expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 20 } });
    }
    expect(mocks.rateLimit).toHaveBeenCalledWith("engagementTriage", TEST_IDS.user);
    expect(mocks.rateLimit).not.toHaveBeenCalledWith("engagementReply", expect.anything());
    expect(supabase.from).not.toHaveBeenCalled();
  });
});

describe("assignCommentAction", () => {
  it("assigns to an active member who can reply, inside the workspace, and notifies them", async () => {
    const supabase = signIn("editor", {
      workspace_members: { data: { role: "editor" } },
      comments: { data: [{ id: COMMENT_ID }] },
    });

    const result = await assignCommentAction(assign);

    expect(result).toEqual({ ok: true, data: undefined });
    const member = supabase.queriesFor("workspace_members")[0];
    expect(member?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(member?.has("eq", "user_id", TEST_IDS.otherUser)).toBe(true);
    expect(member?.has("eq", "status", "active")).toBe(true);

    const update = supabase.queriesFor("comments")[0];
    expect(update?.argsOf("update")).toEqual([{ assigned_to: TEST_IDS.otherUser }]);
    expect(update?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(update?.has("eq", "id", COMMENT_ID)).toBe(true);

    expect(mocks.notify).toHaveBeenCalledWith(
      [TEST_IDS.otherUser],
      expect.objectContaining({ workspaceId: TEST_IDS.workspace, type: "comment.assigned" }),
    );
    // Nothing is sent to the platform.
    expect(mocks.getAdapterContext).not.toHaveBeenCalled();
  });

  it.each([
    ["someone who is not a member", null],
    ["a viewer, who cannot reply", { role: "viewer" }],
  ])("refuses %s", async (_label, member) => {
    const supabase = signIn("editor", { workspace_members: { data: member } });

    const result = await assignCommentAction(assign);

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.queriesFor("comments")).toHaveLength(0);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("clears the assignment without looking up a member or notifying anyone", async () => {
    const supabase = signIn("editor", { comments: { data: [{ id: COMMENT_ID }] } });

    const result = await assignCommentAction({ ...assign, assigneeId: null });

    expect(result.ok).toBe(true);
    expect(supabase.queriesFor("workspace_members")).toHaveLength(0);
    expect(supabase.queriesFor("comments")[0]?.argsOf("update")).toEqual([{ assigned_to: null }]);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND when no comment of this workspace was changed", async () => {
    signIn("editor", { workspace_members: { data: { role: "admin" } }, comments: { data: [] } });

    expect(await assignCommentAction(assign)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});

describe("setCommentStatusAction", () => {
  it.each([
    ["read", ["new", "archived"]],
    ["new", ["read"]],
    ["archived", ["new", "read", "replied"]],
  ] as const)("sets %s only on comments in a status it may replace", async (next, sources) => {
    const supabase = signIn("editor", { comments: { data: null } });

    const result = await setCommentStatusAction({ ...status, status: next });

    expect(result).toEqual({ ok: true, data: undefined });
    const update = supabase.queriesFor("comments")[0];
    expect(update?.argsOf("update")).toEqual([{ status: next }]);
    expect(update?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(update?.has("in", "id", [COMMENT_ID])).toBe(true);
    // Deleted comments are never brought back.
    expect(update?.has("in", "status", [...sources])).toBe(true);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("answers INTERNAL without details when the database refuses", async () => {
    signIn("editor", { comments: { error: { message: "permission denied for table comments", code: "42501" } } });

    const result = await setCommentStatusAction(status);

    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    if (!result.ok) expect(result.error.message).not.toContain("permission denied");
  });
});
