// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeAction: vi.fn(),
  logActivity: vi.fn(),
  rateLimit: vi.fn(),
  assertWithinLimit: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn(),
  isPlatformAvailable: vi.fn(),
  getAdapter: vi.fn(),
  getAuthorizationUrl: vi.fn(),
  createOAuthState: vi.fn(),
  loadPendingConnection: vi.fn(),
  clearPendingConnection: vi.fn(),
  isPlatformConfigured: vi.fn(),
  connectAccounts: vi.fn(),
  disconnectAccount: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/dal/workspace", () => ({ authorizeAction: mocks.authorizeAction }));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/features/billing/limits", () => ({ assertWithinLimit: mocks.assertWithinLimit }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("@/lib/social/registry", () => ({
  isPlatformAvailable: mocks.isPlatformAvailable,
  getAdapter: mocks.getAdapter,
  PLATFORM_USES_PKCE: { facebook: false, instagram: false, linkedin: false, youtube: false },
}));
vi.mock("@/lib/social/oauth/state", () => ({ createOAuthState: mocks.createOAuthState }));
vi.mock("@/lib/social/oauth/tokens", () => ({
  loadPendingConnection: mocks.loadPendingConnection,
  clearPendingConnection: mocks.clearPendingConnection,
}));
vi.mock("@/lib/social/http", () => ({ applyBaseUrlOverride: (url: string) => url }));
vi.mock("@/lib/social/errors", () => ({
  toSocialApiError: (error: unknown) => ({ toJSON: () => ({ message: String(error) }) }),
}));
vi.mock("./oauth", () => ({
  isPlatformConfigured: mocks.isPlatformConfigured,
  socialCallbackUrl: (platform: string) => `https://app.example/api/social/${platform}/callback`,
}));
vi.mock("./connect", () => ({ connectAccounts: mocks.connectAccounts }));
vi.mock("./worker", () => ({ disconnectAccount: mocks.disconnectAccount }));

import {
  authorizeWith,
  fakeContext,
  fakeSupabase,
  RedirectSignal,
  TEST_IDS,
  type AuthState,
  type FakeSupabase,
} from "@/features/workspaces/test-support";
import type { Role } from "@/lib/dal/permissions";

import {
  cancelAccountSelectionAction,
  completeAccountSelectionAction,
  disconnectAccountAction,
  renameAccountAction,
  startConnectAction,
} from "./actions";

const ACCOUNT_ID = "f0000000-0000-4000-8000-000000000001";
const STATE_ID = "f0000000-0000-4000-8000-0000000000aa";
const SECRET_STATE = "state-value-that-must-never-leak-0123456789";
const AUTHORIZE_URL = `https://www.facebook.com/v27.0/dialog/oauth?client_id=1&state=${SECRET_STATE}`;

const state: AuthState = { signedIn: true, ctx: null };

function actAs(role: Role, supabase: FakeSupabase = fakeSupabase()) {
  state.signedIn = true;
  state.ctx = fakeContext(role, supabase.client);
  return supabase;
}

function signOut() {
  state.signedIn = false;
  state.ctx = null;
}

function connectable(id: string, overrides: Record<string, unknown> = {}) {
  return {
    externalAccountId: id,
    accountType: "page",
    displayName: `Page ${id}`,
    username: null,
    avatarUrl: null,
    profileUrl: null,
    metadata: {},
    tokens: null,
    unavailableReason: null,
    ...overrides,
  };
}

const PENDING = {
  platform: "facebook",
  tokens: { fake: "login-token-set" },
  accounts: [connectable("1001"), connectable("1002"), connectable("1003", { unavailableReason: "No permission." })],
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.authorizeAction.mockImplementation(authorizeWith(state));
  mocks.redirect.mockImplementation((url: string) => {
    throw new RedirectSignal(url);
  });
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.assertWithinLimit.mockResolvedValue({ ok: true });
  mocks.isPlatformAvailable.mockReturnValue(true);
  mocks.isPlatformConfigured.mockReturnValue(true);
  mocks.getAuthorizationUrl.mockReturnValue(AUTHORIZE_URL);
  mocks.getAdapter.mockReturnValue({ getAuthorizationUrl: mocks.getAuthorizationUrl });
  mocks.createOAuthState.mockResolvedValue({ state: SECRET_STATE, codeChallenge: null, expiresAt: new Date() });
  mocks.loadPendingConnection.mockResolvedValue(PENDING);
  mocks.connectAccounts.mockResolvedValue({ ok: true, data: [{ id: ACCOUNT_ID }] });
  mocks.disconnectAccount.mockResolvedValue({ ok: true, revoked: true, cancelledJobs: 2 });
  mocks.logActivity.mockResolvedValue(true);
});

describe("startConnectAction", () => {
  const input = { workspaceSlug: "acme", platform: "facebook" as const };

  it("answers UNAUTHENTICATED when signed out", async () => {
    signOut();
    const result = await startConnectAction(input);
    expect(result).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    expect(mocks.createOAuthState).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for a workspace the caller is not a member of", async () => {
    actAs("owner");
    const result = await startConnectAction({ ...input, workspaceSlug: "globex" });
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(mocks.createOAuthState).not.toHaveBeenCalled();
  });

  it.each(["editor", "contributor", "viewer"] as const)("answers FORBIDDEN for the %s role", async (role) => {
    actAs(role);
    const result = await startConnectAction(input);
    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(mocks.rateLimit).not.toHaveBeenCalled();
    expect(mocks.createOAuthState).not.toHaveBeenCalled();
  });

  it("answers RATE_LIMITED after too many starts, keyed by the user", async () => {
    actAs("admin");
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 600 });
    const result = await startConnectAction(input);
    expect(mocks.rateLimit).toHaveBeenCalledWith("oauthConnectStart", TEST_IDS.user);
    expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 600 } });
    expect(mocks.createOAuthState).not.toHaveBeenCalled();
  });

  it.each([
    ["an unknown platform", { workspaceSlug: "acme", platform: "myspace" }],
    ["a missing platform", { workspaceSlug: "acme" }],
    ["a malformed account id", { workspaceSlug: "acme", platform: "facebook", reconnectAccountId: "1" }],
  ])("answers VALIDATION for %s", async (_label, bad) => {
    actAs("owner");
    const result = await startConnectAction(bad as never);
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(mocks.createOAuthState).not.toHaveBeenCalled();
  });

  it("refuses a platform that is switched off, without creating a state", async () => {
    actAs("owner");
    mocks.isPlatformAvailable.mockReturnValue(false);
    const result = await startConnectAction(input);
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    expect(mocks.assertWithinLimit).not.toHaveBeenCalled();
    expect(mocks.createOAuthState).not.toHaveBeenCalled();
  });

  it("refuses a platform whose app credentials are missing", async () => {
    actAs("owner");
    mocks.isPlatformConfigured.mockReturnValue(false);
    const result = await startConnectAction(input);
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    expect(mocks.createOAuthState).not.toHaveBeenCalled();
  });

  it("answers LIMIT_REACHED when the plan has no free account", async () => {
    actAs("owner");
    mocks.assertWithinLimit.mockResolvedValue({
      ok: false,
      error: { code: "LIMIT_REACHED", message: "The Free plan allows 3 connected accounts." },
    });
    const result = await startConnectAction(input);
    expect(mocks.assertWithinLimit).toHaveBeenCalledWith(state.ctx, "social_accounts");
    expect(result).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    expect(mocks.createOAuthState).not.toHaveBeenCalled();
  });

  it("creates a state bound to the user and workspace and redirects to the platform", async () => {
    actAs("admin");
    await expect(startConnectAction(input)).rejects.toMatchObject({ url: AUTHORIZE_URL });

    expect(mocks.createOAuthState).toHaveBeenCalledWith({
      userId: TEST_IDS.user,
      workspaceId: TEST_IDS.workspace,
      platform: "facebook",
      redirectTo: "/w/acme/accounts",
      usePkce: false,
    });
    expect(mocks.getAuthorizationUrl).toHaveBeenCalledWith({
      state: SECRET_STATE,
      redirectUri: "https://app.example/api/social/facebook/callback",
    });
    // The state value is never written to a log.
    expect(JSON.stringify(mocks.logger)).not.toContain(SECRET_STATE);
    for (const level of ["debug", "info", "warn", "error"] as const) {
      expect(JSON.stringify(mocks.logger[level].mock.calls)).not.toContain(SECRET_STATE);
    }
  });

  it("skips the plan limit when reconnecting an account that already counts", async () => {
    const supabase = actAs("owner", fakeSupabase({
      social_accounts: { data: { id: ACCOUNT_ID, platform: "facebook", status: "needs_reauth", display_name: "Page" } },
    }));
    await expect(startConnectAction({ ...input, reconnectAccountId: ACCOUNT_ID })).rejects.toBeInstanceOf(RedirectSignal);

    expect(mocks.assertWithinLimit).not.toHaveBeenCalled();
    const query = supabase.queriesFor("social_accounts")[0];
    expect(query?.has("eq", "id", ACCOUNT_ID)).toBe(true);
    expect(query?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
  });

  it("answers NOT_FOUND when the account to reconnect is not in the workspace", async () => {
    actAs("owner", fakeSupabase({ social_accounts: { data: null } }));
    const result = await startConnectAction({ ...input, reconnectAccountId: ACCOUNT_ID });
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(mocks.createOAuthState).not.toHaveBeenCalled();
  });

  it("answers INTERNAL when the state cannot be saved", async () => {
    actAs("owner");
    mocks.createOAuthState.mockRejectedValue(new Error("db down"));
    const result = await startConnectAction(input);
    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});

describe("completeAccountSelectionAction", () => {
  const input = { workspaceSlug: "acme", stateId: STATE_ID, externalAccountIds: ["1001", "1002"] };

  it("answers UNAUTHENTICATED when signed out", async () => {
    signOut();
    expect(await completeAccountSelectionAction(input)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    expect(mocks.loadPendingConnection).not.toHaveBeenCalled();
  });

  it("answers FORBIDDEN for an editor", async () => {
    actAs("editor");
    expect(await completeAccountSelectionAction(input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(mocks.loadPendingConnection).not.toHaveBeenCalled();
  });

  it("is rate limited per user before the waiting tokens are read", async () => {
    actAs("owner");
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 900 });

    expect(await completeAccountSelectionAction(input)).toMatchObject({
      ok: false,
      error: { code: "RATE_LIMITED", retryAfterSeconds: 900 },
    });
    expect(mocks.rateLimit).toHaveBeenCalledWith("accountSelection", TEST_IDS.user);
    expect(mocks.loadPendingConnection).not.toHaveBeenCalled();
    expect(mocks.connectAccounts).not.toHaveBeenCalled();
  });

  it.each([
    ["no account", { ...input, externalAccountIds: [] }],
    ["a duplicate account", { ...input, externalAccountIds: ["1001", "1001"] }],
    ["a malformed pending id", { ...input, stateId: "nope" }],
    ["an id with unexpected characters", { ...input, externalAccountIds: ["1001'; drop"] }],
  ])("answers VALIDATION for %s", async (_label, bad) => {
    actAs("owner");
    expect(await completeAccountSelectionAction(bad)).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(mocks.connectAccounts).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND when nothing is pending for this user and workspace", async () => {
    actAs("owner");
    mocks.loadPendingConnection.mockResolvedValue(null);
    expect(await completeAccountSelectionAction(input)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(mocks.loadPendingConnection).toHaveBeenCalledWith({
      stateId: STATE_ID,
      userId: TEST_IDS.user,
      workspaceId: TEST_IDS.workspace,
    });
  });

  it.each([
    ["an account that was not offered", ["1001", "9999"]],
    ["an account that cannot be connected", ["1003"]],
  ])("refuses %s", async (_label, externalAccountIds) => {
    actAs("owner");
    const result = await completeAccountSelectionAction({ ...input, externalAccountIds });
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(mocks.connectAccounts).not.toHaveBeenCalled();
  });

  it("refuses when the platform was switched off in the meantime", async () => {
    actAs("owner");
    mocks.isPlatformAvailable.mockReturnValue(false);
    expect(await completeAccountSelectionAction(input)).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    expect(mocks.connectAccounts).not.toHaveBeenCalled();
  });

  it("keeps the pending list when the plan limit is reached", async () => {
    actAs("owner");
    mocks.connectAccounts.mockResolvedValue({ ok: false, error: { code: "LIMIT_REACHED", message: "Limit." } });
    expect(await completeAccountSelectionAction(input)).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    expect(mocks.clearPendingConnection).not.toHaveBeenCalled();
  });

  it("saves the chosen accounts with the pending token set and clears the pending record", async () => {
    actAs("admin");
    mocks.connectAccounts.mockResolvedValue({ ok: true, data: [{ id: "a" }, { id: "b" }] });
    const result = await completeAccountSelectionAction(input);

    expect(result).toEqual({ ok: true, data: { connected: 2, platform: "facebook" } });
    expect(mocks.connectAccounts).toHaveBeenCalledWith(state.ctx, {
      platform: "facebook",
      loginTokens: PENDING.tokens,
      accounts: [PENDING.accounts[0], PENDING.accounts[1]],
    });
    expect(mocks.clearPendingConnection).toHaveBeenCalledTimes(1);
    // Nothing about tokens goes back to the browser.
    expect(JSON.stringify(result)).not.toContain("login-token-set");
  });
});

describe("cancelAccountSelectionAction", () => {
  it("is refused for a viewer and clears the record for an owner", async () => {
    actAs("viewer");
    expect(await cancelAccountSelectionAction({ workspaceSlug: "acme", stateId: STATE_ID })).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    expect(mocks.clearPendingConnection).not.toHaveBeenCalled();

    actAs("owner");
    expect(await cancelAccountSelectionAction({ workspaceSlug: "acme", stateId: STATE_ID })).toEqual({ ok: true });
    expect(mocks.clearPendingConnection).toHaveBeenCalledWith({
      stateId: STATE_ID,
      userId: TEST_IDS.user,
      workspaceId: TEST_IDS.workspace,
    });
  });
});

describe("disconnectAccountAction", () => {
  const input = { workspaceSlug: "acme", accountId: ACCOUNT_ID };
  const row = { data: { id: ACCOUNT_ID, platform: "youtube", status: "active", display_name: "Channel" } };

  it("answers UNAUTHENTICATED when signed out", async () => {
    signOut();
    expect(await disconnectAccountAction(input)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
  });

  it.each(["editor", "contributor", "viewer"] as const)("answers FORBIDDEN for the %s role", async (role) => {
    actAs(role, fakeSupabase({ social_accounts: row }));
    expect(await disconnectAccountAction(input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(mocks.disconnectAccount).not.toHaveBeenCalled();
  });

  it("answers VALIDATION for a malformed id", async () => {
    actAs("owner");
    expect(await disconnectAccountAction({ workspaceSlug: "acme", accountId: "x" })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION" },
    });
    expect(mocks.disconnectAccount).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for an account of another workspace", async () => {
    const supabase = actAs("owner", fakeSupabase({ social_accounts: { data: null } }));
    expect(await disconnectAccountAction(input)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(supabase.queriesFor("social_accounts")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(mocks.disconnectAccount).not.toHaveBeenCalled();
  });

  it("disconnects with the workspace of the verified membership and writes the audit log", async () => {
    actAs("admin", fakeSupabase({ social_accounts: row }));
    const result = await disconnectAccountAction(input);

    expect(result).toEqual({ ok: true, data: { revokedAtPlatform: true } });
    expect(mocks.disconnectAccount).toHaveBeenCalledWith({
      workspaceId: TEST_IDS.workspace,
      accountId: ACCOUNT_ID,
      platform: "youtube",
    });
    expect(mocks.logActivity).toHaveBeenCalledWith(
      state.ctx,
      "social_account.disconnected",
      { type: "social_account", id: ACCOUNT_ID },
      { platform: "youtube", revokedAtPlatform: true, cancelledJobs: 2 },
    );
    expect(mocks.revalidatePath).toHaveBeenCalled();
  });

  it("does nothing for an account that is already disconnected", async () => {
    actAs("owner", fakeSupabase({ social_accounts: { data: { ...row.data, status: "disconnected" } } }));
    expect(await disconnectAccountAction(input)).toEqual({ ok: true, data: { revokedAtPlatform: false } });
    expect(mocks.disconnectAccount).not.toHaveBeenCalled();
  });

  it("answers INTERNAL and writes no audit entry when the disconnect fails", async () => {
    actAs("owner", fakeSupabase({ social_accounts: row }));
    mocks.disconnectAccount.mockResolvedValue({ ok: false, revoked: false, cancelledJobs: 0 });
    expect(await disconnectAccountAction(input)).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("renameAccountAction", () => {
  const input = { workspaceSlug: "acme", accountId: ACCOUNT_ID, displayName: "  Main page  " };

  it("answers UNAUTHENTICATED when signed out and FORBIDDEN for an editor", async () => {
    signOut();
    expect(await renameAccountAction(input)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    actAs("editor");
    expect(await renameAccountAction(input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  });

  it.each([
    ["an empty name", "   "],
    ["a name that is too long", "x".repeat(101)],
  ])("answers VALIDATION for %s", async (_label, displayName) => {
    const supabase = actAs("owner");
    const result = await renameAccountAction({ ...input, displayName });
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(result.ok === false && result.error.fieldErrors?.displayName).toBeTruthy();
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("updates only the display name, inside the caller's workspace", async () => {
    const supabase = actAs("owner", fakeSupabase({ social_accounts: { data: { id: ACCOUNT_ID } } }));
    expect(await renameAccountAction(input)).toEqual({ ok: true });

    const query = supabase.queriesFor("social_accounts")[0];
    expect(query?.argsOf("update")).toEqual([{ display_name: "Main page" }]);
    expect(query?.has("eq", "id", ACCOUNT_ID)).toBe(true);
    expect(query?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(mocks.logActivity).toHaveBeenCalledWith(state.ctx, "social_account.renamed", {
      type: "social_account",
      id: ACCOUNT_ID,
    });
  });

  it("answers NOT_FOUND when no row was changed", async () => {
    actAs("owner", fakeSupabase({ social_accounts: { data: null } }));
    expect(await renameAccountAction(input)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});
