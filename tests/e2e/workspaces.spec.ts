import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";

/**
 * Workspaces: onboarding, the workspace list, workspace and profile settings, and tenant
 * isolation. Runs against the local Supabase stack with the users from supabase/seed.sql.
 *
 * Re-runnable: every workspace created here has a unique name and is deleted again through
 * the user interface. The two Playwright projects use different seed users where a test
 * changes something that belongs to the user.
 */

const PASSWORD = "SocialFlow-Local-1!";

/** Users whose own data a test changes, one per Playwright project so runs do not collide. */
const ACTORS: Record<string, { creator: string; profile: string; profileWorkspace: string }> = {
  chromium: { creator: "owner@globex.test", profile: "editor@globex.test", profileWorkspace: "globex" },
  mobile: { creator: "admin@globex.test", profile: "contributor@globex.test", profileWorkspace: "globex" },
};

function actorsFor(projectName: string) {
  const actors = ACTORS[projectName];
  if (!actors) throw new Error(`No test users are assigned to the Playwright project "${projectName}".`);
  return actors;
}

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

async function expectNotFound(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
}

test.describe("onboarding and workspace settings", () => {
  test("create a workspace from onboarding, rename it and delete it", async ({ browser, baseURL }, testInfo) => {
    const { creator } = actorsFor(testInfo.project.name);
    const stamp = Date.now().toString(36);
    const name = `E2E ${testInfo.project.name} ${stamp}`;
    const slug = `e2e-${testInfo.project.name}-${stamp}`;
    const renamed = `${name} renamed`;

    const { context, page } = await openAs(browser, baseURL, creator, "/onboarding", {
      timezoneId: "Europe/Berlin",
    });
    try {
      // Step 1: name and web address. The address is suggested from the name.
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Set up your workspace");
      await page.getByLabel(/^Workspace name/).fill(name);
      await expect(page.getByLabel(/^Web address/)).toHaveValue(slug);
      await page.getByRole("button", { name: "Continue" }).click();

      // Step 2: the time zone of the browser is preselected. Focus moves to the step heading.
      const timeZoneHeading = page.getByRole("heading", { name: "Choose the time zone" });
      await expect(timeZoneHeading).toBeFocused();
      await expect(page.getByRole("combobox", { name: /Time zone/ })).toHaveValue("Europe/Berlin");
      await page.getByRole("button", { name: "Create workspace" }).click();

      // Step 3: connecting an account can be skipped.
      await expect(page.getByRole("heading", { name: "Connect your first account" })).toBeVisible();
      await page.getByRole("button", { name: "Skip for now" }).click();
      await page.waitForURL(`**/w/${slug}/dashboard`);

      // The new workspace is in the list of the creator.
      await page.goto("/workspaces");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your workspaces");
      await expect(page.getByRole("link", { name: new RegExp(name) })).toBeVisible();

      // Settings → Workspace: the creator is the owner and can rename it.
      await page.goto(`/w/${slug}/settings/workspace`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Workspace");
      const settingsNav = page.getByRole("navigation", { name: "Settings" });
      await expect(settingsNav.getByRole("link", { name: "Workspace" })).toHaveAttribute("aria-current", "page");
      await expect(settingsNav.getByRole("link", { name: "Profile" })).toBeVisible();
      await expect(page.getByRole("combobox", { name: /Time zone/ })).toHaveValue("Europe/Berlin");

      await page.getByLabel(/^Workspace name/).fill(renamed);
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByText("Workspace settings saved")).toBeVisible();
      await page.reload();
      await expect(page.getByLabel(/^Workspace name/)).toHaveValue(renamed);

      // Danger zone: the delete button stays disabled until the name is typed exactly.
      await page.getByRole("button", { name: "Delete workspace" }).click();
      const dialog = page.getByRole("dialog");
      const confirmDelete = dialog.getByRole("button", { name: "Delete workspace" });
      await dialog.getByLabel(/^Type .* to confirm/).fill("something else");
      await expect(confirmDelete).toBeDisabled();
      await dialog.getByLabel(/^Type .* to confirm/).fill(renamed);
      await confirmDelete.click();
      await page.waitForURL("**/workspaces");
      await expect(page.getByRole("link", { name: new RegExp(name) })).toHaveCount(0);

      // A deleted workspace is closed at once.
      await expectNotFound(page, `/w/${slug}/dashboard`);
    } finally {
      await context.close();
    }
  });

  test("a web address that is already taken is reported on the first step", async ({ browser, baseURL }, testInfo) => {
    const { creator } = actorsFor(testInfo.project.name);
    const { context, page } = await openAs(browser, baseURL, creator, "/onboarding");
    try {
      await page.getByLabel(/^Workspace name/).fill("Acme");
      // "acme" is the seed workspace of the other tenant.
      await page.getByLabel(/^Web address/).fill("acme");
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("button", { name: "Create workspace" }).click();

      await expect(page.getByRole("heading", { name: "Name your workspace" })).toBeVisible();
      await expect(page.getByText("That web address is already taken. Choose another one.")).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("the first step validates the name and the address before continuing", async ({ browser, baseURL }, testInfo) => {
    const { creator } = actorsFor(testInfo.project.name);
    const { context, page } = await openAs(browser, baseURL, creator, "/onboarding");
    try {
      await page.getByLabel(/^Workspace name/).fill("A");
      await page.getByLabel(/^Web address/).fill("Not A Slug!");
      await page.getByRole("button", { name: "Continue" }).click();

      await expect(page.getByText("Use at least 2 characters")).toBeVisible();
      await expect(page.getByText("Use 3 to 40 lower-case letters, numbers or hyphens")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Name your workspace" })).toBeVisible();
    } finally {
      await context.close();
    }
  });
});

test.describe("workspace list and isolation", () => {
  test("the workspace list shows only the workspaces of the signed-in user", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, "viewer@acme.test", "/workspaces");
    try {
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your workspaces");
      await expect(page.getByRole("link", { name: /Acme Inc/ })).toBeVisible();
      await expect(page.getByText("Globex Corporation")).toHaveCount(0);

      await page.getByRole("link", { name: /Acme Inc/ }).click();
      await page.waitForURL("**/w/acme/dashboard");
    } finally {
      await context.close();
    }
  });

  test("a member of acme gets not-found for every globex page", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, "editor@acme.test", "/w/acme/dashboard");
    try {
      for (const path of [
        "/w/globex/dashboard",
        "/w/globex/team",
        "/w/globex/settings/workspace",
        "/w/globex/settings/profile",
        // A slug that does not exist answers exactly like a workspace of somebody else.
        "/w/no-such-workspace/team",
      ]) {
        await expectNotFound(page, path);
        await expect(page.getByText("Globex Corporation")).toHaveCount(0);
        await expect(page.getByText("@globex.test")).toHaveCount(0);
      }
    } finally {
      await context.close();
    }
  });

  test("a viewer reads the workspace settings but cannot change or delete", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, "viewer@acme.test", "/w/acme/settings/workspace");
    try {
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Workspace");
      await expect(page.getByLabel(/^Workspace name/)).toHaveValue("Acme Inc");
      await expect(page.getByLabel(/^Workspace name/)).toBeDisabled();
      await expect(page.getByText("Only an owner or admin can change them.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Delete workspace" })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("an admin can edit the workspace settings but does not see the delete section", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, "admin@acme.test", "/w/acme/settings/workspace");
    try {
      await expect(page.getByLabel(/^Workspace name/)).toBeEnabled();
      await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Delete workspace" })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

test.describe("profile settings", () => {
  test("the theme is saved to the profile and applied without a reload", async ({ browser, baseURL }, testInfo) => {
    const { profile, profileWorkspace } = actorsFor(testInfo.project.name);
    const path = `/w/${profileWorkspace}/settings/profile`;
    const { context, page } = await openAs(browser, baseURL, profile, path, { colorScheme: "light" });
    try {
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Profile");
      await expect(page.getByLabel(/^Email address/)).toHaveValue(profile);
      await expect(page.getByLabel(/^Email address/)).toBeDisabled();

      await page.getByRole("combobox", { name: /^Theme/ }).selectOption("dark");
      await page.getByRole("button", { name: "Save profile" }).click();
      await expect(page.getByText("Profile saved")).toBeVisible();
      await expect(page.locator("html")).toHaveClass(/dark/);

      const themeCookie = (await context.cookies()).find((cookie) => cookie.name === "theme");
      expect(themeCookie?.value).toBe("dark");

      // The choice comes back from the profile after a reload.
      await page.reload();
      await expect(page.locator("html")).toHaveClass(/dark/);
      await expect(page.getByRole("combobox", { name: /^Theme/ })).toHaveValue("dark");
    } finally {
      // Put the seed user back so the next run starts from the same state.
      await page.goto(path);
      await page.getByRole("combobox", { name: /^Theme/ }).selectOption("system");
      await page.getByRole("button", { name: "Save profile" }).click();
      await expect(page.getByText("Profile saved")).toBeVisible();
      await context.close();
    }
  });

  test("an empty name is refused with a message on the field", async ({ browser, baseURL }, testInfo) => {
    const { profile, profileWorkspace } = actorsFor(testInfo.project.name);
    const { context, page } = await openAs(browser, baseURL, profile, `/w/${profileWorkspace}/settings/profile`);
    try {
      await page.getByLabel(/^Full name/).fill("   ");
      await page.getByRole("button", { name: "Save profile" }).click();
      await expect(page.getByText("Enter your name")).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
