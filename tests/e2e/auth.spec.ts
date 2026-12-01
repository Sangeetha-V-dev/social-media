import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { waitForAuthLink } from "../helpers/mailpit";

/**
 * Authentication flows against the local Supabase stack. Emails are read from the
 * local mail catcher (Mailpit). Every run uses new random addresses, so the spec
 * can be repeated without resetting the database.
 */

const SEED_USER = { email: "owner@acme.test", password: "SocialFlow-Local-1!" };
const GENERIC_LOGIN_ERROR =
  "Email or password is incorrect. If you have just registered, confirm your email first.";
/** Where a signed-in person may land: the workspace list, onboarding, or a workspace. */
const SIGNED_IN_URL = /\/(workspaces|onboarding|w\/)/;

function uniqueEmail(label: string): string {
  return `e2e-${label}-${randomUUID()}@example.test`;
}

async function register(page: Page, email: string, password: string) {
  await page.goto("/register");
  await page.getByLabel("Name").fill("E2E Tester");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/verify-email\?email=/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Check your inbox");
}

async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** Alerts inside the page content. Next.js adds its own `role="alert"` route announcer outside it. */
function formAlert(page: Page) {
  return page.locator("#main-content").getByRole("alert");
}

/** The proxy sends a signed-in person away from /login, so this proves there is a session. */
async function expectSignedIn(page: Page) {
  await page.goto("/login");
  await expect(page).not.toHaveURL(/\/login/);
}

test("register, confirm the email from the inbox and land signed in", async ({ page }) => {
  const email = uniqueEmail("register");
  const startedAt = new Date(Date.now() - 2_000);

  await register(page, email, "Register-Flow-Pass-1!");
  await expect(page.getByText(email)).toBeVisible();

  const link = await waitForAuthLink(email, "confirmation", { since: startedAt });
  await page.goto(link);

  await expect(page).toHaveURL(SIGNED_IN_URL);
  await expectSignedIn(page);
});

test("sign-up with an address that already has an account shows the same screen", async ({
  page,
}) => {
  await register(page, SEED_USER.email, "Another-Password-1!");

  await expect(page.getByText(SEED_USER.email)).toBeVisible();
  await expect(formAlert(page)).toHaveCount(0);
});

test("a seed user signs in with email and password", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");

  await signIn(page, SEED_USER.email, SEED_USER.password);

  await expect(page).toHaveURL(SIGNED_IN_URL);
  await expectSignedIn(page);
});

test("a wrong password shows the generic error and keeps the address", async ({ page }) => {
  // Focus handling needs the hydrated form, so wait for the scripts to finish loading.
  await page.goto("/login", { waitUntil: "networkidle" });

  await signIn(page, SEED_USER.email, "definitely-not-the-password");

  const alert = formAlert(page);
  await expect(alert).toHaveText(GENERIC_LOGIN_ERROR);
  await expect(alert).toBeFocused();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel("Email")).toHaveValue(SEED_USER.email);
});

test("a signed-out visit to a protected path goes to /login and returns after sign-in", async ({
  page,
}) => {
  await page.goto("/w/acme/dashboard");

  await expect(page).toHaveURL(/\/login\?next=%2Fw%2Facme%2Fdashboard/);

  await signIn(page, SEED_USER.email, SEED_USER.password);

  await expect(page).toHaveURL(/\/w\/acme\/dashboard/);
});

test("an unsafe `next` value is ignored after sign-in", async ({ page }) => {
  await page.goto("/login?next=https%3A%2F%2Fevil.example%2F");

  await signIn(page, SEED_USER.email, SEED_USER.password);

  await expect(page).toHaveURL(SIGNED_IN_URL);
  expect(new URL(page.url()).hostname).not.toBe("evil.example");
});

test("forgot password: the reset link from the inbox sets a new password that works", async ({
  page,
  context,
}) => {
  const email = uniqueEmail("reset");
  const oldPassword = "Old-Password-Flow-1!";
  const newPassword = "New-Password-Flow-2!";

  // An account of our own, confirmed through its email link.
  await register(page, email, oldPassword);
  await page.goto(await waitForAuthLink(email, "confirmation"));
  await expect(page).toHaveURL(SIGNED_IN_URL);
  await context.clearCookies();

  // Ask for the reset link.
  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status")).toContainText("If an account exists for that address");

  // Open it and choose the new password.
  await page.goto(await waitForAuthLink(email, "recovery"));
  await expect(page).toHaveURL(/\/reset-password/);
  await page.getByLabel("New password").fill(newPassword);
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page).toHaveURL(SIGNED_IN_URL);

  // The new password signs in from a clean browser state.
  await context.clearCookies();
  await page.goto("/login");
  await signIn(page, email, newPassword);
  await expect(page).toHaveURL(SIGNED_IN_URL);
  await expectSignedIn(page);
});

test("forgot password answers the same for an address without an account", async ({ page }) => {
  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(uniqueEmail("nobody"));
  await page.getByRole("button", { name: "Send reset link" }).click();

  await expect(page.getByRole("status")).toContainText("If an account exists for that address");
});

test("an invalid confirmation link goes to /login with a generic error", async ({ page }) => {
  await page.goto("/auth/confirm?token_hash=not-a-real-token&type=email&next=/workspaces");

  await expect(page).toHaveURL(/\/login\?error=link_invalid/);
  await expect(formAlert(page)).toContainText("That link is invalid or has expired");
});

test("the reset page without a session offers a new link instead of a form", async ({ page }) => {
  await page.goto("/reset-password");

  await expect(formAlert(page)).toContainText("This reset link is no longer valid");
  await expect(page.getByRole("link", { name: "Request a new link" })).toBeVisible();
  await expect(page.getByLabel("New password")).toHaveCount(0);
});

test("the register form reports invalid input next to the fields", async ({ page }) => {
  await page.goto("/register", { waitUntil: "networkidle" });
  await page.getByLabel("Name").fill("E2E Tester");
  await page.getByLabel("Email").fill("not-an-email");
  await page.getByLabel("Password").fill("short");
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(formAlert(page)).toBeFocused();
  await expect(page.getByText("Enter a valid email address")).toBeVisible();
  await expect(page.getByText("Use at least 10 characters")).toBeVisible();
  await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
});

for (const { path, heading } of [
  { path: "/login", heading: "Sign in" },
  { path: "/register", heading: "Create your account" },
  { path: "/forgot-password", heading: "Reset your password" },
  { path: "/verify-email", heading: "Check your inbox" },
] as const) {
  test(`${path} has one h1 and no accessibility violations`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);

    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });
}
