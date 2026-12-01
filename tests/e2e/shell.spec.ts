import AxeBuilder from "@axe-core/playwright";
import { expect, test as base, type Browser, type Page } from "@playwright/test";

/**
 * Application shell: sidebar, header, mobile navigation, role-based links.
 * Runs against the local Supabase stack with the users from supabase/seed.sql.
 */

const PASSWORD = "SocialFlow-Local-1!";
const OWNER = "owner@acme.test";
const ADMIN = "admin@acme.test";
const VIEWER = "viewer@acme.test";
const DASHBOARD = "/w/acme/dashboard";

const DESKTOP = { width: 1440, height: 900 };
const TABLET = { width: 768, height: 1024 };
const PHONE = { width: 360, height: 740 };

/** Signs in through the real login form and waits for the dashboard. */
async function signIn(page: Page, email: string) {
  await page.goto(`/login?next=${encodeURIComponent(DASHBOARD)}`);
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(`**${DASHBOARD}`);
}

/** One login per worker and user; tests reuse the cookies, so the login form is not hammered. */
async function saveSession(browser: Browser, baseURL: string | undefined, email: string, file: string) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await signIn(page, email);
  await context.storageState({ path: file });
  await context.close();
}

const test = base.extend<object, { ownerSession: string; viewerSession: string }>({
  ownerSession: [
    async ({ browser }, use, workerInfo) => {
      const file = workerInfo.project.outputDir + `/shell-owner-${workerInfo.workerIndex}.json`;
      await saveSession(browser, workerInfo.project.use.baseURL, OWNER, file);
      await use(file);
    },
    { scope: "worker" },
  ],
  viewerSession: [
    async ({ browser }, use, workerInfo) => {
      const file = workerInfo.project.outputDir + `/shell-viewer-${workerInfo.workerIndex}.json`;
      await saveSession(browser, workerInfo.project.use.baseURL, VIEWER, file);
      await use(file);
    },
    { scope: "worker" },
  ],
});

async function openAs(browser: Browser, session: string, baseURL: string | undefined, viewport = DESKTOP) {
  const context = await browser.newContext({ storageState: session, baseURL, viewport });
  return { context, page: await context.newPage() };
}

async function expectNoHorizontalScroll(page: Page) {
  const result = await page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const overflow = document.documentElement.scrollWidth - viewport;
    // Name the widest offenders so a failure says what to fix.
    const offenders = Array.from(document.querySelectorAll<HTMLElement>("body *"))
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.right <= viewport + 1) return false;
        // Content clipped by a scroll container that itself fits does not widen the page.
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          if (parent === document.body || parent === document.documentElement) break;
          const clips = getComputedStyle(parent).overflowX !== "visible";
          if (clips && parent.getBoundingClientRect().right <= viewport + 1) return false;
        }
        // Report the outermost offender only, not everything inside it.
        const parentRect = element.parentElement?.getBoundingClientRect();
        return !parentRect || parentRect.right <= viewport + 1;
      })
      .slice(0, 6)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        const classes = (element.getAttribute("class") ?? "").slice(0, 90);
        return `<${element.tagName.toLowerCase()} class="${classes}"> right=${Math.round(rect.right)}`;
      });
    return { overflow, offenders };
  });
  expect(result.overflow, `Elements wider than the viewport:\n${result.offenders.join("\n")}`).toBeLessThanOrEqual(0);
}

const sidebarNav = (page: Page) => page.getByRole("navigation", { name: "Workspace", exact: true });
const bottomBar = (page: Page) => page.getByRole("navigation", { name: "Quick navigation" });

test.describe("shell for an owner", () => {
  test("the dashboard renders inside the shell after signing in", async ({ browser, ownerSession, baseURL }) => {
    const { context, page } = await openAs(browser, ownerSession, baseURL);
    await page.goto(DASHBOARD);

    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(sidebarNav(page)).toBeVisible();
    await expect(page.locator("main#main-content")).toHaveCount(1);
    await expect(sidebarNav(page).getByRole("link", { name: "Dashboard" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // The shell names the current workspace, from real data.
    await expect(page.getByText("Acme Inc", { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^Notifications/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Account menu/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Switch workspace/ })).toBeVisible();

    await context.close();
  });

  test("every navigation link opens a page with exactly one h1", async ({ browser, ownerSession, baseURL }) => {
    test.slow();
    const { context, page } = await openAs(browser, ownerSession, baseURL);
    await page.goto(DASHBOARD);

    const links = sidebarNav(page).getByRole("link");
    await expect(links).toHaveCount(14);
    const targets = await links.evaluateAll((elements) =>
      elements.map((element) => ({
        name: element.textContent?.trim() ?? "",
        href: element.getAttribute("href") ?? "",
      })),
    );

    for (const target of targets) {
      await test.step(`${target.name} (${target.href})`, async () => {
        await page.goto(target.href);
        const heading = page.getByRole("heading", { level: 1 });
        await expect(heading).toHaveCount(1);
        await expect(heading).not.toHaveText("Page not found");
        await expect(sidebarNav(page).getByRole("link", { name: target.name, exact: true })).toHaveAttribute(
          "aria-current",
          "page",
        );
      });
    }

    await context.close();
  });

  test("the skip link is first in the tab order and targets the main content", async ({
    browser,
    ownerSession,
    baseURL,
  }) => {
    const { context, page } = await openAs(browser, ownerSession, baseURL);
    await page.goto(DASHBOARD);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await page.keyboard.press("Tab");
    const skipLink = page.getByRole("link", { name: "Skip to content" });
    await expect(skipLink).toBeFocused();
    await expect(skipLink).toHaveAttribute("href", "#main-content");

    await context.close();
  });

  test("the sidebar collapse survives a reload", async ({ browser, ownerSession, baseURL }) => {
    const { context, page } = await openAs(browser, ownerSession, baseURL);
    await page.goto(DASHBOARD);

    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();

    await page.reload();

    // Rendered collapsed by the server from the cookie: no expanded frame first.
    await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Collapse sidebar" })).toHaveCount(0);
    // Icons only, but the links keep their names.
    await expect(sidebarNav(page).getByRole("link", { name: "Calendar" })).toBeVisible();

    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await page.reload();
    await expect(page.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();

    await context.close();
  });

  test("the notifications panel opens and closes with Esc", async ({ browser, ownerSession, baseURL }) => {
    const { context, page } = await openAs(browser, ownerSession, baseURL);
    await page.goto(DASHBOARD);

    const bell = page.getByRole("button", { name: /^Notifications/ });
    await bell.click();
    const panel = page.getByRole("dialog", { name: "Notifications" });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("link", { name: "View all notifications" })).toHaveAttribute(
      "href",
      "/w/acme/notifications",
    );

    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(bell).toBeFocused();

    await context.close();
  });

  for (const theme of ["light", "dark"] as const) {
    test(`the dashboard has no accessibility violations in the ${theme} theme`, async ({
      browser,
      ownerSession,
      baseURL,
    }) => {
      const { context, page } = await openAs(browser, ownerSession, baseURL);
      await context.addCookies([
        { name: "theme", value: theme, url: baseURL ?? "http://localhost:3000" },
      ]);
      await page.goto(DASHBOARD);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");
      if (theme === "dark") await expect(page.locator("html")).toHaveClass(/dark/);
      else await expect(page.locator("html")).not.toHaveClass(/dark/);

      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations).toEqual([]);

      await context.close();
    });
  }

  test("another tenant's workspace is not found", async ({ browser, ownerSession, baseURL }) => {
    const { context, page } = await openAs(browser, ownerSession, baseURL);
    await page.goto("/w/globex/dashboard");

    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
    // Nothing of the other workspace is shown: no shell, no name.
    await expect(sidebarNav(page)).toHaveCount(0);
    await expect(page.getByText("Globex")).toHaveCount(0);

    await context.close();
  });

  test("the layout fits at 768 and 1440 px without horizontal scrolling", async ({
    browser,
    ownerSession,
    baseURL,
  }) => {
    const { context, page } = await openAs(browser, ownerSession, baseURL, TABLET);
    await page.goto(DASHBOARD);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");

    // 768: drawer button instead of the fixed sidebar, no bottom bar.
    await expect(page.getByRole("button", { name: "Open navigation" })).toBeVisible();
    await expect(sidebarNav(page)).toBeHidden();
    await expect(bottomBar(page)).toBeHidden();
    await expectNoHorizontalScroll(page);

    await page.setViewportSize(DESKTOP);
    await expect(sidebarNav(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Open navigation" })).toBeHidden();
    await expectNoHorizontalScroll(page);

    await context.close();
  });
});

test.describe("shell for a viewer", () => {
  test("items the role cannot use are hidden", async ({ browser, viewerSession, baseURL }) => {
    const { context, page } = await openAs(browser, viewerSession, baseURL);
    await page.goto(DASHBOARD);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");

    const nav = sidebarNav(page);
    for (const hidden of ["Create", "AI Studio", "Automations"]) {
      await expect(nav.getByRole("link", { name: hidden, exact: true })).toHaveCount(0);
    }
    for (const shown of ["Dashboard", "Calendar", "Posts", "Inbox", "Analytics", "Team", "Settings"]) {
      await expect(nav.getByRole("link", { name: shown, exact: true })).toBeVisible();
    }
    // The dashboard offers a viewer nothing it cannot do. ("Open accounts" is
    // allowed: a viewer may read the accounts page.)
    await expect(page.getByRole("main").getByRole("link", { name: /Create a post|Open team/ })).toHaveCount(0);

    await context.close();
  });

  test("the team page offers no invite control", async ({ browser, viewerSession, baseURL }) => {
    const { context, page } = await openAs(browser, viewerSession, baseURL);
    await page.goto("/w/acme/team");

    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByRole("button", { name: /invite/i })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /invite/i })).toHaveCount(0);

    await context.close();
  });

  test("a hidden section answers not-found when opened by URL, inside the shell", async ({
    browser,
    viewerSession,
    baseURL,
  }) => {
    const { context, page } = await openAs(browser, viewerSession, baseURL);

    for (const path of ["/w/acme/automations", "/w/acme/create", "/w/acme/ai-studio"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(sidebarNav(page)).toBeVisible();
    }

    await context.close();
  });
});

test.describe("shell on a phone", () => {
  test("the bottom bar replaces the sidebar and More opens the drawer", async ({
    browser,
    ownerSession,
    baseURL,
  }) => {
    const { context, page } = await openAs(browser, ownerSession, baseURL, PHONE);
    await page.goto(DASHBOARD);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");

    await expect(sidebarNav(page)).toBeHidden();
    const bar = bottomBar(page);
    await expect(bar).toBeVisible();
    await expect(bar.getByRole("listitem")).toHaveText(["Dashboard", "Calendar", "Create", "Inbox", "More"]);
    await expectNoHorizontalScroll(page);

    // Touch targets of at least 44 by 44 CSS px.
    for (const control of await bar.locator("a, button").all()) {
      const box = await control.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    }

    const more = bar.getByRole("button", { name: "More" });
    await more.click();
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("link", { name: "Automations" })).toBeVisible();
    await expect(drawer.getByRole("link", { name: "Settings" })).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(more).toBeFocused();

    await context.close();
  });

  test("the header button opens the drawer and following a link closes it", async ({
    browser,
    ownerSession,
    baseURL,
  }) => {
    const { context, page } = await openAs(browser, ownerSession, baseURL, PHONE);
    await page.goto(DASHBOARD);

    await page.getByRole("button", { name: "Open navigation" }).click();
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await expect(drawer).toBeVisible();

    await drawer.getByRole("link", { name: "Posts" }).click();
    await page.waitForURL("**/w/acme/posts");
    await expect(drawer).toBeHidden();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Posts");
    await expectNoHorizontalScroll(page);

    await context.close();
  });

  test("a viewer has no Create tab", async ({ browser, viewerSession, baseURL }) => {
    const { context, page } = await openAs(browser, viewerSession, baseURL, PHONE);
    await page.goto(DASHBOARD);

    await expect(bottomBar(page).getByRole("listitem")).toHaveText(["Dashboard", "Calendar", "Inbox", "More"]);

    await context.close();
  });
});

test.describe("sign out", () => {
  // A separate user: signing out ends that user's sessions, which the shared ones must survive.
  test("the account menu signs the user out", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page, ADMIN);

    await page.getByRole("button", { name: /^Account menu/ }).click();
    await expect(page.getByRole("menuitem", { name: "Profile" })).toHaveAttribute(
      "href",
      "/w/acme/settings/profile",
    );
    await page.getByRole("menuitem", { name: "Sign out" }).click();

    await page.waitForURL("**/login**");
    await page.goto(DASHBOARD);
    await expect(page).toHaveURL(/\/login/);
  });
});
