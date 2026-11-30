// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeAction: vi.fn(),
  requireWorkspace: vi.fn(),
  logActivity: vi.fn(),
  notify: vi.fn(),
  rateLimit: vi.fn(),
  revalidatePath: vi.fn(),
  getAdapter: vi.fn(),
  listWorkspaceMembers: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/dal/workspace", () => ({
  authorizeAction: mocks.authorizeAction,
  requireWorkspace: mocks.requireWorkspace,
}));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/notifications/notify", () => ({ notify: mocks.notify }));
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("@/features/billing/limits", () => ({ getLimitUsage: vi.fn(), assertWithinLimit: vi.fn() }));
vi.mock("@/features/team/queries", () => ({ listWorkspaceMembers: mocks.listWorkspaceMembers }));
vi.mock("@/lib/social/registry", () => ({ getAdapter: mocks.getAdapter, isPlatformAvailable: () => true }));

import {
  authorizeWith,
  fakeContext,
  fakeSupabase,
  TEST_IDS,
  type AuthState,
  type FakeResult,
  type FakeSupabase,
} from "@/features/workspaces/test-support";
import type { Role } from "@/lib/dal/permissions";
import type { PublishInput, ValidationIssue } from "@/lib/social/types";

import {
  approvePostAction,
  createPostAction,
  deletePostAction,
  duplicatePostAction,
  rejectPostAction,
  submitForApprovalAction,
  updatePostAction,
  validatePostAction,
} from "./actions";

const POST = "dddddddd-0000-4000-8000-000000000101";
const NEW_POST = "dddddddd-0000-4000-8000-000000000999";
const FB = "aaaaaaaa-0000-4000-8000-0000000000a1";
const LI = "aaaaaaaa-0000-4000-8000-0000000000a2";
const ASSET = "cccccccc-0000-4000-8000-000000000009";
const VARIANT_FB = "eeeeeeee-0000-4000-8000-000000000201";
const VARIANT_LI = "eeeeeeee-0000-4000-8000-000000000202";
const UPDATED_AT = "2026-11-30T10:00:00.000000+00:00";
const SAVED_AT = "2026-11-30T10:05:00.000000+00:00";

const state: AuthState = { signedIn: true, ctx: null };

function actAs(role: Role, supabase: FakeSupabase) {
  state.signedIn = true;
  state.ctx = fakeContext(role, supabase.client);
}

function signOut() {
  state.signedIn = false;
  state.ctx = null;
}

const account = (id: string, platform: string, status = "active") => ({
  id,
  platform,
  display_name: `Acme ${platform}`,
  username: "acme",
  avatar_url: null,
  status,
});
const accounts = (...rows: Array<ReturnType<typeof account>>): FakeResult => ({ data: rows });

/** A row of `posts` as `loadPostRow` selects it. */
function postRow(overrides: Record<string, unknown> = {}): FakeResult {
  return {
    data: { id: POST, author_id: TEST_IDS.user, status: "draft", title: "Launch", updated_at: UPDATED_AT, ...overrides },
  };
}

/** A row of `posts` as `fetchPost` selects it. */
function fullPostRow(overrides: Record<string, unknown> = {}): FakeResult {
  return {
    data: {
      id: POST,
      author_id: TEST_IDS.user,
      title: "Launch",
      content: "Shared text",
      link_url: null,
      status: "draft",
      scheduled_at: null,
      timezone: null,
      source: "manual",
      campaign_label: null,
      approved_by: null,
      approved_at: null,
      rejection_reason: null,
      rejected_by: null,
      rejected_at: null,
      published_at: null,
      created_at: UPDATED_AT,
      updated_at: UPDATED_AT,
      ...overrides,
    },
  };
}

const variantRow = (id: string, accountId: string, platform: string, overrides: Record<string, unknown> = {}) => ({
  id,
  social_account_id: accountId,
  platform,
  content: null,
  platform_options: {},
  status: "pending",
  external_post_url: null,
  published_at: null,
  error_code: null,
  error_message: null,
  created_at: UPDATED_AT,
  ...overrides,
});

const assetRow = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  workspace_id: TEST_IDS.workspace,
  uploaded_by: TEST_IDS.user,
  bucket: "media",
  storage_path: `${TEST_IDS.workspace}/${id}/photo.jpg`,
  file_name: "photo.jpg",
  mime_type: "image/jpeg",
  kind: "image",
  size_bytes: 1024,
  width: 1080,
  height: 1080,
  duration_ms: null,
  alt_text: null,
  folder: "/",
  tags: [],
  status: "ready",
  created_at: UPDATED_AT,
  ...overrides,
});

/** Issues each fake adapter returns, by platform. Reset before every test. */
let adapterIssues: Partial<Record<string, ValidationIssue[]>> = {};
let adapterInputs: Array<{ platform: string; input: PublishInput }> = [];

beforeEach(() => {
  vi.clearAllMocks();
  state.signedIn = true;
  state.ctx = null;
  adapterIssues = {};
  adapterInputs = [];
  mocks.authorizeAction.mockImplementation(authorizeWith(state));
  mocks.logActivity.mockResolvedValue(true);
  mocks.notify.mockResolvedValue({ ok: true, recipients: 1 });
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.listWorkspaceMembers.mockResolvedValue([]);
  mocks.getAdapter.mockImplementation((platform: string) => ({
    validatePost(input: PublishInput) {
      adapterInputs.push({ platform, input });
      return adapterIssues[platform] ?? [];
    },
  }));
});

/** The three checks every write action shares. */
function sharedChecks<I extends { workspaceSlug: string }>(
  name: string,
  action: (input: I) => Promise<{ ok: boolean; error?: { code: string } }>,
  valid: I,
  invalid: I,
  options: { forbidden: Role[] },
) {
  describe(`${name}: access`, () => {
    it("refuses a signed-out caller before anything else", async () => {
      signOut();
      expect(await action(valid)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
      expect(mocks.rateLimit).not.toHaveBeenCalled();
    });

    it("answers NOT_FOUND for a workspace the caller is not a member of", async () => {
      const supabase = fakeSupabase();
      actAs("owner", supabase);
      expect(await action({ ...valid, workspaceSlug: "globex" })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      expect(supabase.from).not.toHaveBeenCalled();
    });

    it.each(options.forbidden)("refuses the %s role", async (role) => {
      const supabase = fakeSupabase();
      actAs(role, supabase);
      expect(await action(valid)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
      expect(supabase.from).not.toHaveBeenCalled();
      expect(supabase.rpc).not.toHaveBeenCalled();
    });

    it("refuses invalid input without touching the database", async () => {
      const supabase = fakeSupabase();
      actAs("owner", supabase);
      expect(await action(invalid)).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
      expect(supabase.from).not.toHaveBeenCalled();
      expect(supabase.rpc).not.toHaveBeenCalled();
    });
  });
}

const byId = { workspaceSlug: "acme", postId: POST };
/** The version the reviewer saw, as the post page sends it. */
const VERSION = "2026-11-30T10:00:00.123456+00:00";
const reviewed = { ...byId, expectedUpdatedAt: VERSION };
const badId = { workspaceSlug: "acme", postId: "101" };

sharedChecks("createPostAction", createPostAction, { workspaceSlug: "acme", content: "Hi" }, { workspaceSlug: "acme", linkUrl: "javascript:alert(1)" }, { forbidden: ["viewer"] });
sharedChecks("updatePostAction", updatePostAction, { ...byId, content: "Hi" }, { ...badId, content: "Hi" }, { forbidden: ["viewer"] });
sharedChecks("deletePostAction", deletePostAction, byId, badId, { forbidden: ["viewer"] });
sharedChecks("duplicatePostAction", duplicatePostAction, byId, badId, { forbidden: ["viewer"] });
sharedChecks("submitForApprovalAction", submitForApprovalAction, byId, badId, { forbidden: ["viewer"] });
sharedChecks("approvePostAction", approvePostAction, reviewed, { ...badId, expectedUpdatedAt: VERSION }, { forbidden: ["viewer", "contributor"] });
sharedChecks("rejectPostAction", rejectPostAction, { ...reviewed, reason: "Shorten it." }, { ...reviewed, reason: "  " }, { forbidden: ["viewer", "contributor"] });
sharedChecks("validatePostAction", validatePostAction, { workspaceSlug: "acme", content: "Hi" }, { workspaceSlug: "acme", variants: [{ accountId: "x" }] }, { forbidden: ["viewer"] });

describe("rate limit", () => {
  it("stops every write when the limit is reached", async () => {
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 30 });
    const supabase = fakeSupabase();
    actAs("owner", supabase);
    for (const result of [
      await createPostAction({ workspaceSlug: "acme" }),
      await updatePostAction(byId),
      await deletePostAction(byId),
      await duplicatePostAction(byId),
      await submitForApprovalAction(byId),
      await approvePostAction(reviewed),
      await rejectPostAction({ ...reviewed, reason: "x" }),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 30 } });
    }
    expect(mocks.rateLimit).toHaveBeenCalledWith("postWrite", TEST_IDS.user);
    expect(supabase.from).not.toHaveBeenCalled();
  });
});

describe("createPostAction", () => {
  const input = {
    workspaceSlug: "acme",
    title: "Launch",
    content: "Shared text",
    linkUrl: "https://example.test/launch",
    variants: [
      { accountId: FB, content: null, platformOptions: { format: "reel", injected: "x" } },
      { accountId: LI, content: "For LinkedIn", platformOptions: { articleTitle: "Launch day" } },
    ],
    media: [
      { assetId: ASSET, altText: "A cat" },
      { assetId: "cccccccc-0000-4000-8000-00000000000a", position: 7 },
    ],
  };

  it("creates the post, variants and media in one database call, as a contributor", async () => {
    const supabase = fakeSupabase(
      { social_accounts: accounts(account(FB, "facebook"), account(LI, "linkedin")) },
      { create_post_with_variants: { data: NEW_POST } },
    );
    actAs("contributor", supabase);

    expect(await createPostAction(input)).toEqual({ ok: true, data: { postId: NEW_POST } });
    expect(supabase.rpc).toHaveBeenCalledWith("create_post_with_variants", {
      p_workspace_id: TEST_IDS.workspace,
      p_payload: {
        title: "Launch",
        content: "Shared text",
        link_url: "https://example.test/launch",
        campaign_label: null,
        source: "manual",
        ai_generation_id: null,
        variants: [
          // Only keys of the platform's option schema are stored.
          { social_account_id: FB, content: null, platform_options: { format: "reel" } },
          { social_account_id: LI, content: "For LinkedIn", platform_options: { articleTitle: "Launch day" } },
        ],
        media: [
          { media_asset_id: ASSET, position: 0, alt_text: "A cat", variant_social_account_id: null },
          // Positions follow the order of the list; a position from the browser is ignored.
          { media_asset_id: "cccccccc-0000-4000-8000-00000000000a", position: 1, alt_text: null, variant_social_account_id: null },
        ],
      },
    });
    expect(supabase.queriesFor("social_accounts")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.anything(),
      "post.created",
      { type: "post", id: NEW_POST },
      expect.objectContaining({ accounts: 2, media: 2 }),
    );
  });

  it("refuses an account that is not in the workspace without calling the database function", async () => {
    const supabase = fakeSupabase({ social_accounts: accounts(account(FB, "facebook")) });
    actAs("editor", supabase);
    expect(await createPostAction(input)).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("turns a database refusal into a message and writes no audit entry", async () => {
    const supabase = fakeSupabase(
      { social_accounts: accounts(account(FB, "facebook"), account(LI, "linkedin")) },
      { create_post_with_variants: { error: { message: "VALIDATION", details: "media_asset_unknown" } } },
    );
    actAs("editor", supabase);
    const result = await createPostAction(input);
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) expect(result.error.message).toContain("attached files does not exist");
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("updatePostAction", () => {
  const input = {
    ...byId,
    title: "Launch",
    content: "New text",
    expectedUpdatedAt: UPDATED_AT,
    variants: [
      { accountId: FB, content: "For Facebook" },
      { accountId: LI, content: null },
    ],
    media: [{ assetId: ASSET, altText: "A cat" }],
  };

  it("answers NOT_FOUND for a post of another workspace", async () => {
    const supabase = fakeSupabase({ posts: { data: null } });
    actAs("owner", supabase);
    expect(await updatePostAction(input)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    const lookup = supabase.queriesFor("posts")[0];
    expect(lookup?.has("eq", "id", POST)).toBe(true);
    expect(lookup?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(lookup?.has("is", "deleted_at", null)).toBe(true);
  });

  it("does not let a contributor edit another user's draft", async () => {
    const supabase = fakeSupabase({ posts: postRow({ author_id: TEST_IDS.otherUser }) });
    actAs("contributor", supabase);
    const result = await updatePostAction(input);
    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    if (!result.ok) expect(result.error.message).toContain("only the posts you wrote");
    expect(supabase.queriesFor("posts")).toHaveLength(1);
  });

  it("does not let a contributor edit their own post once it is approved", async () => {
    const supabase = fakeSupabase({ posts: postRow({ status: "approved" }) });
    actAs("contributor", supabase);
    expect(await updatePostAction(input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(supabase.queriesFor("posts")).toHaveLength(1);
  });

  it.each(["publishing", "published", "partially_published", "failed", "cancelled"])(
    "refuses to edit a %s post, even for the owner",
    async (status) => {
      const supabase = fakeSupabase({ posts: postRow({ status }) });
      actAs("owner", supabase);
      expect(await updatePostAction(input)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
      expect(supabase.queriesFor("posts")).toHaveLength(1);
    },
  );

  it("refuses to overwrite a newer version", async () => {
    const supabase = fakeSupabase({ posts: postRow({ updated_at: "2026-11-30T11:00:00.000000+00:00" }) });
    actAs("editor", supabase);
    expect(await updatePostAction(input)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(supabase.queriesFor("posts")).toHaveLength(1);
  });

  it("saves the post, its variants and its media in one database call", async () => {
    const supabase = fakeSupabase(
      { posts: postRow(), social_accounts: accounts(account(FB, "facebook"), account(LI, "linkedin")) },
      { update_post_with_variants: { data: SAVED_AT } },
    );
    actAs("editor", supabase);

    expect(
      await updatePostAction({
        ...input,
        variants: [
          { accountId: FB, content: "For Facebook", platformOptions: { format: "reel", injected: "x" } },
          { accountId: LI, content: null },
        ],
      }),
    ).toEqual({ ok: true, data: { postId: POST, status: "draft", updatedAt: SAVED_AT } });

    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).toHaveBeenCalledWith("update_post_with_variants", {
      // The id of the row that was read with the caller's workspace.
      p_post_id: POST,
      // The version check is done by the database, on the row it has locked.
      p_expected_updated_at: UPDATED_AT,
      p_payload: {
        title: "Launch",
        content: "New text",
        link_url: null,
        campaign_label: null,
        source: "manual",
        ai_generation_id: null,
        variants: [
          // Only keys of the platform's option schema are stored.
          { social_account_id: FB, content: "For Facebook", platform_options: { format: "reel" } },
          { social_account_id: LI, content: null, platform_options: {} },
        ],
        media: [{ media_asset_id: ASSET, position: 0, alt_text: "A cat", variant_social_account_id: null }],
      },
    });

    // Nothing is written table by table any more: one read of the post, one of the accounts.
    expect(supabase.queriesFor("posts")).toHaveLength(1);
    expect(supabase.from).not.toHaveBeenCalledWith("post_variants");
    expect(supabase.from).not.toHaveBeenCalledWith("post_media");
    expect(supabase.queriesFor("social_accounts")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);

    expect(mocks.logActivity).toHaveBeenCalledWith(expect.anything(), "post.edited", { type: "post", id: POST }, expect.anything());
    expect(mocks.revalidatePath).toHaveBeenCalled();
  });

  it("sends no version token when the editor did not pass one", async () => {
    const supabase = fakeSupabase(
      { posts: postRow(), social_accounts: accounts() },
      { update_post_with_variants: { data: SAVED_AT } },
    );
    actAs("editor", supabase);

    expect(await updatePostAction({ ...byId, content: "No token" })).toMatchObject({ ok: true });
    expect(supabase.rpc.mock.calls[0]?.[1]).not.toHaveProperty("p_expected_updated_at");
  });

  it("answers CONFLICT when the row changed between the read and the write", async () => {
    const supabase = fakeSupabase(
      { posts: postRow(), social_accounts: accounts(account(FB, "facebook"), account(LI, "linkedin")) },
      { update_post_with_variants: { error: { message: "CONFLICT", details: "stale_version", code: "SF409" } } },
    );
    actAs("editor", supabase);
    const result = await updatePostAction(input);
    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    if (!result.ok) expect(result.error.message).toContain("changed somewhere else");
    expect(mocks.logActivity).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    ["FORBIDDEN", "not_post_author", "FORBIDDEN", "only the posts you wrote"],
    ["FORBIDDEN", "post_locked_for_role", "FORBIDDEN", "approved"],
    ["CONFLICT", "post_not_editable", "CONFLICT", "can no longer be edited"],
    ["CONFLICT", "scheduled_accounts_locked", "CONFLICT", "Cancel the schedule first"],
    ["VALIDATION", "variant_account_unknown", "VALIDATION", "not connected to this workspace"],
    ["VALIDATION", "media_asset_unknown", "VALIDATION", "attached files does not exist"],
    ["NOT_FOUND", "post_not_found", "NOT_FOUND", "does not exist"],
  ])("turns the database refusal %s / %s into %s with a message", async (message, details, code, text) => {
    const supabase = fakeSupabase(
      { posts: postRow(), social_accounts: accounts(account(FB, "facebook"), account(LI, "linkedin")) },
      { update_post_with_variants: { error: { message, details } } },
    );
    actAs("editor", supabase);
    const result = await updatePostAction(input);
    expect(result).toMatchObject({ ok: false, error: { code } });
    if (!result.ok) expect(result.error.message).toContain(text);
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("answers INTERNAL, without the database text, for an unexpected failure", async () => {
    const supabase = fakeSupabase(
      { posts: postRow(), social_accounts: accounts(account(FB, "facebook"), account(LI, "linkedin")) },
      { update_post_with_variants: [{ error: { message: "connection reset by peer", code: "08006" } }, { data: null }] },
    );
    actAs("editor", supabase);

    const failed = await updatePostAction(input);
    expect(failed).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    if (!failed.ok) expect(failed.error.message).not.toContain("connection reset");
    // A call that returns no version is not reported as saved either.
    expect(await updatePostAction(input)).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("refuses an account that is not in the workspace without calling the database function", async () => {
    const supabase = fakeSupabase({ posts: postRow(), social_accounts: accounts(account(FB, "facebook")) });
    actAs("editor", supabase);
    expect(await updatePostAction(input)).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("writes one audit entry per typing session of an autosave, and does not revalidate", async () => {
    vi.useFakeTimers();
    try {
      const tables = () => ({ posts: postRow(), social_accounts: accounts() });
      const saved = { update_post_with_variants: { data: SAVED_AT } };
      const autosave = { ...byId, content: "typing", autosave: true };

      // Two minutes after the last change: part of the same session.
      vi.setSystemTime(new Date("2026-11-30T10:02:00Z"));
      actAs("contributor", fakeSupabase(tables(), saved));
      expect(await updatePostAction(autosave)).toMatchObject({ ok: true });
      expect(mocks.logActivity).not.toHaveBeenCalled();
      expect(mocks.revalidatePath).not.toHaveBeenCalled();

      // The same call an hour later starts a new session and is logged.
      vi.setSystemTime(new Date("2026-11-30T11:00:00Z"));
      actAs("contributor", fakeSupabase(tables(), saved));
      expect(await updatePostAction(autosave)).toMatchObject({ ok: true });
      expect(mocks.logActivity).toHaveBeenCalledTimes(1);

      // A save the user asked for is always logged.
      mocks.logActivity.mockClear();
      vi.setSystemTime(new Date("2026-11-30T10:02:00Z"));
      actAs("contributor", fakeSupabase(tables(), saved));
      expect(await updatePostAction({ ...autosave, autosave: false })).toMatchObject({ ok: true });
      expect(mocks.logActivity).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the accounts of a scheduled post fixed", async () => {
    const supabase = fakeSupabase({
      posts: postRow({ status: "scheduled" }),
      social_accounts: accounts(account(FB, "facebook"), account(LI, "linkedin")),
      post_variants: { data: [{ social_account_id: FB }] },
    });
    actAs("editor", supabase);
    const result = await updatePostAction(input);
    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    if (!result.ok) expect(result.error.message).toContain("Cancel the schedule first");
    expect(supabase.queriesFor("posts")).toHaveLength(1);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("saves a scheduled post that keeps its accounts and stays valid", async () => {
    const supabase = fakeSupabase(
      {
        posts: postRow({ status: "scheduled" }),
        social_accounts: accounts(account(FB, "facebook")),
        post_variants: { data: [{ social_account_id: FB }] },
        media_assets: { data: [] },
      },
      { update_post_with_variants: { data: SAVED_AT } },
    );
    actAs("editor", supabase);

    expect(await updatePostAction({ ...input, variants: [{ accountId: FB }], media: [] })).toEqual({
      ok: true,
      data: { postId: POST, status: "scheduled", updatedAt: SAVED_AT },
    });
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
  });

  it("re-validates a scheduled post and refuses a change that breaks a platform rule", async () => {
    adapterIssues = { facebook: [{ code: "text_too_long", field: "text", message: "Too long.", severity: "error" }] };
    const supabase = fakeSupabase({
      posts: postRow({ status: "scheduled" }),
      social_accounts: accounts(account(FB, "facebook")),
      post_variants: { data: [{ social_account_id: FB }] },
      media_assets: { data: [] },
    });
    actAs("editor", supabase);
    const result = await updatePostAction({ ...input, variants: [{ accountId: FB }], media: [] });
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) expect(result.error.message).toContain("Facebook");
    // Nothing was written.
    expect(supabase.queriesFor("posts")).toHaveLength(1);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});

describe("deletePostAction", () => {
  it("does not let a contributor delete someone else's draft or their own pending post", async () => {
    const others = fakeSupabase({ posts: postRow({ author_id: TEST_IDS.otherUser }) });
    actAs("contributor", others);
    expect(await deletePostAction(byId)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(others.queriesFor("posts")).toHaveLength(1);

    const pending = fakeSupabase({ posts: postRow({ status: "pending_approval" }) });
    actAs("contributor", pending);
    expect(await deletePostAction(byId)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(pending.queriesFor("posts")).toHaveLength(1);
  });

  it("refuses while the post is being published", async () => {
    const supabase = fakeSupabase({ posts: postRow({ status: "publishing" }) });
    actAs("owner", supabase);
    expect(await deletePostAction(byId)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(supabase.queriesFor("posts")).toHaveLength(1);
  });

  it("soft-deletes a draft inside the workspace and writes an audit entry", async () => {
    const supabase = fakeSupabase({ posts: [postRow(), { data: { id: POST } }] });
    actAs("contributor", supabase);

    expect(await deletePostAction(byId)).toEqual({ ok: true, data: undefined });
    const update = supabase.queriesFor("posts")[1];
    expect(update?.argsOf("update")?.[0]).toEqual({ deleted_at: expect.any(String) });
    expect(update?.argsOf("delete")).toBeUndefined();
    expect(update?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.anything(),
      "post.deleted",
      { type: "post", id: POST },
      expect.objectContaining({ status: "draft" }),
    );
  });

  it("cancels the pending jobs of a scheduled post first", async () => {
    const supabase = fakeSupabase(
      { posts: [postRow({ status: "scheduled", author_id: TEST_IDS.otherUser }), { data: { id: POST } }] },
      { cancel_scheduled_post: {} },
    );
    actAs("editor", supabase);
    expect(await deletePostAction(byId)).toMatchObject({ ok: true });
    expect(supabase.rpc).toHaveBeenCalledWith("cancel_scheduled_post", { p_post_id: POST });
  });

  it("keeps a scheduled post whose job is already running", async () => {
    const supabase = fakeSupabase(
      { posts: postRow({ status: "scheduled" }) },
      { cancel_scheduled_post: { error: { message: "CONFLICT", details: "job_processing" } } },
    );
    actAs("owner", supabase);
    expect(await deletePostAction(byId)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(supabase.queriesFor("posts")).toHaveLength(1);
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("duplicatePostAction", () => {
  it("answers NOT_FOUND for a post of another workspace", async () => {
    const supabase = fakeSupabase({ posts: { data: null } });
    actAs("editor", supabase);
    expect(await duplicatePostAction(byId)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("copies text, variants and media into a new draft and leaves out disconnected accounts", async () => {
    const supabase = fakeSupabase(
      {
        posts: fullPostRow({ status: "published", author_id: TEST_IDS.otherUser }),
        post_variants: {
          data: [
            variantRow(VARIANT_FB, FB, "facebook", { content: "For Facebook", status: "published", platform_options: { format: "post" } }),
            variantRow(VARIANT_LI, LI, "linkedin", { status: "published" }),
          ],
        },
        post_media: { data: [{ id: "pm1", post_variant_id: null, media_asset_id: ASSET, position: 0, alt_text: "A cat" }] },
        social_accounts: accounts(account(FB, "facebook"), account(LI, "linkedin", "disconnected")),
        media_assets: { data: [assetRow(ASSET)] },
      },
      { create_post_with_variants: { data: NEW_POST } },
    );
    actAs("contributor", supabase);

    expect(await duplicatePostAction(byId)).toEqual({ ok: true, data: { postId: NEW_POST } });
    expect(supabase.rpc).toHaveBeenCalledWith("create_post_with_variants", {
      p_workspace_id: TEST_IDS.workspace,
      p_payload: expect.objectContaining({
        title: "Copy of Launch",
        content: "Shared text",
        source: "manual",
        variants: [{ social_account_id: FB, content: "For Facebook", platform_options: { format: "post" } }],
        media: [{ media_asset_id: ASSET, position: 0, alt_text: "A cat", variant_social_account_id: null }],
      }),
    });
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.anything(),
      "post.duplicated",
      { type: "post", id: NEW_POST },
      expect.objectContaining({ source_post_id: POST }),
    );
  });
});

describe("submitForApprovalAction", () => {
  /** Tables for a stored post with one Facebook variant. */
  const stored = (post: FakeResult, update: FakeResult = { data: { id: POST } }) => ({
    posts: [post, fullPostRow(), update],
    post_variants: { data: [variantRow(VARIANT_FB, FB, "facebook")] },
    post_media: { data: [] },
    social_accounts: accounts(account(FB, "facebook")),
    media_assets: { data: [] },
    workspace_members: {
      data: [{ user_id: TEST_IDS.user }, { user_id: TEST_IDS.otherUser }, { user_id: "a0000000-0000-4000-8000-000000000003" }],
    },
  });

  it("does not let a contributor submit someone else's draft", async () => {
    const supabase = fakeSupabase({ posts: postRow({ author_id: TEST_IDS.otherUser }) });
    actAs("contributor", supabase);
    expect(await submitForApprovalAction(byId)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(supabase.queriesFor("posts")).toHaveLength(1);
  });

  it("refuses a post that is not a draft", async () => {
    const supabase = fakeSupabase({ posts: postRow({ status: "pending_approval" }) });
    actAs("contributor", supabase);
    expect(await submitForApprovalAction(byId)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
  });

  it("blocks a post with a platform error and names the platform", async () => {
    adapterIssues = { facebook: [{ code: "empty_post", field: "text", message: "Add text.", severity: "error" }] };
    const supabase = fakeSupabase(stored(postRow()));
    actAs("contributor", supabase);

    const result = await submitForApprovalAction(byId);
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) expect(result.error.message).toContain("Facebook");
    // Lookup and read for validation only: the status was not changed.
    expect(supabase.queriesFor("posts")).toHaveLength(2);
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("blocks a post without any account", async () => {
    const tables = stored(postRow());
    const supabase = fakeSupabase({ ...tables, post_variants: { data: [] }, social_accounts: accounts() });
    actAs("contributor", supabase);
    const result = await submitForApprovalAction(byId);
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) expect(result.error.message).toContain("Select at least one account");
  });

  it("moves a valid draft to pending approval, tells the approvers and writes an audit entry", async () => {
    const supabase = fakeSupabase(stored(postRow()));
    actAs("contributor", supabase);

    expect(await submitForApprovalAction(byId)).toEqual({ ok: true, data: undefined });
    const update = supabase.queriesFor("posts")[2];
    expect(update?.argsOf("update")?.[0]).toEqual({ status: "pending_approval" });
    expect(update?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(update?.has("eq", "status", "draft")).toBe(true);

    const members = supabase.queriesFor("workspace_members")[0];
    expect(members?.has("in", "role", ["owner", "admin", "editor"])).toBe(true);
    expect(members?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    // The author is not notified about their own submission.
    expect(mocks.notify).toHaveBeenCalledWith(
      [TEST_IDS.otherUser, "a0000000-0000-4000-8000-000000000003"],
      expect.objectContaining({
        workspaceId: TEST_IDS.workspace,
        type: "post.approval_requested",
        entityId: POST,
        actionUrl: `/w/acme/posts/${POST}`,
      }),
    );
    expect(mocks.logActivity).toHaveBeenCalledWith(expect.anything(), "post.submitted", { type: "post", id: POST }, expect.anything());
  });

  it("answers CONFLICT when the post stopped being a draft meanwhile", async () => {
    const supabase = fakeSupabase(stored(postRow(), { data: null }));
    actAs("contributor", supabase);
    expect(await submitForApprovalAction(byId)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("approvePostAction", () => {
  it("answers NOT_FOUND for a post of another workspace", async () => {
    const supabase = fakeSupabase({ posts: { data: null } });
    actAs("editor", supabase);
    expect(await approvePostAction(reviewed)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("refuses a post that is not waiting for approval", async () => {
    const supabase = fakeSupabase({ posts: postRow({ status: "draft" }) });
    actAs("editor", supabase);
    expect(await approvePostAction(reviewed)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(supabase.queriesFor("posts")).toHaveLength(1);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("needs the version the reviewer saw", async () => {
    const supabase = fakeSupabase({ posts: postRow({ status: "pending_approval" }) });
    actAs("editor", supabase);
    const result = await approvePostAction(byId as never);
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) expect(result.error.fieldErrors?.expectedUpdatedAt).toBeDefined();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("approves through the database function with that version and tells the author", async () => {
    const supabase = fakeSupabase(
      { posts: postRow({ status: "pending_approval", author_id: TEST_IDS.otherUser }) },
      { approve_post: {} },
    );
    actAs("editor", supabase);

    expect(await approvePostAction(reviewed)).toEqual({ ok: true, data: undefined });
    // No table write: `approved` can only be set by the function, which also audits.
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).toHaveBeenCalledWith("approve_post", { p_post_id: POST, p_expected_updated_at: VERSION });
    expect(supabase.queriesFor("posts")).toHaveLength(1);
    expect(supabase.queriesFor("posts")[0]?.argsOf("update")).toBeUndefined();
    expect(mocks.notify).toHaveBeenCalledWith(
      [TEST_IDS.otherUser],
      expect.objectContaining({ type: "post.approved", workspaceId: TEST_IDS.workspace, entityId: POST }),
    );
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it.each([
    ["CONFLICT", "stale_version", "CONFLICT", /changed after you opened it/],
    ["CONFLICT", "post_not_pending_approval", "CONFLICT", /not waiting for approval/],
    ["FORBIDDEN", "role_not_allowed", "FORBIDDEN", /does not allow approving/],
    ["NOT_FOUND", "post_not_found", "NOT_FOUND", /does not exist/],
  ])("turns the database refusal %s / %s into %s, without notifying", async (message, details, code, text) => {
    const supabase = fakeSupabase(
      { posts: postRow({ status: "pending_approval", author_id: TEST_IDS.otherUser }) },
      { approve_post: { error: { message, details } } },
    );
    actAs("admin", supabase);

    expect(await approvePostAction(reviewed)).toMatchObject({
      ok: false,
      error: { code, message: expect.stringMatching(text) },
    });
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("rejectPostAction", () => {
  const input = { ...reviewed, reason: "Shorten the first paragraph." };

  it("refuses a post that is not waiting for approval", async () => {
    const supabase = fakeSupabase({ posts: postRow({ status: "approved" }) });
    actAs("admin", supabase);
    expect(await rejectPostAction(input)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(supabase.queriesFor("posts")).toHaveLength(1);
  });

  it("returns the post to draft through the database function (which audits) and tells the author", async () => {
    const supabase = fakeSupabase(
      { posts: postRow({ status: "pending_approval", author_id: TEST_IDS.otherUser }) },
      { reject_post: {} },
    );
    actAs("editor", supabase);

    expect(await rejectPostAction({ ...input, reason: "  Shorten the first paragraph.  " })).toEqual({ ok: true, data: undefined });
    // The status change and the stored reason are one database function; no table write.
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).toHaveBeenCalledWith("reject_post", {
      p_post_id: POST,
      p_reason: "Shorten the first paragraph.",
      p_expected_updated_at: VERSION,
    });
    expect(supabase.queriesFor("posts")).toHaveLength(1);
    expect(supabase.queriesFor("posts")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(mocks.notify).toHaveBeenCalledWith(
      [TEST_IDS.otherUser],
      expect.objectContaining({
        type: "post.rejected",
        body: "Shorten the first paragraph.",
        entityId: POST,
        actionUrl: `/w/acme/posts/${POST}/edit`,
      }),
    );
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("refuses to send back a version the reviewer did not see", async () => {
    const supabase = fakeSupabase(
      { posts: postRow({ status: "pending_approval", author_id: TEST_IDS.otherUser }) },
      { reject_post: { error: { message: "CONFLICT", details: "stale_version" } } },
    );
    actAs("editor", supabase);
    expect(await rejectPostAction(input)).toMatchObject({
      ok: false,
      error: { code: "CONFLICT", message: expect.stringMatching(/changed after you opened it/) },
    });
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("does not notify when the approver rejects their own post", async () => {
    const supabase = fakeSupabase({ posts: postRow({ status: "pending_approval" }) }, { reject_post: {} });
    actAs("editor", supabase);
    expect(await rejectPostAction(input)).toMatchObject({ ok: true });
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for a post of another workspace without calling the database function", async () => {
    const supabase = fakeSupabase({ posts: { data: null } });
    actAs("owner", supabase);
    expect(await rejectPostAction(input)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["CONFLICT", "post_not_pending_approval", "CONFLICT"],
    ["FORBIDDEN", "role_not_allowed", "FORBIDDEN"],
    ["NOT_FOUND", "post_not_found", "NOT_FOUND"],
    ["VALIDATION", "reason_required", "VALIDATION"],
  ])("turns the database refusal %s / %s into %s, without notifying or logging", async (message, details, code) => {
    const supabase = fakeSupabase(
      { posts: postRow({ status: "pending_approval", author_id: TEST_IDS.otherUser }) },
      { reject_post: { error: { message, details } } },
    );
    actAs("admin", supabase);

    expect(await rejectPostAction(input)).toMatchObject({ ok: false, error: { code } });
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("validatePostAction", () => {
  it("returns the issues per account and takes account and file facts from the database", async () => {
    adapterIssues = { linkedin: [{ code: "link_needs_title", field: "options.articleTitle", message: "Add a title.", severity: "error" }] };
    const supabase = fakeSupabase({
      social_accounts: accounts(account(FB, "facebook"), account(LI, "linkedin", "needs_reauth")),
      media_assets: { data: [assetRow(ASSET, { mime_type: "image/png", size_bytes: 4096 })] },
    });
    actAs("contributor", supabase);

    const result = await validatePostAction({
      workspaceSlug: "acme",
      content: "Shared",
      linkUrl: "https://example.test",
      variants: [{ accountId: FB }, { accountId: LI, content: "For LinkedIn", platformOptions: { bogus: 1 } }],
      media: [{ assetId: ASSET, altText: "A cat" }],
    });

    expect(result).toMatchObject({ ok: true, data: { hasErrors: true, postIssues: [] } });
    if (!result.ok) return;
    expect(result.data.variants.map((variant) => [variant.platform, variant.issues.map((issue) => issue.code)])).toEqual([
      ["facebook", []],
      ["linkedin", ["link_needs_title", "account_needs_reconnecting"]],
    ]);
    expect(adapterInputs.map((call) => [call.platform, call.input.text, call.input.linkUrl])).toEqual([
      ["facebook", "Shared", "https://example.test"],
      ["linkedin", "For LinkedIn", "https://example.test"],
    ]);
    // The size and type are the stored ones; the browser sent only the id.
    expect(adapterInputs[0]?.input.media).toEqual([
      expect.objectContaining({ mimeType: "image/png", sizeBytes: 4096, altText: "A cat" }),
    ]);
    expect(adapterInputs[1]?.input.options).toEqual({});
    expect(supabase.queriesFor("social_accounts")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(supabase.queriesFor("media_assets")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    // A read: nothing is stored, logged or counted.
    expect(mocks.logActivity).not.toHaveBeenCalled();
    expect(mocks.rateLimit).not.toHaveBeenCalled();
  });

  it("reports an account of another workspace and a deleted file as errors", async () => {
    const supabase = fakeSupabase({ social_accounts: accounts(), media_assets: { data: [] } });
    actAs("editor", supabase);

    const result = await validatePostAction({
      workspaceSlug: "acme",
      variants: [{ accountId: FB }],
      media: [{ assetId: ASSET }],
    });
    expect(result).toMatchObject({ ok: true, data: { hasErrors: true, variants: [] } });
    if (result.ok) {
      expect(result.data.postIssues.map((issue) => issue.code)).toEqual(["no_accounts", "account_unknown", "media_unknown"]);
    }
    expect(adapterInputs).toEqual([]);
  });
});
