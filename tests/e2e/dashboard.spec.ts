import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";

/**
 * Dashboard: widgets for each role, and the setup checklist of an empty workspace.
 * Runs against the local Supabase stack with the users from supabase/seed.sql.
 *
 * Re-runnable: the only thing created is a workspace with a unique name, and it is deleted
 * again through the user interface. Each Playwright project creates it as a different user.
 */

const PASSWORD = "SocialFlow-Local-1!";
const DASHBOARD = "/w/acme/dashboard";

const STAT_CARDS = ["Scheduled posts", "Published this week", "Engagement rate", "Unread inbox"];
const WIDGETS = ["Upcoming posts", "Needs attention", "Account health"];

/** Users who create (and delete) a workspace, one per project so runs do not collide. */
const CREATORS: Record<string, string> = {
  chromium: "owner@globex.test",
  mobile: "admin@globex.test",
};

/** Signs in through the real login form in a fresh context and lands on `next`. */
async function openAs(
  browser: Browser,
  baseURL: string | undefined,
  email: string,
  next: string,
  options: BrowserContextOptions = {},
) {
  const context = await browser.newContext({ baseURL, ...options });
  const page = await context.newPage();
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(`**${next}`);
  return { context, page };
}

/** Every widget has streamed in (no skeleton left) and none shows its error panel. */
async function expectWidgetsLoaded(page: Page) {
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");
  for (const name of [...STAT_CARDS, ...WIDGETS]) {
    await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("main").locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(page.getByText(/could not be loaded/)).toHaveCount(0);
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("dashboard widgets", () => {
  test("the owner sees the stat cards and every widget with real data", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, "owner@acme.test", DASHBOARD);
    try {
      await expectWidgetsLoaded(page);

      // Each stat card is one link to the page behind its number.
      const stats = page.getByRole("region", { name: "Key numbers" });
      await expect(stats.getByRole("link", { name: "Scheduled posts" })).toHaveAttribute(
        "href",
        "/w/acme/posts?status=scheduled",
      );
      await expect(stats.getByRole("link", { name: "Unread inbox" })).toHaveAttribute("href", "/w/acme/inbox");

      // The seed has one account that needs reconnecting: it is in both right-hand widgets.
      const needsReconnect = "Acme (mock Instagram, needs reconnect)";
      await expect(page.getByRole("main").getByText("Needs reconnecting").first()).toBeVisible();
      await expect(page.getByRole("main").getByRole("link", { name: needsReconnect })).toHaveAttribute(
        "href",
        "/w/acme/accounts",
      );
      await expect(page.getByRole("main").getByText("Acme (mock Facebook Page)").first()).toBeVisible();

      // A workspace with data does not show the setup checklist.
      await expect(page.getByRole("heading", { name: "Set up your workspace" })).toHaveCount(0);
      await expectNoHorizontalScroll(page);
    } finally {
      await context.close();
    }
  });

  test("a number without data is shown as a dash with a reason, never as zero", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, "owner@acme.test", DASHBOARD);
    try {
      await expectWidgetsLoaded(page);
      const stats = page.getByRole("region", { name: "Key numbers" });
      // The outermost match is the card itself.
      const engagement = stats
        .locator("div", { has: page.getByRole("heading", { name: "Engagement rate" }) })
        .first();

      // Either a measured percentage with its period, or "—" with the reason. Never a bare 0.
      const text = (await engagement.innerText()).replace(/\s+/g, " ");
      expect(text).toMatch(/(\d%.*days? with data)|(No data.*(No engagement data|Connect an account))/);
    } finally {
      await context.close();
    }
  });

  for (const email of ["editor@acme.test", "viewer@acme.test"]) {
    test(`${email} sees the widgets`, async ({ browser, baseURL }) => {
      const { context, page } = await openAs(browser, baseURL, email, DASHBOARD);
      try {
        await expectWidgetsLoaded(page);
        await expect(page.getByRole("main").getByText("Needs reconnecting").first()).toBeVisible();
        await expectNoHorizontalScroll(page);
      } finally {
        await context.close();
      }
    });
  }

  test("the widgets can be reached with the keyboard", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, "viewer@acme.test", DASHBOARD);
    try {
      await expectWidgetsLoaded(page);
      const first = page.getByRole("region", { name: "Key numbers" }).getByRole("link").first();
      await first.focus();
      await expect(first).toBeFocused();
      await page.keyboard.press("Enter");
      await page.waitForURL("**/w/acme/posts?status=scheduled");
    } finally {
      await context.close();
    }
  });
});

test.describe("empty workspace", () => {
  test("a new workspace shows the setup checklist instead of empty statistics", async ({
    browser,
    baseURL,
  }, testInfo) => {
    const creator = CREATORS[testInfo.project.name];
    if (!creator) throw new Error(`No creator is assigned to the Playwright project "${testInfo.project.name}".`);
    const stamp = Date.now().toString(36);
    const name = `E2E dash ${testInfo.project.name} ${stamp}`;
    const slug = `e2e-dash-${testInfo.project.name}-${stamp}`;

    const { context, page } = await openAs(browser, baseURL, creator, "/onboarding");
    try {
      await page.getByLabel(/^Workspace name/).fill(name);
      await expect(page.getByLabel(/^Web address/)).toHaveValue(slug);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("button", { name: "Create workspace" }).click();
      await page.getByRole("button", { name: "Skip for now" }).click();
      await page.waitForURL(`**/w/${slug}/dashboard`);

      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");
      await expect(page.getByRole("heading", { level: 2, name: "Set up your workspace" })).toBeVisible();
      for (const step of ["Connect a social account", "Create your first post", "Invite your team"]) {
        await expect(page.getByRole("heading", { level: 3, name: step })).toBeVisible();
      }
      // The creator is the owner: every open step has its action.
      await expect(page.getByRole("link", { name: "Open accounts" })).toHaveAttribute(
        "href",
        `/w/${slug}/accounts`,
      );
      await expect(page.getByRole("link", { name: "Create a post" })).toBeVisible();

      // No stat cards and no list widgets: nothing is shown as zero.
      for (const widget of [...STAT_CARDS, ...WIDGETS]) {
        await expect(page.getByRole("heading", { name: widget, exact: true })).toHaveCount(0);
      }
      await expect(page.getByText(/could not be loaded/)).toHaveCount(0);
    } finally {
      // Delete the workspace again, whatever happened above.
      try {
        await page.goto(`/w/${slug}/settings/workspace`);
        await page.getByRole("button", { name: "Delete workspace" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel(/^Type .* to confirm/).fill(name);
        await dialog.getByRole("button", { name: "Delete workspace" }).click();
        await page.waitForURL("**/workspaces");
      } finally {
        await context.close();
      }
    }
  });
});
