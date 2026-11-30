import { expect, test, type Browser, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/database.types";

import { getLocalSupabaseEnv } from "../helpers/local-supabase-env.mjs";

/**
 * Settings (audit log, billing, security, notification preferences), the notifications
 * page and the health check, with the users from supabase/seed.sql on the local stack.
 *
 * Re-runnable:
 * - Audit entries cannot be deleted (the log is append-only), so each run writes its own
 *   entries under a unique action name and filters by it. They are written with the secret
 *   key of the LOCAL stack, the same way the application writes them.
 * - Notification preferences and the read state of notifications are reset with the user's
 *   own session (Row Level Security applies) before and after the tests.
 * - Each Playwright project uses its own users where a test changes a user's data.
 */

const PASSWORD = "SocialFlow-Local-1!";
const ACME_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const OWNER_ID = "a0000000-0000-4000-8000-000000000001";
const AUDIT_LOG = "/w/acme/settings/audit-log";
const AUDIT_PAGE_SIZE = 25;

/** Users whose own data a test changes, one set per project so runs do not collide. */
const ACTORS: Record<string, { preferences: string; notifications: string; notificationTitle: string }> = {
  chromium: {
    preferences: "viewer@acme.test",
    notifications: "admin@acme.test",
    notificationTitle: "A post could not be published",
  },
  mobile: {
    preferences: "contributor@acme.test",
    notifications: "editor@acme.test",
    notificationTitle: "A post is waiting for approval",
  },
};

function actorsFor(projectName: string) {
  const actors = ACTORS[projectName];
  if (!actors) throw new Error(`No test users are assigned to the Playwright project "${projectName}".`);
  return actors;
}

type Db = SupabaseClient<Database>;

function localEnv(): { url: string; publishableKey: string; secretKey: string } {
  const env = getLocalSupabaseEnv();
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const secretKey = env.SUPABASE_SECRET_KEY;
  if (!url || !publishableKey || !secretKey) {
    throw new Error("The local Supabase stack did not report its URL and keys.");
  }
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Refusing to run against a Supabase URL that is not local.");
  }
  return { url, publishableKey, secretKey };
}

/** A Supabase client signed in as a seed user. Row Level Security applies to everything it does. */
async function signedInDb(email: string): Promise<{ db: Db; userId: string }> {
  const env = localEnv();
  const db = createClient<Database>(env.url, env.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db.auth.signInWithPassword({ email, password: PASSWORD });
  if (error || !data.user) throw new Error(`Could not sign in ${email} on the local stack: ${error?.message}`);
  return { db, userId: data.user.id };
}

/** Writes this run's audit entries: 10 about the workspace and 20 about posts. */
async function writeAuditEntries(action: string) {
  const env = localEnv();
  const admin = createClient<Database>(env.url, env.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const started = Date.now() - 60_000;
  const rows = Array.from({ length: 30 }, (_, index) => ({
    workspace_id: ACME_ID,
    actor_id: OWNER_ID,
    actor_type: "user",
    action,
    entity_type: index < 10 ? "workspace" : "post",
    // Markup in metadata must be shown as text, never rendered.
    metadata: { sequence: index, note: '<img src="x" alt="injected">' },
    // Distinct, ordered times: entry 29 is the newest.
    created_at: new Date(started + index * 1000).toISOString(),
  }));
  const { error } = await admin.from("activity_logs").insert(rows);
  if (error) throw new Error(`Could not write the audit entries: ${error.message}`);
}

/** Signs in through the real login form in a fresh context and lands on `next`. */
async function openAs(browser: Browser, baseURL: string | undefined, email: string, next: string) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(`**${next}`);
  return { context, page };
}

const detailButtons = (page: Page) => page.getByRole("button", { name: /^Details:/ });
const pages = (page: Page) => page.getByRole("navigation", { name: "Audit log pages" });

test.describe("audit log", () => {
  test("is open to the owner and the admin", async ({ browser, baseURL }) => {
    for (const email of ["owner@acme.test", "admin@acme.test"]) {
      const { context, page } = await openAs(browser, baseURL, email, AUDIT_LOG);
      try {
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("Audit log");
        await expect(page.getByRole("group", { name: "Filter the audit log" })).toBeVisible();
        // Owners and admins also see the health of the background jobs.
        await expect(page.getByRole("heading", { level: 2, name: "Background jobs" })).toBeVisible();
        await expect(page.getByText("Publish scheduled posts")).toBeVisible();
      } finally {
        await context.close();
      }
    }
  });

  test("answers not-found to an editor and to a viewer", async ({ browser, baseURL }) => {
    for (const email of ["editor@acme.test", "viewer@acme.test"]) {
      const { context, page } = await openAs(browser, baseURL, email, "/w/acme/dashboard");
      try {
        await page.goto(AUDIT_LOG);
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
        await expect(page.getByText("Background jobs")).toHaveCount(0);
      } finally {
        await context.close();
      }
    }
  });

  test("filters, pages forward and back, and shows details as plain text", async ({
    browser,
    baseURL,
  }, testInfo) => {
    const action = `e2e_audit.run_${testInfo.project.name}_${Date.now().toString(36)}`;
    await writeAuditEntries(action);

    const filtered = `${AUDIT_LOG}?action=${action}`;
    const { context, page } = await openAs(browser, baseURL, "owner@acme.test", filtered);
    try {
      // Page 1: the newest 25 of this run's 30 entries.
      await expect(detailButtons(page)).toHaveCount(AUDIT_PAGE_SIZE);
      await expect(pages(page).getByRole("button", { name: "Previous" })).toBeDisabled();
      // In the table, not the actor filter's (hidden) option of the same name.
      await expect(page.getByRole("table").getByText("Olivia Owner").first()).toBeVisible();

      // Details drawer: metadata is text, not markup.
      await detailButtons(page).first().click();
      const drawer = page.getByRole("dialog");
      await expect(drawer.getByText(action)).toBeVisible();
      await expect(drawer.getByLabel("Recorded details")).toContainText('"sequence": 29');
      await expect(drawer.getByLabel("Recorded details")).toContainText('<img src=\\"x\\" alt=\\"injected\\">');
      await expect(drawer.locator("img")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();

      // Next: the remaining 5, and no further page.
      await pages(page).getByRole("link", { name: "Next" }).click();
      await expect(detailButtons(page)).toHaveCount(5);
      await expect(page).toHaveURL(/cursor=/);
      await expect(page).toHaveURL(new RegExp(`action=${action}`));
      await expect(pages(page).getByRole("button", { name: "Next" })).toBeDisabled();

      // Previous: the first page again.
      await pages(page).getByRole("link", { name: "Previous" }).click();
      await expect(detailButtons(page)).toHaveCount(AUDIT_PAGE_SIZE);
      await expect(pages(page).getByRole("link", { name: "Next" })).toBeVisible();

      // Entity filter through the form: 20 of the entries are about posts. The action filter stays.
      const filters = page.getByRole("group", { name: "Filter the audit log" });
      await filters.getByLabel("Entity").selectOption("post");
      await filters.getByRole("button", { name: "Apply filters" }).click();
      await expect(page).toHaveURL(/entity=post/);
      await expect(page).toHaveURL(new RegExp(`action=${action}`));
      await expect(page).not.toHaveURL(/cursor=/);
      await expect(detailButtons(page)).toHaveCount(20);

      // Person filter: the entries were written for the owner, so the admin has none.
      await filters.getByLabel("Person").selectOption({ label: "Adam Admin" });
      await filters.getByRole("button", { name: "Apply filters" }).click();
      await expect(page.getByRole("heading", { name: "No entries match" })).toBeVisible();

      // A date range in the past has no entries either; clearing brings the log back.
      await page.goto(`${filtered}&from=2020-01-01&to=2020-01-31`);
      await expect(page.getByRole("heading", { name: "No entries match" })).toBeVisible();
      await page.getByRole("main").getByRole("link", { name: "Clear filters" }).first().click();
      await expect(page).toHaveURL(new RegExp(`${AUDIT_LOG}$`));
      await expect(detailButtons(page).first()).toBeVisible();
    } finally {
      await context.close();
    }
  });
});

test.describe("billing", () => {
  test("shows the plan, each limit against the usage, and that billing is not connected", async ({
    browser,
    baseURL,
  }) => {
    const { context, page } = await openAs(browser, baseURL, "owner@acme.test", "/w/acme/settings/billing");
    try {
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Billing");
      await expect(page.getByText("Pro", { exact: true })).toBeVisible();
      await expect(page.getByText(/Billing is not connected yet/)).toBeVisible();
      await expect(page.getByText(/As the owner you will be able to change the plan/)).toBeVisible();

      // The Pro plan of the seed: 10 members, 15 accounts, 500 scheduled posts a month.
      for (const [label, limit] of [
        ["Team members", "10"],
        ["Connected accounts", "15"],
        ["Scheduled posts", "500"],
        ["AI credits", "500"],
        ["Automations", "10"],
        ["Media storage", "10 GB"],
      ] as const) {
        const bar = page.getByRole("progressbar", { name: label });
        await expect(bar).toBeVisible();
        await expect(bar).toHaveAttribute("aria-valuetext", new RegExp(` of ${limit}$`));
      }
      // Usage is a real count: the seed has five members and three connected accounts at least.
      await expect(page.getByRole("progressbar", { name: "Team members" })).toHaveAttribute(
        "aria-valuetext",
        /^[1-9]\d* of 10$/,
      );
    } finally {
      await context.close();
    }
  });

  test("a viewer can read it but is told only the owner manages the plan", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, "viewer@acme.test", "/w/acme/settings/billing");
    try {
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Billing");
      await expect(page.getByText(/Only the workspace owner will be able to change the plan/)).toBeVisible();
      await expect(page.getByRole("progressbar", { name: "Scheduled posts" })).toBeVisible();
    } finally {
      await context.close();
    }
  });
});

test.describe("security", () => {
  test("offers a password change and sign out everywhere, and is honest about two-factor", async ({
    browser,
    baseURL,
  }) => {
    const { context, page } = await openAs(browser, baseURL, "viewer@acme.test", "/w/acme/settings/security");
    try {
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Security");
      await expect(page.getByRole("button", { name: "Sign out everywhere" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Two-factor authentication" })).toBeVisible();
      await expect(page.getByText("Not available yet")).toBeVisible();

      // Validation only: the password of a seed user is never changed here.
      await page.getByLabel(/^New password/).fill("a-long-enough-password");
      await page.getByLabel(/^Repeat the new password/).fill("something-else-entirely");
      await page.getByRole("button", { name: "Change password" }).click();
      await expect(page.getByText("The two passwords are not the same")).toBeVisible();

      await page.getByLabel(/^New password/).fill("short");
      await page.getByLabel(/^Repeat the new password/).fill("short");
      await page.getByRole("button", { name: "Change password" }).click();
      await expect(page.getByText(/Use at least 10 characters/)).toBeVisible();
    } finally {
      await context.close();
    }
  });
});

test.describe("notification preferences", () => {
  async function resetPreferences(email: string) {
    const { db, userId } = await signedInDb(email);
    const { error } = await db.from("profiles").update({ notification_settings: {} }).eq("id", userId);
    if (error) throw new Error(`Could not reset the preferences of ${email}: ${error.message}`);
  }

  test.beforeEach(async ({}, testInfo) => {
    await resetPreferences(actorsFor(testInfo.project.name).preferences);
  });
  test.afterEach(async ({}, testInfo) => {
    await resetPreferences(actorsFor(testInfo.project.name).preferences);
  });

  test("are saved and still there after a reload", async ({ browser, baseURL }, testInfo) => {
    const { preferences } = actorsFor(testInfo.project.name);
    const { context, page } = await openAs(browser, baseURL, preferences, "/w/acme/settings/notifications");
    try {
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Notifications");
      const publishingEmail = page.getByRole("switch", { name: "Publishing: by email" });
      const teamInApp = page.getByRole("switch", { name: "Team: in the app" });
      const approvalsEmail = page.getByRole("switch", { name: "Approvals: by email" });

      // Everything is on until the user says otherwise.
      await expect(publishingEmail).toBeChecked();
      await expect(teamInApp).toBeChecked();

      // Switched with the keyboard.
      await publishingEmail.focus();
      await page.keyboard.press("Space");
      await teamInApp.focus();
      await page.keyboard.press("Space");
      await expect(publishingEmail).not.toBeChecked();
      await page.getByRole("button", { name: "Save preferences" }).click();
      await expect(page.getByText("Notification preferences saved")).toBeVisible();

      await page.reload();
      await expect(publishingEmail).not.toBeChecked();
      await expect(teamInApp).not.toBeChecked();
      await expect(approvalsEmail).toBeChecked();
      await expect(page.getByRole("switch", { name: "Publishing: in the app" })).toBeChecked();
    } finally {
      await context.close();
    }
  });
});

test.describe("notifications page", () => {
  async function markAllUnread(email: string) {
    const { db, userId } = await signedInDb(email);
    const { error } = await db
      .from("notifications")
      .update({ read_at: null })
      .eq("workspace_id", ACME_ID)
      .eq("user_id", userId);
    if (error) throw new Error(`Could not reset the notifications of ${email}: ${error.message}`);
  }

  test.beforeEach(async ({}, testInfo) => {
    await markAllUnread(actorsFor(testInfo.project.name).notifications);
  });
  test.afterEach(async ({}, testInfo) => {
    await markAllUnread(actorsFor(testInfo.project.name).notifications);
  });

  test("lists the notifications of the user and marks one as read", async ({ browser, baseURL }, testInfo) => {
    const { notifications, notificationTitle } = actorsFor(testInfo.project.name);
    const { context, page } = await openAs(browser, baseURL, notifications, "/w/acme/notifications");
    try {
      const main = page.getByRole("main");
      await expect(main.getByRole("heading", { level: 1 })).toHaveText("Notifications");
      await expect(main.getByRole("heading", { level: 2, name: new RegExp(notificationTitle) })).toBeVisible();

      await main.getByRole("button", { name: `Mark as read: ${notificationTitle}` }).click();
      await expect(main.getByRole("button", { name: `Mark as read: ${notificationTitle}` })).toHaveCount(0);

      // The read state is stored: it survives a reload and the "Unread" filter no longer lists it.
      await page.reload();
      await expect(main.getByRole("heading", { level: 2, name: new RegExp(notificationTitle) })).toBeVisible();
      await expect(main.getByRole("button", { name: `Mark as read: ${notificationTitle}` })).toHaveCount(0);

      await main
        .getByRole("group", { name: "Filter notifications" })
        .getByRole("button", { name: "Unread" })
        .click();
      await expect(page).toHaveURL(/filter=unread/);
      await expect(main.getByRole("heading", { level: 2, name: new RegExp(notificationTitle) })).toHaveCount(0);

      // The preferences are one click away.
      await main.getByRole("link", { name: "Notification preferences" }).click();
      await page.waitForURL("**/w/acme/settings/notifications");
    } finally {
      await context.close();
    }
  });

  test("another member does not see them", async ({ browser, baseURL }, testInfo) => {
    const { notificationTitle } = actorsFor(testInfo.project.name);
    const { context, page } = await openAs(browser, baseURL, "viewer@acme.test", "/w/acme/notifications");
    try {
      const main = page.getByRole("main");
      await expect(main.getByRole("heading", { level: 1 })).toHaveText("Notifications");
      await expect(main.getByText(notificationTitle)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

test.describe("health check", () => {
  test("answers without a session and is never cached", async ({ request }) => {
    const response = await request.get("/api/health");
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
    expect(response.headers()["cache-control"]).toContain("no-store");
  });
});
