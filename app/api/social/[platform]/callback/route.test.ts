// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  lookupWorkspace: vi.fn(),
  consumeOAuthState: vi.fn(),
  savePendingConnection: vi.fn(),
  isPlatformAvailable: vi.fn(),
  getAdapter: vi.fn(),
  exchangeCode: vi.fn(),
  listConnectableAccounts: vi.fn(),
  connectAccounts: vi.fn(),
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/dal/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/dal/workspace", () => ({ lookupWorkspace: mocks.lookupWorkspace }));
vi.mock("@/lib/social/oauth/state", () => ({ consumeOAuthState: mocks.consumeOAuthState }));
vi.mock("@/lib/social/oauth/tokens", () => ({ savePendingConnection: mocks.savePendingConnection }));
vi.mock("@/lib/social/oauth/pkce", () => ({ hashState: (state: string) => `hash(${state.length})` }));
vi.mock("@/lib/social/registry", () => ({
  isPlatformAvailable: mocks.isPlatformAvailable,
  getAdapter: mocks.getAdapter,
}));
vi.mock("@/lib/social/errors", () => ({
  toSocialApiError: (error: unknown) => ({ toJSON: () => ({ name: "SocialApiError", message: String(error) }) }),
}));
vi.mock("@/features/accounts/connect", () => ({ connectAccounts: mocks.connectAccounts }));
vi.mock("@/features/accounts/oauth", () => ({
  socialCallbackUrl: (platform: string) => `http://localhost:3000/api/social/${platform}/callback`,
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { fakeContext, fakeSupabase, TEST_IDS } from "@/features/workspaces/test-support";
import type { Role } from "@/lib/dal/permissions";

import { GET } from "./route";

const ORIGIN = "http://localhost:3000";
const STATE = "state-0123456789-abcdefghijklmnopqrstuvwxyz";
const CODE = "AUTH-CODE-that-must-not-leak";
const TOKEN = "ACCESS-TOKEN-that-must-not-leak";
const STATE_ID = "f0000000-0000-4000-8000-0000000000aa";
const USER = { id: TEST_IDS.user, email: "owner@acme.test", aal: "aal1" };
const TOKENS = { accessToken: { reveal: () => TOKEN }, scopes: [] };

function account(id: string, overrides: Record<string, unknown> = {}) {
  return { externalAccountId: id, displayName: `Page ${id}`, tokens: null, unavailableReason: null, ...overrides };
}

function call(query: Record<string, string>, platform = "facebook") {
  const url = new URL(`/api/social/${platform}/callback`, ORIGIN);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  return GET(new NextRequest(url), { params: Promise.resolve({ platform }) });
}

function location(response: Response): string {
  return response.headers.get("location") ?? "";
}

function memberAs(role: Role) {
  mocks.lookupWorkspace.mockResolvedValue({ status: "ok", ctx: fakeContext(role, fakeSupabase().client) });
}

/** Nothing secret may appear in a redirect or in any log call. */
function expectNoLeak(response: Response) {
  const logged = JSON.stringify(
    (["debug", "info", "warn", "error"] as const).map((level) => mocks.logger[level].mock.calls),
  );
  for (const secret of [CODE, TOKEN, STATE]) {
    expect(location(response)).not.toContain(secret);
    expect(logged).not.toContain(secret);
  }
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.isPlatformAvailable.mockReturnValue(true);
  mocks.getSession.mockResolvedValue(USER);
  mocks.consumeOAuthState.mockResolvedValue({
    ok: true,
    stateId: STATE_ID,
    userId: USER.id,
    workspaceId: TEST_IDS.workspace,
    platform: "facebook",
    codeVerifier: null,
    redirectTo: "/w/acme/accounts",
  });
  // Workspace slug lookups, with the user's session and (after a refused state) the admin client.
  mocks.createClient.mockResolvedValue(fakeSupabase({ workspaces: { data: { slug: "acme" } } }).client);
  mocks.createAdminClient.mockReturnValue(
    fakeSupabase({ oauth_states: { data: { workspace_id: TEST_IDS.workspace } } }).client,
  );
  memberAs("owner");
  mocks.exchangeCode.mockResolvedValue(TOKENS);
  mocks.listConnectableAccounts.mockResolvedValue([account("1001")]);
  mocks.getAdapter.mockReturnValue({
    exchangeCode: mocks.exchangeCode,
    listConnectableAccounts: mocks.listConnectableAccounts,
  });
  mocks.connectAccounts.mockResolvedValue({ ok: true, data: [{ id: "saved" }] });
  mocks.savePendingConnection.mockResolvedValue({ expiresAt: new Date() });
});

describe("GET /api/social/[platform]/callback", () => {
  it.each(["myspace", "facebook"])("answers 404 for an unknown or disabled platform (%s)", async (platform) => {
    mocks.isPlatformAvailable.mockReturnValue(false);
    const response = await call({ code: CODE, state: STATE }, platform);
    expect(response.status).toBe(404);
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.consumeOAuthState).not.toHaveBeenCalled();
  });

  it("sends a signed-out caller to /login without keeping the code, and does not consume the state", async () => {
    mocks.getSession.mockResolvedValue(null);
    const response = await call({ code: CODE, state: STATE });
    expect(response.status).toBe(302);
    expect(location(response)).toBe(`${ORIGIN}/login?next=%2Fworkspaces`);
    expect(mocks.consumeOAuthState).not.toHaveBeenCalled();
    expectNoLeak(response);
  });

  it.each([
    ["no state", { code: CODE }],
    ["a short state", { code: CODE, state: "short" }],
    ["neither code nor error", { state: STATE }],
  ])("refuses a query with %s before touching the state", async (_label, query) => {
    const response = await call(query);
    expect(location(response)).toBe(`${ORIGIN}/workspaces`);
    expect(mocks.consumeOAuthState).not.toHaveBeenCalled();
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
  });

  it("consumes the state for the session user and the platform of the route", async () => {
    await call({ code: CODE, state: STATE });
    expect(mocks.consumeOAuthState).toHaveBeenCalledWith({ state: STATE, userId: USER.id, platform: "facebook" });
  });

  it.each(["not_found", "expired", "already_used", "platform_mismatch"] as const)(
    "rejects a state that is %s, back on the accounts page of the user's own workspace",
    async (reason) => {
      mocks.consumeOAuthState.mockResolvedValue({ ok: false, reason });
      const response = await call({ code: CODE, state: STATE });
      expect(location(response)).toBe(`${ORIGIN}/w/acme/accounts?error=state_invalid`);
      expect(mocks.exchangeCode).not.toHaveBeenCalled();
      expect(mocks.connectAccounts).not.toHaveBeenCalled();
      expectNoLeak(response);
    },
  );

  it("rejects a state without revealing a workspace when no state row of this user exists", async () => {
    mocks.consumeOAuthState.mockResolvedValue({ ok: false, reason: "not_found" });
    mocks.createAdminClient.mockReturnValue(fakeSupabase({ oauth_states: { data: null } }).client);
    const response = await call({ code: CODE, state: STATE });
    expect(location(response)).toBe(`${ORIGIN}/workspaces`);
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
  });

  it("rejects another user's state without looking anything up", async () => {
    mocks.consumeOAuthState.mockResolvedValue({ ok: false, reason: "user_mismatch" });
    const response = await call({ code: CODE, state: STATE });
    expect(location(response)).toBe(`${ORIGIN}/workspaces`);
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
    expect(mocks.logger.warn).toHaveBeenCalledWith(
      "social.callback.state_rejected",
      expect.objectContaining({ reason: "user_mismatch" }),
    );
  });

  it("stops when the user is no longer a member of the state's workspace", async () => {
    mocks.lookupWorkspace.mockResolvedValue({ status: "not_found" });
    const response = await call({ code: CODE, state: STATE });
    expect(location(response)).toBe(`${ORIGIN}/workspaces`);
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
  });

  it("stops when the workspace found by slug is not the one of the state", async () => {
    mocks.lookupWorkspace.mockResolvedValue({
      status: "ok",
      ctx: fakeContext("owner", fakeSupabase().client, { id: TEST_IDS.otherWorkspace }),
    });
    const response = await call({ code: CODE, state: STATE });
    expect(location(response)).toBe(`${ORIGIN}/workspaces`);
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
  });

  it.each(["editor", "contributor", "viewer"] as const)("refuses the %s role", async (role) => {
    memberAs(role);
    const response = await call({ code: CODE, state: STATE });
    expect(location(response)).toBe(`${ORIGIN}/w/acme/accounts?error=forbidden`);
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
  });

  it.each(["access_denied", "user_cancelled_login"])(
    "returns with a friendly message when the person cancels at the platform (%s)",
    async (error) => {
      const response = await call({ error, error_description: "The user denied your request", state: STATE });
      expect(location(response)).toBe(`${ORIGIN}/w/acme/accounts?error=cancelled`);
      // The state is burned even though nothing was connected.
      expect(mocks.consumeOAuthState).toHaveBeenCalledTimes(1);
      expect(mocks.exchangeCode).not.toHaveBeenCalled();
    },
  );

  it("treats another platform error as a failed connection, not as a cancel", async () => {
    const response = await call({ error: "server_error", state: STATE });
    expect(location(response)).toBe(`${ORIGIN}/w/acme/accounts?error=exchange_failed`);
  });

  it("returns exchange_failed when the platform refuses the code", async () => {
    mocks.exchangeCode.mockRejectedValue(new Error(`bad code ${CODE}`));
    const response = await call({ code: CODE, state: STATE });
    expect(location(response)).toBe(`${ORIGIN}/w/acme/accounts?error=exchange_failed`);
    expect(mocks.connectAccounts).not.toHaveBeenCalled();
  });

  it("returns exchange_failed when the accounts cannot be listed", async () => {
    mocks.listConnectableAccounts.mockRejectedValue(new Error("graph down"));
    const response = await call({ code: CODE, state: STATE });
    expect(location(response)).toBe(`${ORIGIN}/w/acme/accounts?error=exchange_failed`);
    expectNoLeak(response);
  });

  it.each([
    ["no account at all", []],
    ["only accounts that cannot be connected", [account("1", { unavailableReason: "No permission." })]],
  ])("returns no_accounts for %s", async (_label, accounts) => {
    mocks.listConnectableAccounts.mockResolvedValue(accounts);
    const response = await call({ code: CODE, state: STATE });
    expect(location(response)).toBe(`${ORIGIN}/w/acme/accounts?error=no_accounts`);
    expect(mocks.connectAccounts).not.toHaveBeenCalled();
    expect(mocks.savePendingConnection).not.toHaveBeenCalled();
  });

  it("saves a single account with the workspace of the state and redirects with the platform", async () => {
    const response = await call({ code: CODE, state: STATE });

    expect(mocks.exchangeCode).toHaveBeenCalledWith({
      code: CODE,
      redirectUri: "http://localhost:3000/api/social/facebook/callback",
    });
    const [ctx, input] = mocks.connectAccounts.mock.calls[0] ?? [];
    expect(ctx.workspace.id).toBe(TEST_IDS.workspace);
    expect(input).toEqual({ platform: "facebook", loginTokens: TOKENS, accounts: [account("1001")] });
    expect(mocks.savePendingConnection).not.toHaveBeenCalled();
    expect(response.status).toBe(302);
    expect(location(response)).toBe(`${ORIGIN}/w/acme/accounts?connected=facebook`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expectNoLeak(response);
  });

  it("passes the PKCE verifier of the state to the exchange", async () => {
    mocks.consumeOAuthState.mockResolvedValue({
      ok: true,
      stateId: STATE_ID,
      userId: USER.id,
      workspaceId: TEST_IDS.workspace,
      platform: "facebook",
      codeVerifier: "verifier-123",
      redirectTo: null,
    });
    await call({ code: CODE, state: STATE });
    expect(mocks.exchangeCode).toHaveBeenCalledWith(expect.objectContaining({ codeVerifier: "verifier-123" }));
  });

  it("keeps several accounts pending and sends the person to the selection screen", async () => {
    const accounts = [account("1001"), account("1002"), account("1003", { unavailableReason: "No permission." })];
    mocks.listConnectableAccounts.mockResolvedValue(accounts);
    const response = await call({ code: CODE, state: STATE });

    expect(mocks.savePendingConnection).toHaveBeenCalledWith({
      stateId: STATE_ID,
      userId: USER.id,
      workspaceId: TEST_IDS.workspace,
      tokens: TOKENS,
      accounts,
    });
    expect(mocks.connectAccounts).not.toHaveBeenCalled();
    // The id of the pending record, never the state value itself.
    expect(location(response)).toBe(`${ORIGIN}/w/acme/accounts/select?state=${STATE_ID}`);
    expectNoLeak(response);
  });

  it("returns save_failed when the pending record cannot be written", async () => {
    mocks.listConnectableAccounts.mockResolvedValue([account("1001"), account("1002")]);
    mocks.savePendingConnection.mockRejectedValue(new Error("db down"));
    const response = await call({ code: CODE, state: STATE });
    expect(location(response)).toBe(`${ORIGIN}/w/acme/accounts?error=save_failed`);
  });

  it.each([
    ["LIMIT_REACHED", "limit_reached"],
    ["INTERNAL", "save_failed"],
  ])("maps a %s result of the save to ?error=%s", async (code, expected) => {
    mocks.connectAccounts.mockResolvedValue({ ok: false, error: { code, message: "no" } });
    const response = await call({ code: CODE, state: STATE });
    expect(location(response)).toBe(`${ORIGIN}/w/acme/accounts?error=${expected}`);
  });
});
