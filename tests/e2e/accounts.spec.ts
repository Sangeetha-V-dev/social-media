import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/database.types";

import { getLocalSupabaseEnv } from "../helpers/local-supabase-env.mjs";
import { MOCK_PLATFORM_URL, SCENARIO_COOKIE, SEED_COOKIE } from "../helpers/mock-platform/env.mjs";
import { ensureMockPlatform } from "../helpers/mock-platform/server.mjs";

/**
 * Social account connections against the mock platform server (tests/helpers/mock-platform).
 * No real platform is ever contacted: every request that is not to this machine is aborted.
 *
 * Needs, in playwright.config.ts:
 *   - `webServer.env`: `{ ...getLocalSupabaseEnv(), ...getMockPlatformEnv() }`
 *     (SOCIAL_API_BASE_URL_OVERRIDE, fake app ids, all four platforms enabled);
 *   - optionally `globalSetup: "./tests/helpers/mock-platform/global-setup.ts"`. Without it
 *     each test makes sure the mock server is running.
 *
 * Each test uses its own "seed", which the mock puts into every fake id and name, so the
 * two Playwright projects and parallel tests never touch each other's accounts. Accounts
 * created by a test are deleted afterwards with the secret key of the LOCAL stack.
 */

const PASSWORD = "SocialFlow-Local-1!";
const ACME_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const ACCOUNTS = "/w/acme/accounts";

/** One manager per project, so the "10 connection starts per hour per user" limit is not shared. */
const MANAGERS: Record<string, { email: string; id: string }> = {
  chromium: { email: "owner@acme.test", id: "a0000000-0000-4000-8000-000000000001" },
  mobile: { email: "admin@acme.test", id: "a0000000-0000-4000-8000-000000000002" },
};
const VIEWER = "viewer@acme.test";

type Scenario = "single" | "multi" | "none" | "cancel" | "exchange_fail";

const PLATFORMS = [
  { id: "facebook", name: "Facebook", account: (seed: string) => `Mock Bakery ${seed}` },
  { id: "instagram", name: "Instagram", account: (seed: string) => `Mock Bakery ${seed}` },
  { id: "linkedin", name: "LinkedIn", account: (seed: string) => `Mock Member ${seed}` },
  { id: "youtube", name: "YouTube", account: (seed: string) => `Mock Channel ${seed}` },
] as const;

function managerFor(projectName: string) {
  const manager = MANAGERS[projectName];
  if (!manager) throw new Error(`No manager is assigned to the Playwright project "${projectName}".`);
  return manager;
}

function localAdmin(): SupabaseClient<Database> {
  const env = getLocalSupabaseEnv();
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = env.SUPABASE_SECRET_KEY;
  if (!url || !secretKey) throw new Error("The local Supabase stack did not report its URL and secret key.");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Refusing to use a secret key against a Supabase URL that is not local.");
  }
  return createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

let seedCounter = 0;
/** Digits only, unique per test, worker and run. */
function newSeed(workerIndex: number): string {
  seedCounter += 1;
  return `${Date.now() % 10_000_000}${workerIndex}${seedCounter}`;
}

/** Signs in through the real login form and prepares the context for one mock scenario. */
async function openAs(
  browser: Browser,
  baseURL: string | undefined,
  email: string,
  options: { scenario?: Scenario; seed?: string } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL });
  // Safety net: the browser may only talk to this machine (the app and the mock platform).
  await context.route(
    (url) => !["localhost", "127.0.0.1"].includes(url.hostname),
    (route) => route.abort(),
  );
  await context.addCookies([
    { name: SCENARIO_COOKIE, value: options.scenario ?? "single", url: MOCK_PLATFORM_URL },
    { name: SEED_COOKIE, value: options.seed ?? "0", url: MOCK_PLATFORM_URL },
  ]);

  const page = await context.newPage();
  await page.goto(`/login?next=${encodeURIComponent(ACCOUNTS)}`);
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(`**${ACCOUNTS}`);
  await expect(page.getByRole("heading", { level: 1, name: "Accounts" })).toBeVisible();
  return { context, page };
}

/** Opens the dialog, picks the platform, checks that its requirements are shown, and continues. */
async function startConnect(page: Page, platformName: string) {
  await page.getByRole("button", { name: "Connect account" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Connect account" });
  await dialog.getByRole("radio", { name: platformName }).check();
  await expect(dialog.getByRole("heading", { name: `Before you connect ${platformName}` })).toBeVisible();
  await expect(dialog.getByText("You need", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Not available", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: `Continue to ${platformName}` }).click();
}

function card(page: Page, accountName: string) {
  return page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: accountName, exact: true }) });
}

test.describe("social account connections", () => {
  let admin: SupabaseClient<Database>;
  let seed: string;

  test.beforeAll(() => {
    admin = localAdmin();
  });

  test.beforeEach(async ({}, testInfo) => {
    await ensureMockPlatform();
    seed = newSeed(testInfo.workerIndex);
    // Each run starts several connections; the hourly limit per user would refuse a rerun.
    const manager = managerFor(testInfo.project.name);
    await admin.from("rate_limit_counters").delete().eq("key", `oauthConnectStart:user:${manager.id}`);
  });

  test.afterEach(async () => {
    // Credentials go with the account (foreign key with cascade).
    await admin.from("social_accounts").delete().eq("workspace_id", ACME_ID).like("display_name", `%${seed}`);
  });

  for (const platform of PLATFORMS) {
    test(`an admin connects and disconnects ${platform.name}`, async ({ browser, baseURL }, testInfo) => {
      const manager = managerFor(testInfo.project.name);
      const { context, page } = await openAs(browser, baseURL, manager.email, { scenario: "single", seed });
      const accountName = platform.account(seed);

      await startConnect(page, platform.name);
      await page.waitForURL(`**${ACCOUNTS}?connected=${platform.id}`);
      await expect(page.getByRole("status").filter({ hasText: `${platform.name} connected` })).toBeVisible();
      // Neither the code nor the state is left in the address bar.
      expect(page.url()).not.toMatch(/code=|state=|token/i);

      const connected = card(page, accountName);
      await expect(connected).toBeVisible();
      await expect(connected.getByText("Active", { exact: true })).toBeVisible();

      // Only ciphertext is stored.
      const { data: row } = await admin
        .from("social_accounts")
        .select("id, status, connected_by, social_account_credentials(access_token_ciphertext)")
        .eq("workspace_id", ACME_ID)
        .eq("display_name", accountName)
        .eq("platform", platform.id)
        .single();
      expect(row?.status).toBe("active");
      expect(row?.connected_by).toBe(manager.id);
      const ciphertext = JSON.stringify(row?.social_account_credentials);
      expect(ciphertext).toMatch(/v\d+\./);
      expect(ciphertext).not.toContain("mock-");

      // Disconnect, with a confirmation.
      await connected.getByRole("button", { name: `Actions for ${accountName}` }).click();
      await page.getByRole("menuitem", { name: "Disconnect" }).click();
      const confirm = page.getByRole("dialog", { name: `Disconnect ${accountName}?` });
      await confirm.getByRole("button", { name: "Disconnect account" }).click();
      await expect(page.getByText("Account disconnected")).toBeVisible();
      await expect(card(page, accountName).getByText("Disconnected", { exact: true })).toBeVisible();

      const { count } = await admin
        .from("social_account_credentials")
        .select("social_account_id", { count: "exact", head: true })
        .eq("social_account_id", row?.id ?? "");
      expect(count).toBe(0);

      if (platform.id === "youtube") {
        // Google has a revoke endpoint: it must have been called for this login.
        const response = await page.request.get(`${MOCK_PLATFORM_URL}/__requests?seed=${seed}`);
        const { requests } = (await response.json()) as { requests: { method: string; path: string }[] };
        expect(requests).toContainEqual(expect.objectContaining({ method: "POST", path: "/oauth2.googleapis.com/revoke" }));
      }
      await context.close();
    });
  }

  test("cancelling at the platform returns with a friendly message and connects nothing", async ({
    browser,
    baseURL,
  }, testInfo) => {
    const manager = managerFor(testInfo.project.name);
    const { context, page } = await openAs(browser, baseURL, manager.email, { scenario: "cancel", seed });

    await startConnect(page, "Facebook");
    await page.waitForURL(`**${ACCOUNTS}?error=cancelled`);
    await expect(page.getByText("Connection cancelled")).toBeVisible();
    await expect(page.getByText(/nothing was connected/i)).toBeVisible();
    await expect(card(page, `Mock Bakery ${seed}`)).toHaveCount(0);

    await page.getByRole("link", { name: "Dismiss" }).click();
    await page.waitForURL(`**${ACCOUNTS}`);
    await expect(page.getByText("Connection cancelled")).toHaveCount(0);
    await context.close();
  });

  test("a refused authorization code is reported and connects nothing", async ({ browser, baseURL }, testInfo) => {
    const manager = managerFor(testInfo.project.name);
    const { context, page } = await openAs(browser, baseURL, manager.email, { scenario: "exchange_fail", seed });

    await startConnect(page, "LinkedIn");
    await page.waitForURL(`**${ACCOUNTS}?error=exchange_failed`);
    await expect(page.getByRole("alert").filter({ hasText: "did not complete the connection" })).toBeVisible();
    await expect(card(page, `Mock Member ${seed}`)).toHaveCount(0);
    await context.close();
  });

  test("a login without any Page says so", async ({ browser, baseURL }, testInfo) => {
    const manager = managerFor(testInfo.project.name);
    const { context, page } = await openAs(browser, baseURL, manager.email, { scenario: "none", seed });

    await startConnect(page, "Facebook");
    await page.waitForURL(`**${ACCOUNTS}?error=no_accounts`);
    await expect(page.getByText("No account to connect was found")).toBeVisible();
    await context.close();
  });

  test("several Pages: the admin chooses which ones to connect", async ({ browser, baseURL }, testInfo) => {
    const manager = managerFor(testInfo.project.name);
    const { context, page } = await openAs(browser, baseURL, manager.email, { scenario: "multi", seed });

    await startConnect(page, "Facebook");
    await page.waitForURL(/\/w\/acme\/accounts\/select\?state=[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1, name: "Choose Facebook accounts" })).toBeVisible();

    // Nothing is saved before the choice.
    const { count: before } = await admin
      .from("social_accounts")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", ACME_ID)
      .like("display_name", `%${seed}`);
    expect(before).toBe(0);

    const bakery = page.getByRole("checkbox", { name: new RegExp(`Mock Bakery ${seed}`) });
    const bookshop = page.getByRole("checkbox", { name: new RegExp(`Mock Bookshop ${seed}`) });
    const readOnly = page.getByRole("checkbox", { name: new RegExp(`Mock Read-Only Page ${seed}`) });
    await expect(readOnly).toBeDisabled();
    await expect(page.getByText(/Cannot be connected: You need permission/)).toBeVisible();

    // Submitting without a choice explains what to do.
    await page.getByRole("button", { name: "Connect account" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Choose at least one account" })).toBeVisible();

    // Keyboard: Space ticks the focused checkbox.
    await bakery.focus();
    await page.keyboard.press("Space");
    await expect(bakery).toBeChecked();
    await bookshop.check();
    await page.getByRole("button", { name: "Connect 2 accounts" }).click();

    await page.waitForURL(`**${ACCOUNTS}?connected=facebook`);
    await expect(card(page, `Mock Bakery ${seed}`)).toBeVisible();
    await expect(card(page, `Mock Bookshop ${seed}`)).toBeVisible();
    await expect(card(page, `Mock Read-Only Page ${seed}`)).toHaveCount(0);

    // The pending record is gone: the selection page cannot be used a second time.
    await page.goBack();
    await page.reload();
    await page.waitForURL(`**${ACCOUNTS}?error=selection_expired`);
    await context.close();
  });

  test("a callback URL cannot be used twice", async ({ browser, baseURL }, testInfo) => {
    const manager = managerFor(testInfo.project.name);
    const { context, page } = await openAs(browser, baseURL, manager.email, { scenario: "single", seed });

    const callback = page.waitForRequest((request) => request.url().includes("/api/social/instagram/callback"));
    await startConnect(page, "Instagram");
    const callbackUrl = (await callback).url();
    await page.waitForURL(`**${ACCOUNTS}?connected=instagram`);

    await page.goto(callbackUrl);
    await page.waitForURL(`**${ACCOUNTS}?error=state_invalid`);
    await expect(page.getByText("The connection could not be finished")).toBeVisible();

    // And a made-up state is refused without naming any workspace.
    await page.goto(`/api/social/instagram/callback?code=x&state=${"z".repeat(43)}`);
    await page.waitForURL("**/workspaces");
    await context.close();
  });

  test("a viewer sees the accounts but no connect, reconnect or disconnect controls", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, VIEWER);

    await expect(page.getByText(/Owners and admins connect and disconnect accounts/)).toBeVisible();
    await expect(page.getByRole("button", { name: /Connect/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Actions for/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Reconnect/ })).toHaveCount(0);

    // The selection screen does not exist for a viewer.
    // (The shell streams, so the not-found page is checked by its content, not by a status code.)
    await page.goto(`${ACCOUNTS}/select?state=f0000000-0000-4000-8000-0000000000aa`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { name: /^Choose .* accounts$/ })).toHaveCount(0);
    await expect(page.getByRole("checkbox")).toHaveCount(0);
    expect(page.url()).not.toContain("error=");
    await context.close();
  });

  test("a signed-out visitor of the callback is sent to the login page", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    await page.goto(`/api/social/facebook/callback?code=x&state=${"z".repeat(43)}`);
    await page.waitForURL(/\/login\?next=/);
    expect(page.url()).not.toContain("code=");
    await context.close();
  });
});
