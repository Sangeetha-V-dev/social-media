import { readFile } from "node:fs/promises";

import { expect, test, type Browser } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/database.types";

import { getLocalSupabaseEnv } from "../helpers/local-supabase-env.mjs";

/**
 * Analytics page and CSV export, with the users from supabase/seed.sql on the local stack.
 *
 * The seed has no snapshot rows, so the default view (the last 28 days) is the honest empty
 * state. The other tests insert their own snapshot rows for two seeded accounts of acme, on
 * days far in the past that differ per Playwright project, so the two projects can run at
 * the same time and nothing else in the shared database (including the default view) is
 * changed. The rows are removed before and after the run, so the spec is re-runnable.
 *
 * The secret key of the LOCAL stack is used for exactly that: inserting and removing those
 * rows, and clearing the export rate-limit counter of the editor.
 */

const PASSWORD = "SocialFlow-Local-1!";
const ACME_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const FACEBOOK_ACCOUNT = "aaaaaaaa-0000-4000-8000-0000000000a1";
const LINKEDIN_ACCOUNT = "aaaaaaaa-0000-4000-8000-0000000000a2";
const EDITOR_ID = "a0000000-0000-4000-8000-000000000003";
const EDITOR = "editor@acme.test";
const VIEWER = "viewer@acme.test";
const ANALYTICS = "/w/acme/analytics";

/** Three days per project that no real sync will ever write. */
const WINDOWS: Record<string, { from: string; middle: string; to: string }> = {
  chromium: { from: "2025-03-01", middle: "2025-03-02", to: "2025-03-03" },
  mobile: { from: "2025-05-01", middle: "2025-05-02", to: "2025-05-03" },
};

function windowFor(projectName: string) {
  const window = WINDOWS[projectName];
  if (!window) throw new Error(`No date window is assigned to the Playwright project "${projectName}".`);
  return window;
}

type Db = SupabaseClient<Database>;

function localAdmin(): Db {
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

async function removeSnapshots(admin: Db, projectName: string) {
  const { from, to } = windowFor(projectName);
  const { error } = await admin
    .from("analytics_snapshots")
    .delete()
    .eq("workspace_id", ACME_ID)
    .in("social_account_id", [FACEBOOK_ACCOUNT, LINKEDIN_ACCOUNT])
    .eq("scope", "account")
    .gte("snapshot_date", from)
    .lte("snapshot_date", to);
  if (error) throw new Error(`Could not remove the test snapshots: ${error.message}`);
}

/**
 * Day 1: Facebook 1,200 views / 800 reach / 40 likes / 6 comments; LinkedIn 300 views / 10 likes / 2 comments.
 * Day 2: Facebook 800 views / 20 likes / 4 comments. Day 3: nothing.
 * Nobody reports impressions, shares, saves or followers.
 */
async function insertSnapshots(admin: Db, projectName: string) {
  const { from, middle } = windowFor(projectName);
  const base = { workspace_id: ACME_ID, scope: "account", raw_metrics: { e2e: true } };
  const { error } = await admin.from("analytics_snapshots").insert([
    { ...base, social_account_id: FACEBOOK_ACCOUNT, platform: "facebook", snapshot_date: from, views: 1200, reach: 800, likes: 40, comments_count: 6, engagement_rate: 0.03833 },
    { ...base, social_account_id: LINKEDIN_ACCOUNT, platform: "linkedin", snapshot_date: from, views: 300, reach: null, likes: 10, comments_count: 2, engagement_rate: 0.04 },
    { ...base, social_account_id: FACEBOOK_ACCOUNT, platform: "facebook", snapshot_date: middle, views: 800, reach: null, likes: 20, comments_count: 4, engagement_rate: 0.03 },
  ]);
  if (error) throw new Error(`Could not insert the test snapshots: ${error.message}`);
}

/** Exports are limited to 5 per hour per user; without this the third run within an hour would be refused. */
async function clearExportRateLimit(admin: Db) {
  const { error } = await admin.from("rate_limit_counters").delete().eq("key", `dataExport:user:${EDITOR_ID}`);
  if (error) throw new Error(`Could not clear the export rate limit: ${error.message}`);
}

/** Signs in through the real login form in a fresh context and lands on `next`. */
async function openAs(browser: Browser, baseURL: string | undefined, email: string, next: string) {
  const context = await browser.newContext({ baseURL, acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname === new URL(next, "http://localhost").pathname);
  return { context, page };
}

const windowQuery = (projectName: string) => {
  const { from, to } = windowFor(projectName);
  return `from=${from}&to=${to}`;
};

// The tests of a project share the inserted rows, so they run one after another in one worker.
test.describe.configure({ mode: "default" });

let admin: Db;

test.beforeAll(async ({}, testInfo) => {
  admin = localAdmin();
  await clearExportRateLimit(admin);
  await removeSnapshots(admin, testInfo.project.name);
  await insertSnapshots(admin, testInfo.project.name);
});

test.afterAll(async ({}, testInfo) => {
  if (admin) await removeSnapshots(admin, testInfo.project.name);
});

test("the seed has no analytics: the page says so and shows no numbers", async ({ browser, baseURL }) => {
  const { context, page } = await openAs(browser, baseURL, VIEWER, ANALYTICS);
  try {
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Analytics");
    await expect(page.getByRole("heading", { name: "No analytics for this range yet" })).toBeVisible();
    // No stat card and no chart is drawn for an empty range.
    await expect(page.getByRole("list", { name: "Key numbers" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "View as table" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "No measured posts in this range" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("stored snapshots are shown as KPIs, and a metric nobody reported is “—”", async ({ browser, baseURL }, testInfo) => {
  const { from, middle, to } = windowFor(testInfo.project.name);
  const { context, page } = await openAs(browser, baseURL, VIEWER, `${ANALYTICS}?${windowQuery(testInfo.project.name)}`);
  try {
    const kpis = page.getByRole("list", { name: "Key numbers" });
    await expect(kpis).toBeVisible();
    await expect(kpis.locator('[data-kpi="views"]')).toContainText("2,300");
    await expect(kpis.locator('[data-kpi="reach"]')).toContainText("800");
    await expect(kpis.locator('[data-kpi="interactions"]')).toContainText("82");

    // Impressions and followers were reported by nobody: an em dash, never 0.
    const impressions = kpis.locator('[data-kpi="impressions"]');
    await expect(impressions).toContainText("—");
    await expect(impressions).toContainText("No platform reported this");
    await expect(impressions.getByText("Not reported", { exact: true })).toBeAttached();
    await expect(kpis.locator('[data-kpi="followers"]')).toContainText("—");

    // The chart's table view has the same numbers as the inserted rows.
    const audience = page.getByRole("figure").filter({ hasText: "Audience per day" });
    await audience.getByRole("button", { name: "View as table" }).click();
    const table = audience.getByRole("table", { name: "Audience per day" });
    const dayOne = table.getByRole("row").filter({ hasText: from });
    await expect(dayOne).toContainText("1,500");
    await expect(dayOne).toContainText("800");
    await expect(dayOne).toContainText("—");
    const dayTwo = table.getByRole("row").filter({ hasText: middle });
    await expect(dayTwo).toContainText("800");
    // A day without a snapshot is a row of em dashes, not zeros.
    const dayThree = table.getByRole("row").filter({ hasText: to });
    await expect(dayThree.getByRole("cell")).toContainText(["—", "—", "—"]);

    // Platform comparison: one row per platform, missing metrics as "—".
    const platforms = page.getByRole("table", { name: /^Metrics by platform/ });
    await expect(platforms.getByRole("row").filter({ hasText: "Facebook" })).toContainText("2,000");
    await expect(platforms.getByRole("row").filter({ hasText: "LinkedIn" })).toContainText("300");
  } finally {
    await context.close();
  }
});

test("the account filter narrows the numbers and stays in the address", async ({ browser, baseURL }, testInfo) => {
  const { context, page } = await openAs(browser, baseURL, VIEWER, `${ANALYTICS}?${windowQuery(testInfo.project.name)}`);
  try {
    const filters = page.getByRole("group", { name: "Filter analytics" });
    await filters.getByLabel("Account", { exact: true }).selectOption({ label: "Acme (mock LinkedIn Page) (LinkedIn)" });
    await filters.getByRole("button", { name: "Apply" }).click();
    await page.waitForURL((url) => url.searchParams.get("accounts") === LINKEDIN_ACCOUNT);

    const kpis = page.getByRole("list", { name: "Key numbers" });
    await expect(kpis.locator('[data-kpi="views"]')).toContainText("300");
    await expect(kpis.locator('[data-kpi="interactions"]')).toContainText("12");
    // LinkedIn reported no reach in the inserted rows.
    await expect(kpis.locator('[data-kpi="reach"]')).toContainText("—");
  } finally {
    await context.close();
  }
});

test("an editor downloads the CSV of the current filter", async ({ browser, baseURL }, testInfo) => {
  const { from, middle, to } = windowFor(testInfo.project.name);
  const { context, page } = await openAs(browser, baseURL, EDITOR, `${ANALYTICS}?${windowQuery(testInfo.project.name)}`);
  try {
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export CSV" }).click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toBe(`analytics-acme-${from}_${to}.csv`);
    const path = await download.path();
    const csv = await readFile(path, "utf8");
    const lines = csv.trimEnd().split("\r\n");
    expect(lines[0]).toBe(
      "date,accounts_reporting,impressions,views,reach,likes,comments_count,shares,saves,clicks,followers,avg_engagement_rate",
    );
    // Unreported metrics are empty cells, not zeros. Engagement rate: mean of 0.03833 and 0.04.
    expect(lines[1]).toBe(`${from},2,,1500,800,50,8,,,,,0.03917`);
    expect(lines[2]).toBe(`${middle},1,,800,,20,4,,,,,0.03`);
    expect(lines).toHaveLength(3);

    // The route sends it as an attachment that must not be cached.
    const response = await page.request.get(`/api/exports/analytics?workspace=acme&${windowQuery(testInfo.project.name)}`);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-disposition"]).toContain("attachment");
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(response.headers()["content-type"]).toContain("text/csv");
  } finally {
    await context.close();
  }
});

test("a viewer has no export button and the server refuses the export", async ({ browser, baseURL }, testInfo) => {
  const { context, page } = await openAs(browser, baseURL, VIEWER, `${ANALYTICS}?${windowQuery(testInfo.project.name)}`);
  try {
    await expect(page.getByRole("list", { name: "Key numbers" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Export CSV" })).toHaveCount(0);

    // With the viewer's own session cookies, straight at the Route Handler.
    const response = await page.request.get(`/api/exports/analytics?workspace=acme&${windowQuery(testInfo.project.name)}`);
    expect(response.status()).toBe(403);
    expect(await response.text()).not.toContain("accounts_reporting");

    // Another workspace: the same answer as for a workspace that does not exist.
    const foreign = await page.request.get(`/api/exports/analytics?workspace=globex&${windowQuery(testInfo.project.name)}`);
    expect(foreign.status()).toBe(404);
  } finally {
    await context.close();
  }
});

test("the export refuses a caller without a session", async ({ request }, testInfo) => {
  const response = await request.get(`/api/exports/analytics?workspace=acme&${windowQuery(testInfo.project.name)}`);
  expect(response.status()).toBe(401);
});
