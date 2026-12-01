// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  logActivity: vi.fn(),
  notify: vi.fn(),
  storeCredentials: vi.fn(),
  deleteCredentials: vi.fn(),
  revokeAndDeleteCredentials: vi.fn(),
  refreshCredentials: vi.fn(),
  getAdapterContext: vi.fn(),
  checkFacebookPageToken: vi.fn(),
  subscribeFacebook: vi.fn(),
  unsubscribeFacebook: vi.fn(),
  subscribeInstagram: vi.fn(),
  deriveCapabilities: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/notifications/notify", () => ({ notify: mocks.notify }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    throw new Error("The test must pass an admin client.");
  },
}));
vi.mock("@/lib/social/oauth/tokens", () => ({
  storeCredentials: mocks.storeCredentials,
  deleteCredentials: mocks.deleteCredentials,
  revokeAndDeleteCredentials: mocks.revokeAndDeleteCredentials,
  refreshCredentials: mocks.refreshCredentials,
  getAdapterContext: mocks.getAdapterContext,
}));
vi.mock("@/lib/social/facebook", () => ({
  checkFacebookPageToken: mocks.checkFacebookPageToken,
  subscribeFacebookPageWebhooks: mocks.subscribeFacebook,
  unsubscribeFacebookPageWebhooks: mocks.unsubscribeFacebook,
}));
vi.mock("@/lib/social/instagram", () => ({ subscribeInstagramWebhooks: mocks.subscribeInstagram }));
vi.mock("@/lib/social/capabilities", () => ({ deriveCapabilities: mocks.deriveCapabilities }));
vi.mock("@/lib/social/registry", () => ({ isPlatformAvailable: () => true }));
vi.mock("@/lib/social/errors", () => ({
  toSocialApiError: (error: unknown) => {
    const source = (error ?? {}) as { category?: string; code?: string };
    return {
      category: source.category ?? "unknown",
      code: source.code ?? null,
      toJSON: () => ({ message: String(error) }),
    };
  },
}));

import type { RefreshOutcome } from "@/lib/social/oauth/tokens";
import type { ConnectableAccount, TokenSet } from "@/lib/social/types";
import type { AdminSupabaseClient } from "@/lib/supabase/admin";

import {
  deleteMetaUserData,
  disconnectAccount,
  runRefreshTokens,
  saveConnectedAccounts,
  WEBHOOK_SUBSCRIBE_FAILED_MESSAGE,
} from "./worker";

// ---------------------------------------------------------------------------
// A recording stand-in for the admin client: every builder method returns the builder,
// awaiting it gives the next queued result of its table.
// ---------------------------------------------------------------------------

type Result = { data?: unknown; error?: { code: string } | null };
type Statement = { table: string; calls: { method: string; args: unknown[] }[] };

function fakeAdmin(results: Record<string, Result[]>) {
  const statements: Statement[] = [];
  const used = new Map<string, number>();

  const from = (table: string) => {
    const statement: Statement = { table, calls: [] };
    statements.push(statement);
    const builder: unknown = new Proxy(
      {},
      {
        get(_target, property) {
          if (property === "then") {
            const queue = results[table] ?? [];
            const index = used.get(table) ?? 0;
            used.set(table, index + 1);
            const settled = { data: null, error: null, ...(queue[Math.min(index, queue.length - 1)] ?? {}) };
            return (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
              Promise.resolve(settled).then(resolve, reject);
          }
          return (...args: unknown[]) => {
            statement.calls.push({ method: String(property), args });
            return builder;
          };
        },
      },
    );
    return builder;
  };

  return {
    client: { from } as unknown as AdminSupabaseClient,
    statements,
    /** Statements of one table that called `method` (for example every `update` on social_accounts). */
    find: (table: string, method: string) =>
      statements.filter((item) => item.table === table && item.calls.some((call) => call.method === method)),
  };
}

function has(statement: Statement | undefined, method: string, ...args: unknown[]): boolean {
  return Boolean(
    statement?.calls.some((call) => call.method === method && JSON.stringify(call.args) === JSON.stringify(args)),
  );
}

const WORKSPACE = "aaaaaaaa-0000-4000-8000-000000000001";
const USER = "a0000000-0000-4000-8000-000000000001";
const ACCOUNT = "f0000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-11-30T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

const CAPABILITIES = { webhooks: true, publish: { text: true } };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.logActivity.mockResolvedValue(true);
  mocks.notify.mockResolvedValue({ ok: true, recipients: 2 });
  mocks.deriveCapabilities.mockReturnValue(CAPABILITIES);
  mocks.revokeAndDeleteCredentials.mockResolvedValue({ revoked: true });
});

// ---------------------------------------------------------------------------
// runRefreshTokens
// ---------------------------------------------------------------------------

function credential(expiresInMs: number, overrides: Record<string, unknown> = {}) {
  return {
    social_account_id: ACCOUNT,
    workspace_id: WORKSPACE,
    access_token_expires_at: new Date(NOW.getTime() + expiresInMs).toISOString(),
    last_refreshed_at: "2026-10-01T00:00:00.000Z",
    created_at: "2026-09-01T00:00:00.000Z",
    ...overrides,
  };
}

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: ACCOUNT,
    workspace_id: WORKSPACE,
    platform: "instagram",
    status: "active",
    display_name: "Fake Bakery",
    username: "fake_bakery",
    ...overrides,
  };
}

function refreshSetup(outcome: RefreshOutcome | Error, options: { expiresInMs?: number; account?: Record<string, unknown> } = {}) {
  const admin = fakeAdmin({
    social_account_credentials: [{ data: [credential(options.expiresInMs ?? DAY)] }],
    social_accounts: [{ data: [account(options.account)] }],
    workspaces: [{ data: { slug: "acme" } }],
    workspace_members: [{ data: [{ user_id: USER }, { user_id: "admin-user" }] }],
  });
  const refresh = vi.fn(async () => {
    if (outcome instanceof Error) throw outcome;
    return outcome;
  });
  const run = (isAvailable: () => boolean = () => true) =>
    runRefreshTokens({ runId: "run-1", elapsedMs: () => 0 }, { admin: admin.client, now: () => NOW, refresh, isAvailable });
  return { admin, refresh, run };
}

const authError = { code: "invalid_grant", category: "auth" } as unknown as Extract<RefreshOutcome, { status: "failed" }>["error"];

describe("runRefreshTokens", () => {
  it("only reads credentials that have an expiry inside the 14-day window", async () => {
    const { admin, run } = refreshSetup({ status: "not_due" });
    await run();
    const list = admin.statements.find((item) => item.table === "social_account_credentials");
    expect(has(list, "not", "access_token_expires_at", "is", null)).toBe(true);
    expect(has(list, "lte", "access_token_expires_at", new Date(NOW.getTime() + 14 * DAY).toISOString())).toBe(true);
    const accounts = admin.statements.find((item) => item.table === "social_accounts");
    expect(has(accounts, "in", "status", ["active", "expiring_soon"])).toBe(true);
  });

  it.each([
    [{ status: "refreshed", accessTokenExpiresAt: null } as RefreshOutcome, "refreshed"],
    [{ status: "not_due" } as RefreshOutcome, "notDue"],
    [{ status: "locked" } as RefreshOutcome, "locked"],
  ])("counts %j and tells nobody", async (outcome, counter) => {
    const { refresh, run } = refreshSetup(outcome);
    const stats = await run();
    expect(refresh).toHaveBeenCalledWith({ socialAccountId: ACCOUNT, workspaceId: WORKSPACE });
    expect(stats).toMatchObject({ checked: 1, [counter]: 1, needsReauth: 0, failed: 0, notifications: 0 });
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("notifies owners and admins once per stored token when the platform refuses the refresh", async () => {
    const { run } = refreshSetup({ status: "needs_reauth", error: authError });
    const stats = await run();

    expect(stats).toMatchObject({ needsReauth: 1, notifications: 2 });
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    const [recipients, payload] = mocks.notify.mock.calls[0] ?? [];
    expect(recipients).toEqual([USER, "admin-user"]);
    expect(payload).toMatchObject({
      workspaceId: WORKSPACE,
      type: "account.needs_reauth",
      severity: "error",
      title: "Instagram @fake_bakery needs to be reconnected",
      entityType: "social_account",
      entityId: ACCOUNT,
      actionUrl: "/w/acme/accounts",
      // Tied to the token that failed: a second run gives the same key, a reconnect a new one.
      dedupeKey: `account.needs_reauth:${ACCOUNT}:2026-10-01T00:00:00.000Z`,
    });
    expect(mocks.logActivity).toHaveBeenCalledWith(
      { workspaceId: WORKSPACE, actorId: null, actorType: "system" },
      "social_account.needs_reauth",
      { type: "social_account", id: ACCOUNT },
      { platform: "instagram", reason: "invalid_grant" },
    );
  });

  it("records a temporary failure in the audit log without changing the account or notifying", async () => {
    const networkError = { code: "timeout", category: "network" } as unknown as typeof authError;
    const { admin, run } = refreshSetup({ status: "failed", error: networkError });
    const stats = await run();
    expect(stats).toMatchObject({ failed: 1, needsReauth: 0 });
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.objectContaining({ actorType: "system" }),
      "social_account.token_refresh_failed",
      { type: "social_account", id: ACCOUNT },
      { platform: "instagram", category: "network", reason: "timeout" },
    );
    expect(admin.find("social_accounts", "update")).toHaveLength(0);
  });

  it("warns at 14 days when the connection cannot be renewed, and marks it expiring_soon", async () => {
    const { admin, run } = refreshSetup({ status: "not_supported" }, { expiresInMs: 10 * DAY, account: { platform: "linkedin", username: null } });
    const stats = await run();

    expect(stats).toMatchObject({ expiringSoon: 1, needsReauth: 0 });
    const update = admin.find("social_accounts", "update")[0];
    expect(has(update, "update", { status: "expiring_soon" })).toBe(true);
    expect(has(update, "eq", "workspace_id", WORKSPACE)).toBe(true);
    const payload = mocks.notify.mock.calls[0]?.[1];
    expect(payload).toMatchObject({ type: "account.expiring_soon", severity: "warning" });
    expect(payload.title).toBe("LinkedIn Fake Bakery must be reconnected within 10 days");
    expect(payload.dedupeKey).toMatch(/:14$/);
  });

  it("warns again at 3 days with a different dedupe key", async () => {
    const { admin, run } = refreshSetup(
      { status: "not_supported" },
      { expiresInMs: 2 * DAY, account: { platform: "linkedin", status: "expiring_soon" } },
    );
    await run();
    expect(admin.find("social_accounts", "update")).toHaveLength(0);
    expect(mocks.notify.mock.calls[0]?.[1].dedupeKey).toMatch(/:3$/);
  });

  it("asks for a reconnect once a token that cannot be renewed has expired", async () => {
    const { admin, run } = refreshSetup({ status: "not_supported" }, { expiresInMs: -DAY, account: { platform: "linkedin" } });
    const stats = await run();

    expect(stats).toMatchObject({ needsReauth: 1, expiringSoon: 0 });
    const update = admin.find("social_accounts", "update")[0];
    expect(update?.calls[0]?.args[0]).toMatchObject({ status: "needs_reauth" });
    expect(has(update, "eq", "id", ACCOUNT)).toBe(true);
    expect(has(update, "eq", "workspace_id", WORKSPACE)).toBe(true);
    expect(mocks.notify.mock.calls[0]?.[1]).toMatchObject({ type: "account.needs_reauth" });
  });

  it("skips a platform that is switched off", async () => {
    const { refresh, run } = refreshSetup({ status: "refreshed", accessTokenExpiresAt: null });
    const stats = await run(() => false);
    expect(stats).toMatchObject({ checked: 0, skipped: 1 });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("ignores an account row whose workspace differs from its credentials", async () => {
    const { refresh, run } = refreshSetup({ status: "not_due" }, { account: { workspace_id: "another-workspace" } });
    const stats = await run();
    expect(stats.checked).toBe(0);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("keeps going when one refresh throws", async () => {
    const { run } = refreshSetup(new Error("boom"));
    const stats = await run();
    expect(stats).toMatchObject({ checked: 1, failed: 1 });
  });

  it("stops before the time budget and says so", async () => {
    const { admin, refresh } = refreshSetup({ status: "not_due" });
    const stats = await runRefreshTokens(
      { runId: "run-1", elapsedMs: () => 10 * 60 * 1000 },
      { admin: admin.client, now: () => NOW, refresh, isAvailable: () => true },
    );
    expect(stats).toMatchObject({ checked: 0, stoppedEarly: true });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("fails the run when the credentials cannot be listed", async () => {
    const admin = fakeAdmin({ social_account_credentials: [{ error: { code: "XX000" } }] });
    await expect(
      runRefreshTokens({ runId: "run-1", elapsedMs: () => 0 }, { admin: admin.client, now: () => NOW }),
    ).rejects.toThrow(/could not be listed/);
  });
});

// ---------------------------------------------------------------------------
// runRefreshTokens: tokens without an expiry date
// ---------------------------------------------------------------------------

describe("runRefreshTokens: weekly check of tokens that never expire", () => {
  const pageCredential = (overrides: Record<string, unknown> = {}) =>
    credential(0, { access_token_expires_at: null, last_refreshed_at: "2026-10-01T00:00:00.000Z", ...overrides });
  const pageAccount = (overrides: Record<string, unknown> = {}) =>
    account({ platform: "facebook", username: null, metadata: { category: "Bakery" }, ...overrides });

  function checkSetup(options: {
    credential?: Record<string, unknown>;
    account?: Record<string, unknown>;
    check?: () => Promise<void>;
    elapsedMs?: () => number;
  } = {}) {
    const admin = fakeAdmin({
      // First scan (tokens that expire soon): nothing. Second scan: the Page token.
      social_account_credentials: [{ data: [] }, { data: [pageCredential(options.credential)] }],
      social_accounts: [{ data: [pageAccount(options.account)] }, {}],
      workspaces: [{ data: { slug: "acme" } }],
      workspace_members: [{ data: [{ user_id: USER }, { user_id: "admin-user" }] }],
    });
    const checkToken = vi.fn(options.check ?? (async () => undefined));
    const refresh = vi.fn();
    const run = () =>
      runRefreshTokens(
        { runId: "run-1", elapsedMs: options.elapsedMs ?? (() => 0) },
        { admin: admin.client, now: () => NOW, refresh, isAvailable: () => true, checkToken },
      );
    return { admin, checkToken, refresh, run };
  }

  it("test-calls an active Page token and records when it was checked", async () => {
    const { admin, checkToken, refresh, run } = checkSetup();
    const stats = await run();

    expect(checkToken).toHaveBeenCalledTimes(1);
    expect(checkToken).toHaveBeenCalledWith({ socialAccountId: ACCOUNT, workspaceId: WORKSPACE, platform: "facebook" });
    expect(stats).toMatchObject({ tokensChecked: 1, tokensInvalid: 0, tokenChecksInconclusive: 0, needsReauth: 0, notifications: 0 });
    // Never handed to the refresh path: there is nothing to refresh.
    expect(refresh).not.toHaveBeenCalled();

    const scan = admin.statements.filter((item) => item.table === "social_account_credentials")[1];
    expect(has(scan, "is", "access_token_expires_at", null)).toBe(true);
    const accounts = admin.statements.find((item) => item.table === "social_accounts");
    expect(has(accounts, "eq", "status", "active")).toBe(true);
    expect(has(accounts, "in", "platform", ["facebook"])).toBe(true);

    const stamp = admin.find("social_accounts", "update")[0];
    // The other metadata is kept; the account's status is not touched.
    expect(stamp?.calls[0]?.args[0]).toEqual({ metadata: { category: "Bakery", tokenCheckedAt: NOW.toISOString() } });
    expect(has(stamp, "eq", "id", ACCOUNT)).toBe(true);
    expect(has(stamp, "eq", "workspace_id", WORKSPACE)).toBe(true);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it.each([
    ["it was checked less than a week ago", { account: { metadata: { tokenCheckedAt: new Date(NOW.getTime() - 6 * DAY).toISOString() } } }],
    ["it was connected less than a week ago", { credential: { last_refreshed_at: new Date(NOW.getTime() - 2 * DAY).toISOString() } }],
  ])("does not call the platform when %s", async (_label, options) => {
    const { admin, checkToken, run } = checkSetup(options);
    const stats = await run();
    expect(checkToken).not.toHaveBeenCalled();
    expect(stats).toMatchObject({ tokensChecked: 0 });
    expect(admin.find("social_accounts", "update")).toHaveLength(0);
  });

  it("checks again once the last check is a week old", async () => {
    const { checkToken, run } = checkSetup({
      account: { metadata: { tokenCheckedAt: new Date(NOW.getTime() - 8 * DAY).toISOString() } },
    });
    expect(await run()).toMatchObject({ tokensChecked: 1 });
    expect(checkToken).toHaveBeenCalledTimes(1);
  });

  it("marks the account needs_reauth and notifies exactly like a refused refresh on an auth error", async () => {
    const { admin, run } = checkSetup({
      check: async () => {
        throw Object.assign(new Error("token revoked"), { category: "auth", code: "190" });
      },
    });
    const stats = await run();

    expect(stats).toMatchObject({ tokensChecked: 1, tokensInvalid: 1, needsReauth: 1, notifications: 2 });
    const update = admin.find("social_accounts", "update")[0];
    expect(update?.calls[0]?.args[0]).toMatchObject({ status: "needs_reauth", last_error: expect.stringContaining("Reconnect") });
    expect(update?.calls[0]?.args[0]).not.toHaveProperty("metadata");
    expect(has(update, "eq", "id", ACCOUNT)).toBe(true);
    expect(has(update, "eq", "workspace_id", WORKSPACE)).toBe(true);

    expect(mocks.notify).toHaveBeenCalledTimes(1);
    const [recipients, payload] = mocks.notify.mock.calls[0] ?? [];
    expect(recipients).toEqual([USER, "admin-user"]);
    expect(payload).toMatchObject({
      workspaceId: WORKSPACE,
      type: "account.needs_reauth",
      severity: "error",
      title: "Facebook Fake Bakery needs to be reconnected",
      entityType: "social_account",
      entityId: ACCOUNT,
      actionUrl: "/w/acme/accounts",
      dedupeKey: `account.needs_reauth:${ACCOUNT}:2026-10-01T00:00:00.000Z`,
      email: true,
    });
    expect(mocks.logActivity).toHaveBeenCalledWith(
      { workspaceId: WORKSPACE, actorId: null, actorType: "system" },
      "social_account.needs_reauth",
      { type: "social_account", id: ACCOUNT },
      { platform: "facebook", reason: "190" },
    );
  });

  it.each(["network", "rate_limit", "platform", "unknown"])("changes nothing on a %s error", async (category) => {
    const { admin, run } = checkSetup({
      check: async () => {
        throw Object.assign(new Error("no answer"), { category });
      },
    });
    const stats = await run();

    expect(stats).toMatchObject({ tokensChecked: 1, tokensInvalid: 0, tokenChecksInconclusive: 1, needsReauth: 0 });
    // Not stamped either: the check is simply tried again on a later run.
    expect(admin.find("social_accounts", "update")).toHaveLength(0);
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("ignores an account row whose workspace differs from its credentials", async () => {
    const { checkToken, run } = checkSetup({ account: { workspace_id: "another-workspace" } });
    expect(await run()).toMatchObject({ tokensChecked: 0 });
    expect(checkToken).not.toHaveBeenCalled();
  });

  it("skips a platform that has no token check", async () => {
    const { checkToken, run } = checkSetup({ account: { platform: "telegram" } });
    expect(await run()).toMatchObject({ tokensChecked: 0 });
    expect(checkToken).not.toHaveBeenCalled();
  });

  it("stays inside the time budget", async () => {
    const { checkToken, run } = checkSetup({ elapsedMs: () => 10 * 60 * 1000 });
    const stats = await run();
    expect(stats).toMatchObject({ tokensChecked: 0, stoppedEarly: true });
    expect(checkToken).not.toHaveBeenCalled();
  });

  it("uses the platform's own check with the account's stored credentials by default", async () => {
    const context = { socialAccountId: ACCOUNT, platform: "facebook" };
    mocks.getAdapterContext.mockResolvedValue(context);
    const admin = fakeAdmin({
      social_account_credentials: [{ data: [] }, { data: [pageCredential()] }],
      social_accounts: [{ data: [pageAccount()] }, {}],
    });
    const stats = await runRefreshTokens(
      { runId: "run-1", elapsedMs: () => 0 },
      { admin: admin.client, now: () => NOW, isAvailable: () => true },
    );
    expect(mocks.getAdapterContext).toHaveBeenCalledWith({ socialAccountId: ACCOUNT, workspaceId: WORKSPACE }, expect.anything());
    expect(mocks.checkFacebookPageToken).toHaveBeenCalledWith(context);
    expect(stats).toMatchObject({ tokensChecked: 1, tokensInvalid: 0 });
  });
});

// ---------------------------------------------------------------------------
// saveConnectedAccounts
// ---------------------------------------------------------------------------

function tokenSet(label: string, scopes: string[] = ["pages_manage_posts"]): TokenSet {
  return { label, scopes, accessToken: { reveal: () => `SECRET-${label}` } } as unknown as TokenSet;
}

function page(id: string, overrides: Partial<ConnectableAccount> = {}): ConnectableAccount {
  return {
    externalAccountId: id,
    accountType: "page",
    displayName: `Page ${id}`,
    username: null,
    avatarUrl: "https://cdn.example.test/a.jpg",
    profileUrl: "javascript:alert(1)",
    metadata: { category: "Test" },
    tokens: null,
    unavailableReason: null,
    ...overrides,
  };
}

describe("saveConnectedAccounts", () => {
  const input = { workspaceId: WORKSPACE, userId: USER, platform: "facebook" as const };

  it("inserts a new account, stores the account's own token and subscribes webhooks", async () => {
    const pageToken = tokenSet("page", ["pages_manage_posts", "pages_manage_metadata"]);
    const admin = fakeAdmin({ social_accounts: [{ data: null }, { data: { id: ACCOUNT, display_name: "Page 1001" } }] });

    const result = await saveConnectedAccounts(
      { ...input, loginTokens: tokenSet("login"), accounts: [page("1001", { tokens: pageToken })] },
      { admin: admin.client },
    );

    expect(result).toEqual({
      saved: [{ id: ACCOUNT, externalAccountId: "1001", displayName: "Page 1001", reconnected: false }],
      failed: 0,
    });
    const inserted = admin.find("social_accounts", "insert")[0]?.calls[0]?.args[0];
    expect(inserted).toMatchObject({
      workspace_id: WORKSPACE,
      platform: "facebook",
      external_account_id: "1001",
      status: "active",
      connected_by: USER,
      granted_scopes: ["pages_manage_posts", "pages_manage_metadata"],
      capabilities: CAPABILITIES,
      avatar_url: "https://cdn.example.test/a.jpg",
      // Not an https address: dropped.
      profile_url: null,
    });
    expect(JSON.stringify(inserted)).not.toContain("SECRET");
    expect(mocks.deriveCapabilities).toHaveBeenCalledWith("facebook", pageToken.scopes);
    expect(mocks.storeCredentials).toHaveBeenCalledWith(
      { socialAccountId: ACCOUNT, workspaceId: WORKSPACE, tokens: pageToken },
      expect.anything(),
    );
    expect(mocks.subscribeFacebook).toHaveBeenCalledWith(
      expect.objectContaining({ socialAccountId: ACCOUNT, externalAccountId: "1001", accessToken: pageToken.accessToken }),
    );
    expect(mocks.logActivity).toHaveBeenCalledWith(
      { workspaceId: WORKSPACE, actorId: USER, actorType: "user" },
      "social_account.connected",
      { type: "social_account", id: ACCOUNT },
      expect.objectContaining({ platform: "facebook" }),
    );
  });

  it("reconnects an existing account without touching its display name", async () => {
    const admin = fakeAdmin({ social_accounts: [{ data: { id: ACCOUNT, display_name: "Renamed by a member" } }, {}] });
    const login = tokenSet("login");

    const result = await saveConnectedAccounts({ ...input, loginTokens: login, accounts: [page("1001")] }, { admin: admin.client });

    expect(result.saved[0]).toMatchObject({ id: ACCOUNT, displayName: "Renamed by a member", reconnected: true });
    const update = admin.find("social_accounts", "update")[0];
    expect(update?.calls[0]?.args[0]).not.toHaveProperty("display_name");
    expect(update?.calls[0]?.args[0]).toMatchObject({ status: "active", last_error: null });
    expect(has(update, "eq", "workspace_id", WORKSPACE)).toBe(true);
    expect(admin.find("social_accounts", "insert")).toHaveLength(0);
    // No token of its own: the login's token set is stored.
    expect(mocks.storeCredentials.mock.calls[0]?.[0]).toMatchObject({ tokens: login });
    expect(mocks.logActivity.mock.calls[0]?.[1]).toBe("social_account.reconnected");
  });

  it("removes a new account again when its credentials cannot be stored", async () => {
    mocks.storeCredentials.mockRejectedValue(new Error("encrypt failed"));
    const admin = fakeAdmin({ social_accounts: [{ data: null }, { data: { id: ACCOUNT, display_name: "Page" } }, {}] });

    const result = await saveConnectedAccounts(
      { ...input, loginTokens: tokenSet("login"), accounts: [page("1001")] },
      { admin: admin.client },
    );

    expect(result).toEqual({ saved: [], failed: 1 });
    const removal = admin.find("social_accounts", "delete")[0];
    expect(has(removal, "eq", "id", ACCOUNT)).toBe(true);
    expect(has(removal, "eq", "workspace_id", WORKSPACE)).toBe(true);
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("never saves an account the platform marked as unavailable", async () => {
    const admin = fakeAdmin({});
    const result = await saveConnectedAccounts(
      { ...input, loginTokens: tokenSet("login"), accounts: [page("1003", { unavailableReason: "No permission." })] },
      { admin: admin.client },
    );
    expect(result).toEqual({ saved: [], failed: 0 });
    expect(admin.statements).toHaveLength(0);
  });

  it("keeps the account when the webhook subscription fails", async () => {
    mocks.subscribeFacebook.mockRejectedValue(new Error("graph down"));
    const admin = fakeAdmin({ social_accounts: [{ data: null }, { data: { id: ACCOUNT, display_name: "Page" } }] });
    const result = await saveConnectedAccounts(
      { ...input, loginTokens: tokenSet("login"), accounts: [page("1001")] },
      { admin: admin.client },
    );
    expect(result.saved).toHaveLength(1);
    expect(result.failed).toBe(0);
    expect(mocks.logger.warn).toHaveBeenCalledWith("accounts.webhook_subscribe_failed", expect.anything());
    // The accounts page shows the note; the account itself stays active.
    const note = admin.find("social_accounts", "update")[0];
    expect(note?.calls[0]?.args[0]).toEqual({
      last_error: WEBHOOK_SUBSCRIBE_FAILED_MESSAGE,
      metadata: { category: "Test", webhookSubscription: "failed" },
    });
    expect(note?.calls[0]?.args[0]).not.toHaveProperty("status");
    expect(has(note, "eq", "id", ACCOUNT)).toBe(true);
    expect(has(note, "eq", "workspace_id", WORKSPACE)).toBe(true);
    expect(mocks.logActivity.mock.calls[0]?.[1]).toBe("social_account.connected");
  });

  it("writes no note when the subscription works", async () => {
    const admin = fakeAdmin({ social_accounts: [{ data: null }, { data: { id: ACCOUNT, display_name: "Page" } }] });
    await saveConnectedAccounts({ ...input, loginTokens: tokenSet("login"), accounts: [page("1001")] }, { admin: admin.client });
    expect(mocks.subscribeFacebook).toHaveBeenCalledTimes(1);
    expect(admin.find("social_accounts", "update")).toHaveLength(0);
  });

  it("subscribes again when an account is reconnected, with the new credentials", async () => {
    const fresh = tokenSet("fresh");
    const admin = fakeAdmin({ social_accounts: [{ data: { id: ACCOUNT, display_name: "Page" } }, {}] });
    await saveConnectedAccounts(
      { ...input, loginTokens: tokenSet("login"), accounts: [page("1001", { tokens: fresh })] },
      { admin: admin.client },
    );
    expect(mocks.subscribeFacebook).toHaveBeenCalledWith(
      expect.objectContaining({ socialAccountId: ACCOUNT, workspaceId: WORKSPACE, accessToken: fresh.accessToken }),
    );
  });

  it("uses the Instagram helper for an Instagram account and none for a platform without one", async () => {
    const instagram = fakeAdmin({ social_accounts: [{ data: null }, { data: { id: ACCOUNT, display_name: "IG" } }] });
    await saveConnectedAccounts(
      { ...input, platform: "instagram", loginTokens: tokenSet("login"), accounts: [page("1784", { accountType: "business" })] },
      { admin: instagram.client },
    );
    expect(mocks.subscribeInstagram).toHaveBeenCalledWith(expect.objectContaining({ platform: "instagram", externalAccountId: "1784" }));
    expect(mocks.subscribeFacebook).not.toHaveBeenCalled();

    vi.clearAllMocks();
    mocks.deriveCapabilities.mockReturnValue(CAPABILITIES);
    const youtube = fakeAdmin({ social_accounts: [{ data: null }, { data: { id: ACCOUNT, display_name: "YT" } }] });
    const result = await saveConnectedAccounts(
      { ...input, platform: "youtube", loginTokens: tokenSet("login"), accounts: [page("UC1", { accountType: "channel" })] },
      { admin: youtube.client },
    );
    expect(result.saved).toHaveLength(1);
    expect(mocks.subscribeFacebook).not.toHaveBeenCalled();
    expect(mocks.subscribeInstagram).not.toHaveBeenCalled();
    expect(youtube.find("social_accounts", "update")).toHaveLength(0);
  });

  it("does not subscribe when the granted scopes do not allow webhooks", async () => {
    mocks.deriveCapabilities.mockReturnValue({ ...CAPABILITIES, webhooks: false });
    const admin = fakeAdmin({ social_accounts: [{ data: null }, { data: { id: ACCOUNT, display_name: "Page" } }] });
    await saveConnectedAccounts({ ...input, loginTokens: tokenSet("login"), accounts: [page("1001")] }, { admin: admin.client });
    expect(mocks.subscribeFacebook).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// disconnectAccount / deleteMetaUserData
// ---------------------------------------------------------------------------

describe("disconnectAccount", () => {
  it("revokes, deletes the credentials, marks the account and cancels its pending jobs", async () => {
    const admin = fakeAdmin({ social_accounts: [{}], scheduled_posts: [{ data: [{ id: "job-1" }, { id: "job-2" }] }] });
    const result = await disconnectAccount(
      { workspaceId: WORKSPACE, accountId: ACCOUNT, platform: "youtube" },
      { admin: admin.client },
    );

    expect(result).toEqual({ ok: true, revoked: true, cancelledJobs: 2 });
    expect(mocks.revokeAndDeleteCredentials).toHaveBeenCalledWith(
      { socialAccountId: ACCOUNT, workspaceId: WORKSPACE },
      expect.anything(),
    );
    const update = admin.find("social_accounts", "update")[0];
    expect(update?.calls[0]?.args[0]).toMatchObject({ status: "disconnected", token_expires_at: null });
    expect(has(update, "eq", "workspace_id", WORKSPACE)).toBe(true);
    const jobs = admin.find("scheduled_posts", "update")[0];
    expect(has(jobs, "eq", "social_account_id", ACCOUNT)).toBe(true);
    expect(has(jobs, "eq", "workspace_id", WORKSPACE)).toBe(true);
    expect(has(jobs, "in", "status", ["pending", "retry_wait"])).toBe(true);
    expect(mocks.unsubscribeFacebook).not.toHaveBeenCalled();
  });

  it("still disconnects a Facebook Page when the webhook cannot be unsubscribed", async () => {
    mocks.getAdapterContext.mockRejectedValue(new Error("needs reauth"));
    mocks.revokeAndDeleteCredentials.mockResolvedValue({ revoked: false });
    const admin = fakeAdmin({ social_accounts: [{}], scheduled_posts: [{ data: [] }] });
    const result = await disconnectAccount(
      { workspaceId: WORKSPACE, accountId: ACCOUNT, platform: "facebook" },
      { admin: admin.client },
    );
    expect(result).toEqual({ ok: true, revoked: false, cancelledJobs: 0 });
  });

  it("reports failure and leaves the account alone when the credentials cannot be deleted", async () => {
    mocks.revokeAndDeleteCredentials.mockRejectedValue(new Error("db down"));
    const admin = fakeAdmin({});
    const result = await disconnectAccount(
      { workspaceId: WORKSPACE, accountId: ACCOUNT, platform: "youtube" },
      { admin: admin.client },
    );
    expect(result).toEqual({ ok: false, revoked: false, cancelledJobs: 0 });
    expect(admin.find("social_accounts", "update")).toHaveLength(0);
  });
});

describe("deleteMetaUserData", () => {
  it("deletes the credentials of every matching Meta account, each in its own workspace", async () => {
    const rows = [
      { id: ACCOUNT, workspace_id: WORKSPACE, platform: "instagram" },
      { id: "other-account", workspace_id: "other-workspace", platform: "instagram" },
    ];
    const admin = fakeAdmin({
      // Two lookups (by account id, by login id), then the updates.
      social_accounts: [{ data: rows }, { data: [rows[0]] }, {}],
      scheduled_posts: [{ data: [] }],
    });

    const result = await deleteMetaUserData({ userId: "17840000000000001", confirmationCode: "abc123" }, { admin: admin.client });

    expect(result).toEqual({ accounts: 2, deletedRows: 0 });
    // By its own id only an Instagram account is matched: there the user IS the account.
    const lookup = admin.statements[0];
    expect(has(lookup, "eq", "platform", "instagram")).toBe(true);
    expect(has(lookup, "in", "platform", ["facebook", "instagram"])).toBe(false);
    expect(has(lookup, "eq", "external_account_id", "17840000000000001")).toBe(true);
    expect(mocks.deleteCredentials).toHaveBeenCalledWith({ socialAccountId: ACCOUNT, workspaceId: WORKSPACE }, expect.anything());
    expect(mocks.deleteCredentials).toHaveBeenCalledWith(
      { socialAccountId: "other-account", workspaceId: "other-workspace" },
      expect.anything(),
    );
    expect(mocks.logActivity).toHaveBeenCalledWith(
      { workspaceId: "other-workspace", actorId: null, actorType: "webhook" },
      "social_account.data_deletion_requested",
      { type: "social_account", id: "other-account" },
      { platform: "instagram", confirmationCode: "abc123" },
    );
  });

  it("finds Facebook Pages by the login id recorded when they were connected", async () => {
    const admin = fakeAdmin({
      social_accounts: [{ data: [] }, { data: [{ id: ACCOUNT, workspace_id: WORKSPACE, platform: "facebook" }] }, {}],
      scheduled_posts: [{ data: [] }],
    });
    const result = await deleteMetaUserData({ userId: "5000000000000001", confirmationCode: "abc123" }, { admin: admin.client });

    expect(result.accounts).toBe(1);
    const byLogin = admin.statements[1];
    expect(has(byLogin, "in", "platform", ["facebook", "instagram"])).toBe(true);
    expect(has(byLogin, "filter", "metadata->>metaUserId", "eq", "5000000000000001")).toBe(true);
    expect(mocks.deleteCredentials).toHaveBeenCalledWith({ socialAccountId: ACCOUNT, workspaceId: WORKSPACE }, expect.anything());
  });

  it("never matches a Facebook Page by its own id: a Page id is not a user id", async () => {
    // A Page whose external_account_id equals the signed user id exists, but the only lookup
    // by that id is limited to Instagram, and no account recorded this login id.
    const admin = fakeAdmin({ social_accounts: [{ data: [] }, { data: [] }] });

    const result = await deleteMetaUserData({ userId: "123456789", confirmationCode: "abc123" }, { admin: admin.client });

    expect(result).toEqual({ accounts: 0, deletedRows: 0 });
    const lookups = admin.statements.filter((item) => item.table === "social_accounts");
    expect(lookups).toHaveLength(2);
    const byAccountId = lookups.filter((item) => has(item, "eq", "external_account_id", "123456789"));
    expect(byAccountId).toHaveLength(1);
    expect(has(byAccountId[0], "eq", "platform", "instagram")).toBe(true);
    // The other lookup reaches Facebook rows only through the recorded login id.
    expect(has(lookups[1], "filter", "metadata->>metaUserId", "eq", "123456789")).toBe(true);
    expect(has(lookups[1], "eq", "external_account_id", "123456789")).toBe(false);
    expect(mocks.deleteCredentials).not.toHaveBeenCalled();
  });

  it("deletes the comments, conversations, analytics and webhook payloads fetched for each account, in its own workspace", async () => {
    const rows = [
      { id: ACCOUNT, workspace_id: WORKSPACE, platform: "facebook" },
      { id: "other-account", workspace_id: "other-workspace", platform: "instagram" },
    ];
    const counted = (count: number) => [{ count } as unknown as Result];
    const admin = fakeAdmin({
      // Both through the login id recorded when they were connected.
      social_accounts: [{ data: [] }, { data: rows }, {}],
      comments: counted(7),
      conversations: counted(2),
      analytics_snapshots: counted(30),
      webhook_events: counted(1),
      scheduled_posts: [{ data: [] }],
    });

    const result = await deleteMetaUserData({ userId: "1", confirmationCode: "c" }, { admin: admin.client });

    expect(result).toEqual({ accounts: 2, deletedRows: 80 });
    for (const table of ["comments", "conversations", "analytics_snapshots", "webhook_events"]) {
      const deletes = admin.find(table, "delete");
      expect(deletes).toHaveLength(2);
      expect(has(deletes[0], "eq", "workspace_id", WORKSPACE)).toBe(true);
      expect(has(deletes[0], "eq", "social_account_id", ACCOUNT)).toBe(true);
      // The second account is deleted with its own workspace id, taken from its own row.
      expect(has(deletes[1], "eq", "workspace_id", "other-workspace")).toBe(true);
      expect(has(deletes[1], "eq", "social_account_id", "other-account")).toBe(true);
    }
    // Messages go with their conversation (foreign key cascade): no statement of their own.
    expect(admin.statements.some((item) => item.table === "messages")).toBe(false);
    // The account row itself stays, disconnected.
    expect(admin.find("social_accounts", "delete")).toHaveLength(0);
    expect(admin.find("social_accounts", "update")[0]?.calls[0]?.args[0]).toMatchObject({ status: "disconnected" });
  });

  it("gives no confirmation when fetched data cannot be deleted, and keeps the credentials for a retry", async () => {
    const admin = fakeAdmin({
      social_accounts: [{ data: [{ id: ACCOUNT, workspace_id: WORKSPACE, platform: "facebook" }] }, { data: [] }],
      conversations: [{ error: { code: "23503" } }],
    });
    await expect(deleteMetaUserData({ userId: "1", confirmationCode: "c" }, { admin: admin.client })).rejects.toThrow(/conversations/);
    expect(mocks.deleteCredentials).not.toHaveBeenCalled();
    expect(admin.find("social_accounts", "update")).toHaveLength(0);
    expect(mocks.logger.error).toHaveBeenCalledWith(
      "accounts.data_deletion_failed",
      expect.objectContaining({ table: "conversations", code: "23503" }),
    );
  });

  it("does nothing, successfully, when no account matches", async () => {
    const admin = fakeAdmin({ social_accounts: [{ data: [] }] });
    expect(await deleteMetaUserData({ userId: "1", confirmationCode: "c" }, { admin: admin.client })).toEqual({
      accounts: 0,
      deletedRows: 0,
    });
    expect(mocks.deleteCredentials).not.toHaveBeenCalled();
    expect(admin.find("comments", "delete")).toHaveLength(0);
  });

  it("throws when the accounts cannot be read, so no confirmation is given", async () => {
    const admin = fakeAdmin({ social_accounts: [{ error: { code: "XX000" } }] });
    await expect(deleteMetaUserData({ userId: "1", confirmationCode: "c" }, { admin: admin.client })).rejects.toThrow();
  });
});
