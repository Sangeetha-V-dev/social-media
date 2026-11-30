import { randomInt } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PlatformId } from "@/config/platforms";
import { runRefreshTokens } from "@/features/accounts/worker";
import { applyBaseUrlOverride } from "@/lib/social/http";
import { storeCredentials } from "@/lib/social/oauth/tokens";
import { getAdapter } from "@/lib/social/registry";
import { Secret } from "@/lib/social/types";
import type { Database } from "@/types/database.types";

import { MOCK_PLATFORM_URL } from "../helpers/mock-platform/env.mjs";
import { ensureMockPlatform } from "../helpers/mock-platform/server.mjs";

/**
 * The refresh-tokens job against the local Supabase stack and the mock platform server.
 *
 * A YouTube account of the seeded workspace `acme` gets real encrypted credentials whose
 * access token has expired and whose refresh token the mock Google refuses (`invalid_grant`).
 * The job must mark the account `needs_reauth` and notify the owner and the admin exactly
 * once each, however often it runs.
 *
 * The secret key of the local stack is used to set up and clean up the rows of this test only.
 */

const ACME_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const OWNER_ID = "a0000000-0000-4000-8000-000000000001";
const ADMIN_ID = "a0000000-0000-4000-8000-000000000002";

const seed = String(randomInt(100_000, 999_999));

let admin: SupabaseClient<Database>;
let mock: { close: () => Promise<void> };
let accountId: string;
let healthyAccountId: string;

function jobContext() {
  const startedAt = Date.now();
  return { runId: crypto.randomUUID(), elapsedMs: () => Date.now() - startedAt };
}

async function createYouTubeAccount(label: string, refreshScenario: string): Promise<string> {
  const { data, error } = await admin
    .from("social_accounts")
    .insert({
      workspace_id: ACME_ID,
      platform: "youtube",
      account_type: "channel",
      external_account_id: `UCintegration${seed}${label}`,
      display_name: `Integration channel ${label} ${seed}`,
      username: `@integration${label}${seed}`,
      status: "active",
      granted_scopes: ["https://www.googleapis.com/auth/youtube.upload"],
    })
    .select("id")
    .single();
  if (error) throw new Error(`Could not create the test account: ${error.message}`);

  await storeCredentials({
    socialAccountId: data.id,
    workspaceId: ACME_ID,
    tokens: {
      accessToken: new Secret(`mock-youtube-access.${refreshScenario}.${seed}.0`),
      refreshToken: new Secret(`mock-youtube-refresh.${refreshScenario}.${seed}.0`),
      tokenType: "bearer",
      // Expired a minute ago: due for a refresh.
      accessTokenExpiresAt: new Date(Date.now() - 60_000),
      refreshTokenExpiresAt: null,
      scopes: [],
      obtainedAt: new Date(Date.now() - 3_600_000),
    },
  });
  return data.id;
}

beforeAll(async () => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secretKey) throw new Error("The local Supabase stack did not report its URL and secret key.");
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) {
    throw new Error("Integration tests run against the local Supabase stack only.");
  }
  admin = createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
  mock = await ensureMockPlatform();

  accountId = await createYouTubeAccount("revoked", "refresh_revoked");
  healthyAccountId = await createYouTubeAccount("healthy", "single");
});

afterAll(async () => {
  const ids = [accountId, healthyAccountId].filter(Boolean);
  if (ids.length > 0) {
    await admin.from("notifications").delete().in("entity_id", ids);
    // Credentials go with the account (foreign key with cascade).
    await admin.from("social_accounts").delete().in("id", ids).eq("workspace_id", ACME_ID);
  }
  await mock?.close();
});

describe("mock platform server speaks the adapters' language", () => {
  const redirectUri = "http://localhost:3000/api/social/test/callback";

  /** Walks the browser leg by hand: authorisation page → redirect back with a code. */
  async function authorize(platform: PlatformId, scenario: string) {
    const url = applyBaseUrlOverride(getAdapter(platform).getAuthorizationUrl({ state: "s".repeat(43), redirectUri }));
    expect(url.startsWith(MOCK_PLATFORM_URL)).toBe(true);
    const response = await fetch(url, {
      redirect: "manual",
      headers: { cookie: `mock_scenario=${scenario}; mock_seed=${seed}` },
    });
    expect(response.status).toBe(302);
    return new URL(response.headers.get("location") ?? "");
  }

  it.each([
    ["facebook", "single", 1],
    ["facebook", "multi", 3],
    ["instagram", "single", 1],
    ["linkedin", "single", 1],
    ["youtube", "single", 1],
    ["youtube", "multi", 2],
    ["youtube", "none", 0],
  ] as const)("%s (%s) returns %d account(s) through the real adapter", async (platform, scenario, expected) => {
    const back = await authorize(platform, scenario);
    expect(back.searchParams.get("state")).toBe("s".repeat(43));
    const code = back.searchParams.get("code") ?? "";

    const adapter = getAdapter(platform);
    const tokens = await adapter.exchangeCode({ code, redirectUri });
    const accounts = await adapter.listConnectableAccounts(tokens);

    expect(accounts).toHaveLength(expected);
    expect(tokens.scopes.length).toBeGreaterThan(0);
    // Tokens stay wrapped: serialising a token set never shows the value.
    expect(JSON.stringify(tokens)).not.toContain("mock-");
    for (const account of accounts) expect(account.externalAccountId).toContain(seed);
  });

  it("sends the browser back with an error when the person cancels", async () => {
    const back = await authorize("facebook", "cancel");
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.has("code")).toBe(false);
  });

  it.each(["facebook", "instagram", "linkedin", "youtube"] as const)(
    "%s refuses the code in the exchange_fail scenario",
    async (platform) => {
      const back = await authorize(platform, "exchange_fail");
      await expect(
        getAdapter(platform).exchangeCode({ code: back.searchParams.get("code") ?? "", redirectUri }),
      ).rejects.toMatchObject({ name: "SocialApiError" });
    },
  );
});

describe("runRefreshTokens (local Supabase + mock platform)", () => {
  it("marks an account whose refresh token was revoked as needs_reauth and notifies owner and admin once", async () => {
    const first = await runRefreshTokens(jobContext());
    expect(Number(first.needsReauth)).toBeGreaterThanOrEqual(1);

    const { data: account } = await admin
      .from("social_accounts")
      .select("status, last_error")
      .eq("id", accountId)
      .single();
    expect(account?.status).toBe("needs_reauth");
    expect(account?.last_error).toMatch(/reconnect/i);

    // A second run (overlapping cron triggers) must not notify again.
    await runRefreshTokens(jobContext());

    const { data: notifications } = await admin
      .from("notifications")
      .select("user_id, type, severity, title, action_url, dedupe_key")
      .eq("entity_id", accountId);
    expect(notifications).toHaveLength(2);
    expect(new Set(notifications?.map((row) => row.user_id))).toEqual(new Set([OWNER_ID, ADMIN_ID]));
    for (const row of notifications ?? []) {
      expect(row.type).toBe("account.needs_reauth");
      expect(row.severity).toBe("error");
      expect(row.title).toContain("needs to be reconnected");
      expect(row.action_url).toBe("/w/acme/accounts");
      expect(row.dedupe_key).toContain(accountId);
    }

    const { data: audit } = await admin
      .from("activity_logs")
      .select("action, actor_type")
      .eq("entity_id", accountId)
      .eq("action", "social_account.needs_reauth");
    expect(audit).toHaveLength(1);
    expect(audit?.[0]?.actor_type).toBe("system");
  });

  it("refreshes a healthy account, keeps it active and stores only ciphertext", async () => {
    // The first test already ran the job twice; the first run refreshed this account.
    const { data: account } = await admin
      .from("social_accounts")
      .select("status, token_expires_at")
      .eq("id", healthyAccountId)
      .single();
    expect(account?.status).toBe("active");
    expect(new Date(account?.token_expires_at ?? 0).getTime()).toBeGreaterThan(Date.now());

    const { data: credentials } = await admin
      .from("social_account_credentials")
      .select("access_token_ciphertext, refresh_token_ciphertext, refresh_failure_count, refresh_locked_until")
      .eq("social_account_id", healthyAccountId)
      .single();
    expect(credentials?.access_token_ciphertext).toMatch(/^v\d+\./);
    expect(credentials?.access_token_ciphertext).not.toContain("mock-youtube");
    expect(credentials?.refresh_token_ciphertext).not.toContain("mock-youtube");
    expect(credentials?.refresh_failure_count).toBe(0);
    expect(credentials?.refresh_locked_until).toBeNull();

    const { count } = await admin
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("entity_id", healthyAccountId);
    expect(count).toBe(0);
  });
});
