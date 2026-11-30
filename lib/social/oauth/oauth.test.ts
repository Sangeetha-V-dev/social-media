// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

import { logger } from "@/lib/logger";

import { SocialApiError } from "../errors";
import { FakeDatabase } from "../testing/fake-admin";
import { fakeTokenSet, installSocialTestEnv } from "../testing/test-env";
import { Secret, type ConnectableAccount, type SocialAdapter, type TokenSet } from "../types";

import { computeCodeChallenge, hashState } from "./pkce";
import { OAUTH_STATE_TTL_SECONDS, consumeOAuthState, createOAuthState } from "./state";
import {
  REFRESH_LOCK_SECONDS,
  clearPendingConnection,
  deleteCredentials,
  getAdapterContext,
  loadCredentials,
  loadPendingConnection,
  refreshCredentials,
  revokeAndDeleteCredentials,
  savePendingConnection,
  storeCredentials,
} from "./tokens";

installSocialTestEnv();

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_USER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const T0 = new Date("2026-11-29T12:00:00.000Z");

let db: FakeDatabase;
let clock: Date;
const now = () => clock;
const advance = (seconds: number) => {
  clock = new Date(clock.getTime() + seconds * 1000);
};

beforeEach(() => {
  db = new FakeDatabase();
  clock = T0;
  db.now = now;
  vi.spyOn(logger, "warn").mockImplementation(() => undefined);
});

describe("oauth state", () => {
  const deps = () => ({ admin: db.asAdmin(), now });

  it("stores only the hash, an encrypted verifier and a 10-minute expiry", async () => {
    const created = await createOAuthState(
      { userId: USER, workspaceId: WORKSPACE, platform: "youtube", usePkce: true, redirectTo: "/w/acme/accounts" },
      deps(),
    );
    const row = db.find("oauth_states", { state_hash: hashState(created.state) })!;
    expect(row).toBeDefined();
    expect(JSON.stringify(row)).not.toContain(created.state);
    expect(row.code_verifier_ciphertext).toMatch(/^v1\./);
    expect(row.redirect_to).toBe("/w/acme/accounts");
    expect(created.expiresAt.getTime() - T0.getTime()).toBe(OAUTH_STATE_TTL_SECONDS * 1000);

    const consumed = await consumeOAuthState({ state: created.state, userId: USER, platform: "youtube" }, deps());
    expect(consumed).toMatchObject({ ok: true, workspaceId: WORKSPACE, userId: USER, redirectTo: "/w/acme/accounts" });
    if (!consumed.ok) throw new Error("expected ok");
    expect(computeCodeChallenge(consumed.codeVerifier!)).toBe(created.codeChallenge);
  });

  it("creates no verifier without PKCE and drops unsafe redirect targets", async () => {
    for (const redirectTo of ["https://evil.example", "//evil.example", "/ok\\evil"]) {
      const created = await createOAuthState(
        { userId: USER, workspaceId: WORKSPACE, platform: "facebook", usePkce: false, redirectTo },
        deps(),
      );
      expect(created.codeChallenge).toBeNull();
      const row = db.find("oauth_states", { state_hash: hashState(created.state) })!;
      expect(row.code_verifier_ciphertext).toBeNull();
      expect(row.redirect_to).toBeNull();
    }
  });

  it("rejects a wrong, expired or reused state", async () => {
    const created = await createOAuthState({ userId: USER, workspaceId: WORKSPACE, platform: "facebook", usePkce: false }, deps());
    const input = { state: created.state, userId: USER, platform: "facebook" } as const;

    expect(await consumeOAuthState({ ...input, state: "x".repeat(43) }, deps())).toEqual({ ok: false, reason: "not_found" });
    expect(await consumeOAuthState({ ...input, state: "short" }, deps())).toEqual({ ok: false, reason: "not_found" });

    expect((await consumeOAuthState(input, deps())).ok).toBe(true);
    expect(await consumeOAuthState(input, deps())).toEqual({ ok: false, reason: "already_used" });

    const late = await createOAuthState({ userId: USER, workspaceId: WORKSPACE, platform: "facebook", usePkce: false }, deps());
    advance(OAUTH_STATE_TTL_SECONDS);
    expect(await consumeOAuthState({ ...input, state: late.state }, deps())).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects another user or platform and burns the state", async () => {
    const first = await createOAuthState({ userId: USER, workspaceId: WORKSPACE, platform: "facebook", usePkce: false }, deps());
    expect(await consumeOAuthState({ state: first.state, userId: OTHER_USER, platform: "facebook" }, deps())).toEqual({
      ok: false,
      reason: "user_mismatch",
    });
    // The rightful user cannot use it afterwards either: it was consumed.
    expect(await consumeOAuthState({ state: first.state, userId: USER, platform: "facebook" }, deps())).toEqual({
      ok: false,
      reason: "already_used",
    });

    const second = await createOAuthState({ userId: USER, workspaceId: WORKSPACE, platform: "facebook", usePkce: false }, deps());
    expect(await consumeOAuthState({ state: second.state, userId: USER, platform: "instagram" }, deps())).toEqual({
      ok: false,
      reason: "platform_mismatch",
    });
  });

  it("lets only one of two simultaneous callbacks win", async () => {
    const created = await createOAuthState({ userId: USER, workspaceId: WORKSPACE, platform: "facebook", usePkce: false }, deps());
    const input = { state: created.state, userId: USER, platform: "facebook" } as const;
    const results = await Promise.all([consumeOAuthState(input, deps()), consumeOAuthState(input, deps())]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
  });
});

describe("token store", () => {
  let refreshToken: ReturnType<typeof vi.fn<(credentials: unknown) => Promise<TokenSet>>>;
  let revoke: ReturnType<typeof vi.fn<() => Promise<void>>>;

  const adapter = () => ({ platform: "youtube", refreshToken, revoke }) as unknown as SocialAdapter;
  const deps = () => ({ admin: db.asAdmin(), now, getAdapter: adapter });
  const ref = { socialAccountId: ACCOUNT, workspaceId: WORKSPACE };

  function seedAccount(platform = "youtube", status = "active") {
    db.seed("social_accounts", {
      id: ACCOUNT,
      workspace_id: WORKSPACE,
      platform,
      external_account_id: "UC_fake_channel_0001",
      status,
      granted_scopes: ["scope.a"],
      metadata: { title: "Fake channel" },
    });
  }

  async function seedTokens(expiresInSeconds: number | null, refresh: string | null = "FAKE-REFRESH-1") {
    await storeCredentials(
      {
        ...ref,
        tokens: fakeTokenSet({
          accessToken: new Secret("FAKE-ACCESS-1"),
          refreshToken: refresh === null ? null : new Secret(refresh),
          accessTokenExpiresAt: expiresInSeconds === null ? null : new Date(clock.getTime() + expiresInSeconds * 1000),
        }),
      },
      deps(),
    );
  }

  const credentialRow = () => db.find("social_account_credentials", { social_account_id: ACCOUNT })!;

  beforeEach(() => {
    refreshToken = vi.fn(async () =>
      fakeTokenSet({
        accessToken: new Secret("FAKE-ACCESS-2"),
        accessTokenExpiresAt: new Date(clock.getTime() + 3600_000),
      }),
    );
    revoke = vi.fn(async () => undefined);
  });

  it("stores ciphertext only and loads it back", async () => {
    seedAccount();
    await seedTokens(3600);
    const row = credentialRow();
    expect(row.access_token_ciphertext).toMatch(/^v[0-9]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(row.refresh_token_ciphertext).toMatch(/^v1\./);
    expect(row.key_version).toBe(1);
    expect(JSON.stringify(row)).not.toContain("FAKE-ACCESS-1");
    expect(db.find("social_accounts", { id: ACCOUNT })!.token_expires_at).toBe(row.access_token_expires_at);

    const loaded = await loadCredentials(ref, deps());
    expect(loaded.accessToken.reveal()).toBe("FAKE-ACCESS-1");
    expect(loaded.refreshToken?.reveal()).toBe("FAKE-REFRESH-1");
    expect(JSON.stringify(loaded)).not.toContain("FAKE-ACCESS-1");
  });

  it("does not load credentials through another workspace", async () => {
    seedAccount();
    await seedTokens(3600);
    await expect(loadCredentials({ ...ref, workspaceId: "99999999-9999-4999-8999-999999999999" }, deps())).rejects.toMatchObject({
      category: "auth",
      code: "credentials_missing",
    });
  });

  it("uses a fresh token without calling the platform", async () => {
    seedAccount();
    await seedTokens(3600);
    const ctx = await getAdapterContext(ref, deps());
    expect(ctx.accessToken.reveal()).toBe("FAKE-ACCESS-1");
    expect(ctx).toMatchObject({ platform: "youtube", externalAccountId: "UC_fake_channel_0001", grantedScopes: ["scope.a"] });
    expect(refreshToken).not.toHaveBeenCalled();
  });

  it("refreshes a token that is close to expiry and keeps the old refresh token", async () => {
    seedAccount();
    await seedTokens(120);
    const ctx = await getAdapterContext(ref, deps());
    expect(ctx.accessToken.reveal()).toBe("FAKE-ACCESS-2");
    expect(refreshToken).toHaveBeenCalledTimes(1);
    const row = credentialRow();
    expect(row.refresh_locked_until).toBeNull();
    expect(row.refresh_failure_count).toBe(0);
    expect(row.last_refreshed_at).toBe(clock.toISOString());
    expect((await loadCredentials(ref, deps())).refreshToken?.reveal()).toBe("FAKE-REFRESH-1");
  });

  it("stores a rotated refresh token", async () => {
    seedAccount();
    await seedTokens(120);
    refreshToken.mockResolvedValueOnce(
      fakeTokenSet({
        accessToken: new Secret("FAKE-ACCESS-2"),
        refreshToken: new Secret("FAKE-REFRESH-2"),
        accessTokenExpiresAt: new Date(clock.getTime() + 3600_000),
      }),
    );
    expect((await refreshCredentials(ref, deps())).status).toBe("refreshed");
    expect((await loadCredentials(ref, deps())).refreshToken?.reveal()).toBe("FAKE-REFRESH-2");
  });

  it("never uses a refresh token twice when two workers refresh at once", async () => {
    seedAccount();
    await seedTokens(120);
    let release: (value: TokenSet) => void = () => undefined;
    refreshToken.mockImplementationOnce(() => new Promise<TokenSet>((resolve) => (release = resolve)));

    const first = refreshCredentials(ref, deps());
    await vi.waitFor(() => expect(refreshToken).toHaveBeenCalledTimes(1));
    expect(credentialRow().refresh_locked_until).toBe(new Date(clock.getTime() + REFRESH_LOCK_SECONDS * 1000).toISOString());

    // The second worker cannot take the lock; the still-valid token is used as it is.
    expect(await refreshCredentials(ref, deps())).toEqual({ status: "locked" });
    expect((await getAdapterContext(ref, deps())).accessToken.reveal()).toBe("FAKE-ACCESS-1");

    release(fakeTokenSet({ accessToken: new Secret("FAKE-ACCESS-2"), accessTokenExpiresAt: new Date(clock.getTime() + 3600_000) }));
    expect((await first).status).toBe("refreshed");
    expect(refreshToken).toHaveBeenCalledTimes(1);
  });

  it("asks the caller to retry when the token has expired and another worker is refreshing", async () => {
    seedAccount();
    await seedTokens(120);
    credentialRow().refresh_locked_until = new Date(clock.getTime() + 30_000).toISOString();
    advance(100);
    credentialRow().refresh_locked_until = new Date(clock.getTime() + 30_000).toISOString();
    await expect(getAdapterContext(ref, deps())).rejects.toMatchObject({
      category: "network",
      code: "refresh_in_progress",
      retryAfterSeconds: REFRESH_LOCK_SECONDS,
    });
    expect(refreshToken).not.toHaveBeenCalled();
  });

  it("takes over a lock left by a dead worker", async () => {
    seedAccount();
    await seedTokens(120);
    credentialRow().refresh_locked_until = new Date(clock.getTime() - 1000).toISOString();
    expect((await refreshCredentials(ref, deps())).status).toBe("refreshed");
  });

  it("marks the account needs_reauth when the platform refuses the refresh", async () => {
    seedAccount();
    await seedTokens(120);
    refreshToken.mockRejectedValueOnce(new SocialApiError({ category: "auth", code: "invalid_grant", message: "revoked" }));
    await expect(getAdapterContext(ref, deps())).rejects.toMatchObject({ category: "auth", code: "invalid_grant" });
    expect(db.find("social_accounts", { id: ACCOUNT })).toMatchObject({ status: "needs_reauth" });
    expect(credentialRow()).toMatchObject({ refresh_failure_count: 1, refresh_locked_until: null });

    // Afterwards the account is refused without any platform call.
    await expect(getAdapterContext(ref, deps())).rejects.toMatchObject({ category: "auth", code: "account_needs_reauth" });
    expect(refreshToken).toHaveBeenCalledTimes(1);
  });

  it("keeps a still-valid token when the refresh fails temporarily", async () => {
    seedAccount();
    await seedTokens(120);
    refreshToken.mockRejectedValue(new SocialApiError({ category: "platform", message: "503", httpStatus: 503 }));
    expect((await getAdapterContext(ref, deps())).accessToken.reveal()).toBe("FAKE-ACCESS-1");
    expect(db.find("social_accounts", { id: ACCOUNT })).toMatchObject({ status: "active" });
    expect(credentialRow()).toMatchObject({ refresh_failure_count: 1, refresh_locked_until: null });

    advance(100); // now inside the expiry skew
    await expect(getAdapterContext(ref, deps())).rejects.toMatchObject({ category: "platform" });
  });

  it("marks needs_reauth when a token expired and cannot be refreshed", async () => {
    seedAccount();
    await seedTokens(30, null);
    await expect(getAdapterContext(ref, deps())).rejects.toMatchObject({ category: "auth", code: "token_expired" });
    expect(db.find("social_accounts", { id: ACCOUNT })).toMatchObject({ status: "needs_reauth" });
    expect(refreshToken).not.toHaveBeenCalled();
  });

  it("treats a token without expiry as usable and not refreshable", async () => {
    seedAccount("facebook");
    await seedTokens(null, null);
    expect(await refreshCredentials(ref, deps())).toEqual({ status: "not_supported" });
    expect((await getAdapterContext(ref, deps())).accessToken.reveal()).toBe("FAKE-ACCESS-1");
  });

  it("waits until an Instagram token is 24 hours old before refreshing it", async () => {
    seedAccount("instagram");
    await seedTokens(5 * 24 * 3600, null);
    expect(await refreshCredentials(ref, deps())).toEqual({ status: "not_due" });
    advance(24 * 3600 + 1);
    expect((await refreshCredentials(ref, deps())).status).toBe("refreshed");
    // The access token itself is what Instagram exchanges.
    expect((refreshToken.mock.calls[0]![0] as { accessToken: Secret }).accessToken.reveal()).toBe("FAKE-ACCESS-1");
  });

  it("revokes at the platform and deletes the row even when the revoke fails", async () => {
    seedAccount();
    await seedTokens(3600);
    expect(await revokeAndDeleteCredentials(ref, deps())).toEqual({ revoked: true });
    expect(db.rows("social_account_credentials")).toHaveLength(0);

    await seedTokens(3600);
    revoke.mockRejectedValueOnce(new Error("platform down"));
    expect(await revokeAndDeleteCredentials(ref, deps())).toEqual({ revoked: false });
    expect(db.rows("social_account_credentials")).toHaveLength(0);
    await deleteCredentials(ref, deps());
  });

  it("keeps a pending connection encrypted, bound to user and workspace, for 10 minutes", async () => {
    const created = await createOAuthState({ userId: USER, workspaceId: WORKSPACE, platform: "facebook", usePkce: false }, deps());
    const consumed = await consumeOAuthState({ state: created.state, userId: USER, platform: "facebook" }, deps());
    if (!consumed.ok) throw new Error("expected ok");
    const key = { stateId: consumed.stateId, userId: USER, workspaceId: WORKSPACE };
    const page: ConnectableAccount = {
      externalAccountId: "100000000000001",
      accountType: "page",
      displayName: "Fake Page",
      username: null,
      avatarUrl: null,
      profileUrl: null,
      metadata: { category: "Test" },
      tokens: fakeTokenSet({ accessToken: new Secret("FAKE-PAGE-TOKEN"), tokenType: "page" }),
      unavailableReason: null,
    };
    await savePendingConnection({ ...key, tokens: fakeTokenSet({ accessToken: new Secret("FAKE-USER-TOKEN") }), accounts: [page] }, deps());

    const row = db.find("oauth_states", { id: consumed.stateId })!;
    expect(row.pending_payload_ciphertext).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toContain("FAKE-PAGE-TOKEN");

    const loaded = await loadPendingConnection(key, deps());
    expect(loaded?.platform).toBe("facebook");
    expect(loaded?.tokens.accessToken.reveal()).toBe("FAKE-USER-TOKEN");
    expect(loaded?.accounts[0]?.tokens?.accessToken.reveal()).toBe("FAKE-PAGE-TOKEN");
    expect(loaded?.accounts[0]?.displayName).toBe("Fake Page");

    expect(await loadPendingConnection({ ...key, userId: OTHER_USER }, deps())).toBeNull();
    await expect(
      savePendingConnection({ ...key, userId: OTHER_USER, tokens: fakeTokenSet(), accounts: [] }, deps()),
    ).rejects.toBeInstanceOf(SocialApiError);

    advance(OAUTH_STATE_TTL_SECONDS + 1);
    expect(await loadPendingConnection(key, deps())).toBeNull();

    await clearPendingConnection(key, deps());
    expect(db.find("oauth_states", { id: consumed.stateId })!.pending_payload_ciphertext).toBeNull();
  });
});
