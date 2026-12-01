import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/database.types";

import { getLocalSupabaseEnv } from "../helpers/local-supabase-env.mjs";
import { MOCK_PLATFORM_URL, SCENARIO_COOKIE, SEED_COOKIE } from "../helpers/mock-platform/env.mjs";
import { ensureMockPlatform } from "../helpers/mock-platform/server.mjs";

/**
 * Scheduling and publishing, end to end, on the local Supabase stack with the mock platform
 * server. Nothing here can reach a real platform.
 *
 * The workspace `acme` requires approval, so a draft takes the approval path and only an
 * approved post shows "Schedule" and "Publish now". Fixture posts are created with the
 * session of a seed user through the application's own database function and approved with
 * an editor's session. Publishing uses a Facebook Page connected through the mock OAuth flow
 * (the seeded accounts have no credentials).
 *
 * Re-runnable: every post has a title that starts with `e2e-sched-<project>-` and is removed
 * before and after; the connected account is removed with the secret key of the LOCAL stack.
 */

const PASSWORD = "SocialFlow-Local-1!";
const ACME_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const FACEBOOK_ACCOUNT = "aaaaaaaa-0000-4000-8000-0000000000a1";
const CALENDAR = "/w/acme/calendar";
const CREATE = "/w/acme/create";
const ACCOUNTS = "/w/acme/accounts";

const EDITOR = "editor@acme.test";
const CONTRIBUTOR = "contributor@acme.test";
const VIEWER = "viewer@acme.test";

/** One manager per project, so the hourly limit on connection starts is not shared. */
const MANAGERS: Record<string, { email: string; id: string }> = {
  chromium: { email: "owner@acme.test", id: "a0000000-0000-4000-8000-000000000001" },
  mobile: { email: "admin@acme.test", id: "a0000000-0000-4000-8000-000000000002" },
};

type Db = SupabaseClient<Database>;

function localEnv() {
  const env = getLocalSupabaseEnv();
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) throw new Error("The local Supabase stack did not report its URL.");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") throw new Error("These tests run against the local Supabase stack only.");
  return { url, publishableKey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, secretKey: env.SUPABASE_SECRET_KEY };
}

function localAdmin(): Db {
  const { url, secretKey } = localEnv();
  if (!secretKey) throw new Error("The local Supabase stack did not report its secret key.");
  return createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** A Supabase client signed in as a seed user. Row Level Security applies to everything it does. */
async function signedInDb(email: string): Promise<Db> {
  const { url, publishableKey } = localEnv();
  if (!publishableKey) throw new Error("The local Supabase stack did not report its publishable key.");
  const db = createClient<Database>(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await db.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`Could not sign in ${email} on the local stack: ${error.message}`);
  return db;
}

const prefixOf = (projectName: string) => `e2e-sched-${projectName}-`;

async function removeTestPosts(admin: Db, projectName: string) {
  // Jobs and attempts go with the post (foreign keys with cascade).
  const { error } = await admin.from("posts").delete().eq("workspace_id", ACME_ID).like("title", `${prefixOf(projectName)}%`);
  if (error) throw new Error(`Could not remove the test posts: ${error.message}`);
}

/** A valid, APPROVED post for one account: what an editor may schedule in this workspace. */
async function createApprovedPost(editorDb: Db, title: string, accountId: string, text: string): Promise<string> {
  const { data, error } = await editorDb.rpc("create_post_with_variants", {
    p_workspace_id: ACME_ID,
    p_payload: { title, content: text, variants: [{ social_account_id: accountId }] },
  });
  if (error || typeof data !== "string") throw new Error(`Could not create a draft: ${error?.message ?? "no id"}`);
  // Approval goes through the audited function: a direct status update to "approved" is refused.
  const submitted = await editorDb.from("posts").update({ status: "pending_approval" }).eq("id", data).eq("workspace_id", ACME_ID).select("id").single();
  if (submitted.error) throw new Error(`Could not submit the draft: ${submitted.error.message}`);
  const approved = await editorDb.rpc("approve_post", { p_post_id: data });
  if (approved.error) throw new Error(`Could not approve the draft: ${approved.error.message}`);
  return data;
}

async function openAs(
  browser: Browser,
  baseURL: string | undefined,
  email: string,
  next: string,
  mock: { seed?: string } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL });
  // Safety net: the browser may only talk to this machine (the app, Supabase and the mock platform).
  await context.route(
    (url) => !["localhost", "127.0.0.1"].includes(url.hostname),
    (route) => route.abort(),
  );
  await context.addCookies([
    { name: SCENARIO_COOKIE, value: "single", url: MOCK_PLATFORM_URL },
    { name: SEED_COOKIE, value: mock.seed ?? "0", url: MOCK_PLATFORM_URL },
  ]);
  const page = await context.newPage();
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(`**${next}`);
  return { context, page };
}

/** The visible calendar chip of a post. (Next.js keeps the previous page in the document, hidden.) */
const chip = (page: Page, title: string) => page.locator('[data-slot="calendar-chip"]:visible').filter({ hasText: title });

/** Moves the picker one month ahead with the keyboard only and returns the chosen day. */
async function pickNextMonthWithKeyboard(dialog: ReturnType<Page["getByRole"]>, time: string): Promise<string> {
  const grid = dialog.getByRole("grid");
  await grid.locator('[role="gridcell"][tabindex="0"]').focus();
  await dialog.page().keyboard.press("PageDown");
  await dialog.page().keyboard.press("Enter");
  const selected = grid.locator('[role="gridcell"][aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  const date = await selected.getAttribute("data-date");
  if (!date) throw new Error("The picker did not report the selected day.");
  await dialog.getByLabel("Time", { exact: true }).fill(time);
  return date;
}

test.describe.configure({ mode: "default" });

let admin: Db;
let editorDb: Db;

test.beforeAll(async ({}, testInfo) => {
  admin = localAdmin();
  editorDb = await signedInDb(EDITOR);
  await ensureMockPlatform();
  await removeTestPosts(admin, testInfo.project.name);
});

test.afterAll(async ({}, testInfo) => {
  if (admin) await removeTestPosts(admin, testInfo.project.name);
});

test("an editor schedules an approved post from the composer, sees it on the calendar, moves it with the keyboard and cancels it", async ({
  browser,
  baseURL,
}, testInfo) => {
  const title = `${prefixOf(testInfo.project.name)}plan-${Date.now()}`;
  const postId = await createApprovedPost(editorDb, title, FACEBOOK_ACCOUNT, "Scheduled by an end-to-end test.");
  const { context, page } = await openAs(browser, baseURL, EDITOR, `/w/acme/posts/${postId}/edit`);
  try {
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Edit post");

    // Schedule: the dialog always names the time zone; the date is chosen with the keyboard.
    await page.getByRole("button", { name: "Schedule", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Schedule post" });
    await expect(dialog).toContainText(/Time zone:.*UTC[+-]\d{2}:\d{2}/);
    const date = await pickNextMonthWithKeyboard(dialog, "09:30");
    await dialog.getByRole("button", { name: "Schedule post" }).click();

    // The confirmation carries the zone and the exact offset, and the calendar opens on that day.
    await expect(page.getByText("Post scheduled")).toBeVisible();
    await expect(page.getByText(/\(.+, UTC[+-]\d{2}:\d{2}\)/).first()).toBeVisible();
    await page.waitForURL(new RegExp(`${CALENDAR}\\?date=${date}`));
    await expect(page.getByRole("heading", { level: 1, name: "Calendar" })).toBeVisible();
    await expect(page.locator('[data-slot="calendar-timezone"]:visible')).toContainText(/UTC[+-]\d{2}:\d{2}/);

    const scheduled = chip(page, title);
    await expect(scheduled).toBeVisible();
    await expect(scheduled).toContainText("9:30 AM");
    await expect(scheduled).toContainText("Scheduled");
    await expect(page.locator(`[data-slot="calendar-day"][data-date="${date}"]:visible`).filter({ hasText: title })).toHaveCount(1);

    // The database holds one waiting job for the variant.
    const { data: jobs } = await admin.from("scheduled_posts").select("status, timezone").eq("post_id", postId);
    expect(jobs).toHaveLength(1);
    expect(jobs?.[0]?.status).toBe("pending");

    // List view shows the same post.
    await page.getByRole("navigation", { name: "Calendar view" }).getByRole("link", { name: "List" }).click();
    await expect(page).toHaveURL(/view=list/);
    await expect(chip(page, title)).toBeVisible();
    await page.getByRole("navigation", { name: "Calendar view" }).getByRole("link", { name: "Month" }).click();
    await expect(chip(page, title)).toBeVisible();

    // Clicking the chip opens the drawer with the target and its status.
    await chip(page, title).getByRole("button").first().click();
    const drawer = page.getByRole("dialog", { name: title });
    await expect(drawer).toContainText("mock Facebook Page");
    await expect(drawer.getByRole("link", { name: "Open post" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();

    // Reschedule without a pointer: the chip menu, then the picker, all with the keyboard.
    // Press the key on the button itself: a page-level key press can race the focus change.
    const actionsButton = page.getByRole("button", { name: `Actions for ${title}` });
    await actionsButton.focus();
    await expect(actionsButton).toBeFocused();
    await actionsButton.press("Enter");
    const reschedule = page.getByRole("menuitem", { name: "Reschedule" });
    await expect(reschedule).toBeVisible();
    await reschedule.focus();
    await page.keyboard.press("Enter");
    const moveDialog = page.getByRole("dialog", { name: "Reschedule post" });
    const moveGrid = moveDialog.getByRole("grid");
    await moveGrid.locator('[role="gridcell"][tabindex="0"]').focus();
    await page.keyboard.press("ArrowDown"); // one week later
    await page.keyboard.press("Enter");
    const moved = await moveGrid.locator('[role="gridcell"][aria-selected="true"]').getAttribute("data-date");
    expect(moved).not.toBe(date);
    await moveDialog.getByLabel("Time", { exact: true }).fill("14:15");
    await moveDialog.getByRole("button", { name: "Move post" }).click();
    await expect(page.getByText("Post moved")).toBeVisible();

    await page.goto(`${CALENDAR}?date=${moved}`);
    await expect(page.locator(`[data-slot="calendar-day"][data-date="${moved}"]:visible`).filter({ hasText: title })).toHaveCount(1);
    await expect(chip(page, title)).toContainText("2:15 PM");
    const { data: movedJobs } = await admin.from("scheduled_posts").select("status, scheduled_at").eq("post_id", postId);
    expect(movedJobs).toHaveLength(1);
    expect(movedJobs?.[0]?.status).toBe("pending");

    // Cancel, with a confirmation: the post leaves the calendar and is a draft again.
    await page.getByRole("button", { name: `Actions for ${title}` }).click();
    await page.getByRole("menuitem", { name: "Cancel schedule" }).click();
    const confirm = page.getByRole("dialog", { name: "Cancel the schedule?" });
    await confirm.getByRole("button", { name: "Cancel schedule" }).click();
    await expect(page.getByText("Schedule cancelled")).toBeVisible();
    await expect(chip(page, title)).toHaveCount(0);
    const { data: post } = await admin.from("posts").select("status, scheduled_at").eq("id", postId).single();
    expect(post).toMatchObject({ status: "draft", scheduled_at: null });
    const { data: cancelled } = await admin.from("scheduled_posts").select("status").eq("post_id", postId);
    expect(cancelled?.map((job) => job.status)).toEqual(["cancelled"]);
  } finally {
    await context.close();
  }
});

test("a scheduling time in the past is refused with a reason and nothing is scheduled", async ({ browser, baseURL }, testInfo) => {
  const title = `${prefixOf(testInfo.project.name)}past-${Date.now()}`;
  const postId = await createApprovedPost(editorDb, title, FACEBOOK_ACCOUNT, "Never scheduled.");
  const { context, page } = await openAs(browser, baseURL, EDITOR, `/w/acme/posts/${postId}/edit`);
  try {
    await page.getByRole("button", { name: "Schedule", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Schedule post" });
    // Today at 00:00 has passed (or is less than two minutes away).
    await dialog.getByRole("grid").locator('[role="gridcell"][aria-current="date"]').click();
    await dialog.getByLabel("Time", { exact: true }).fill("00:00");
    await dialog.getByRole("button", { name: "Schedule post" }).click();
    await expect(dialog.getByText(/already passed|at least 2 minutes/)).toBeVisible();
    await expect(dialog).toBeVisible();
    const { count } = await admin.from("scheduled_posts").select("id", { count: "exact", head: true }).eq("post_id", postId);
    expect(count).toBe(0);
  } finally {
    await context.close();
  }
});

test("publish now goes through the mock platform; the status changes and the attempt history is shown", async ({
  browser,
  baseURL,
}, testInfo) => {
  // Connects an account, creates a post and publishes it: three times the default limit.
  test.slow();
  const manager = MANAGERS[testInfo.project.name];
  if (!manager) throw new Error(`No manager is assigned to the Playwright project "${testInfo.project.name}".`);
  const seed = `${Date.now() % 10_000_000}${testInfo.workerIndex}7`;
  const accountName = `Mock Bakery ${seed}`;
  const title = `${prefixOf(testInfo.project.name)}publish-${Date.now()}`;
  const text = `Published by an end-to-end test ${seed}.`;
  await admin.from("rate_limit_counters").delete().eq("key", `oauthConnectStart:user:${manager.id}`);

  const { context, page } = await openAs(browser, baseURL, manager.email, ACCOUNTS, { seed });
  try {
    // Connect a Facebook Page through the mock OAuth flow, so it has stored credentials.
    await page.getByRole("button", { name: "Connect account" }).first().click();
    const connect = page.getByRole("dialog", { name: "Connect account" });
    await connect.getByRole("radio", { name: "Facebook" }).check();
    await connect.getByRole("button", { name: "Continue to Facebook" }).click();
    await page.waitForURL(`**${ACCOUNTS}?connected=facebook`);
    const { data: account } = await admin
      .from("social_accounts")
      .select("id")
      .eq("workspace_id", ACME_ID)
      .eq("display_name", accountName)
      .eq("platform", "facebook")
      .single();
    if (!account) throw new Error("The mock Facebook Page was not connected.");

    const postId = await createApprovedPost(editorDb, title, account.id, text);
    await page.goto(`/w/acme/posts/${postId}/edit`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Edit post");

    await page.getByRole("button", { name: "Publish now" }).click();
    const confirm = page.getByRole("dialog", { name: "Publish this post now?" });
    await confirm.getByRole("button", { name: "Publish now" }).click();
    await expect(page.getByText("Publishing started")).toBeVisible();
    await page.waitForURL(`**/w/acme/posts/${postId}`);

    // The status arrives live; a reload is the fallback when Realtime is slow on a test machine.
    await expect(async () => {
      const { data: variant } = await admin.from("post_variants").select("status, external_post_id").eq("post_id", postId).single();
      expect(variant?.status).toBe("published");
      expect(variant?.external_post_id).toBeTruthy();
    }).toPass({ timeout: 30_000 });
    await expect(async () => {
      if (!(await page.getByText("Published", { exact: true }).first().isVisible())) await page.reload();
      await expect(page.getByText("Published", { exact: true }).first()).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 30_000 });

    // Attempt history, in plain language.
    const history = page.getByRole("region", { name: "Publishing history" });
    await expect(history).toBeVisible();
    await expect(history.getByRole("heading", { name: new RegExp(`Facebook \\(${accountName}\\)`) })).toBeVisible();
    await expect(history.getByRole("list", { name: /^Attempts for Facebook/ }).getByRole("listitem")).toHaveCount(1);
    await expect(history).toContainText("after “Publish now”");
    await expect(history).not.toContainText("mock-facebook");
    await expect(page.getByRole("link", { name: /View on Facebook/ })).toBeVisible();

    // The mock platform received exactly one post, with the text of the post.
    const response = await page.request.get(`${MOCK_PLATFORM_URL}/__posts?seed=${seed}`);
    const { posts } = (await response.json()) as { posts: Array<{ text: string }> };
    expect(posts).toHaveLength(1);
    expect(posts[0]?.text).toBe(text);

    const { data: attempts } = await admin.from("publishing_attempts").select("status, trigger").eq("post_variant_id", (await admin.from("post_variants").select("id").eq("post_id", postId).single()).data?.id ?? "");
    expect(attempts).toEqual([{ status: "succeeded", trigger: "publish_now" }]);

    // The published post is on the calendar, and can no longer be moved.
    await page.goto(CALENDAR);
    await expect(chip(page, title)).toContainText("Published");
    await page.getByRole("button", { name: `Actions for ${title}` }).click();
    await expect(page.getByRole("menuitem", { name: "Reschedule" })).toHaveCount(0);
    await page.keyboard.press("Escape");
  } finally {
    await removeTestPosts(admin, testInfo.project.name);
    await admin.from("social_accounts").delete().eq("workspace_id", ACME_ID).like("display_name", `%${seed}`);
    await page.request.post(`${MOCK_PLATFORM_URL}/__reset?seed=${seed}`).catch(() => undefined);
    await context.close();
  }
});

test("a contributor gets the approval path instead of Schedule and Publish now", async ({ browser, baseURL }) => {
  const { context, page } = await openAs(browser, baseURL, CONTRIBUTOR, CREATE);
  try {
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Create post");
    await expect(page.getByRole("button", { name: "Submit for approval" })).toBeVisible();
    await expect(page.locator('[data-slot="approval-path"]:visible')).toContainText("submits posts for approval");
    await expect(page.getByRole("button", { name: "Schedule", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Publish now" })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("an editor's draft in a workspace that requires approval is not schedulable either", async ({ browser, baseURL }) => {
  const { context, page } = await openAs(browser, baseURL, EDITOR, CREATE);
  try {
    await expect(page.locator('[data-slot="approval-path"]:visible')).toContainText("requires approval");
    await expect(page.getByRole("button", { name: "Schedule", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Publish now" })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("a viewer reads the calendar without controls to move or cancel, and without the health panel", async ({ browser, baseURL }) => {
  const { context, page } = await openAs(browser, baseURL, VIEWER, CALENDAR);
  try {
    await expect(page.getByRole("heading", { level: 1, name: "Calendar" })).toBeVisible();
    await expect(page.locator('[data-slot="calendar-timezone"]:visible')).toBeVisible();
    await expect(page.getByRole("link", { name: "Create post" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Publisher health" })).toHaveCount(0);
    await expect(page.getByText(/Drag a scheduled post/)).toHaveCount(0);
    // Week and list views load.
    await page.getByRole("navigation", { name: "Calendar view" }).getByRole("link", { name: "Week" }).click();
    await expect(page).toHaveURL(/view=week/);
    await page.getByRole("link", { name: "Next week" }).click();
    await expect(page).toHaveURL(/date=\d{4}-\d{2}-\d{2}/);
  } finally {
    await context.close();
  }
});
