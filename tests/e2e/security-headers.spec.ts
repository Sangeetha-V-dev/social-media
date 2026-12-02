import { expect, test, type Page } from "@playwright/test";

/** Collects Content-Security-Policy violations the browser reports on a page. */
async function trackViolations(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const store: string[] = [];
    (window as unknown as { __cspViolations: string[] }).__cspViolations = store;
    document.addEventListener("securitypolicyviolation", (event) => {
      store.push(`${event.effectiveDirective} blocked ${event.blockedURI || "inline"}`);
    });
  });
  return () => page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
}

test("every page is served with the security headers", async ({ request }) => {
  const response = await request.get("/");
  const headers = response.headers();
  const csp = headers["content-security-policy"] ?? "";

  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("base-uri 'self'");
  expect(csp).toContain("form-action 'self'");
  // A production build never allows eval.
  expect(csp).not.toContain("unsafe-eval");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
});

for (const path of ["/", "/features", "/login", "/register"]) {
  test(`${path} works under the policy without a violation`, async ({ page }) => {
    const violations = await trackViolations(page);
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // Hydration finished: the theme script and the framework scripts all ran.
    await page.waitForLoadState("networkidle");
    expect(await violations()).toEqual([]);
  });
}

test("the signed-in app works under the policy without a violation", async ({ page }) => {
  const violations = await trackViolations(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill("editor@acme.test");
  await page.getByLabel(/^Password/).fill("SocialFlow-Local-1!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/(workspaces|w\/)/);

  for (const path of ["/w/acme/dashboard", "/w/acme/create", "/w/acme/calendar", "/w/acme/analytics", "/w/acme/media"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true })).toBeVisible();
    await page.waitForLoadState("networkidle");
  }
  expect(await violations()).toEqual([]);
});

test("the policy blocks a script from another origin", async ({ page }) => {
  const violations = await trackViolations(page);
  await page.goto("/");
  await page.evaluate(() => {
    const script = document.createElement("script");
    script.src = "https://example.invalid/evil.js";
    document.head.append(script);
  });
  await expect.poll(violations).toContainEqual(expect.stringContaining("script-src"));
});
