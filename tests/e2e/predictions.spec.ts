import { expect, test, type Browser } from "@playwright/test";

/**
 * Predictions page with the users from supabase/seed.sql on the local stack.
 *
 * The seed has no trained model and no measured posts, so the only honest page is
 * "Not enough data yet" with no estimate, no accuracy figure and no best-time cell.
 * The spec only reads: it inserts nothing and needs no clean-up.
 */

const PASSWORD = "SocialFlow-Local-1!";
const VIEWER = "viewer@acme.test";
const PREDICTIONS = "/w/acme/predictions";
const LINKEDIN_ACCOUNT = "aaaaaaaa-0000-4000-8000-0000000000a2";

/** Signs in through the real login form in a fresh context and lands on `next`. */
async function openAs(browser: Browser, baseURL: string | undefined, email: string, next: string) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname === new URL(next, "http://localhost").pathname);
  return { context, page };
}

test("without enough history the page says “Not enough data yet” and shows no numbers", async ({ browser, baseURL }) => {
  const { context, page } = await openAs(browser, baseURL, VIEWER, PREDICTIONS);
  try {
    // The page signed in from stays in the document, hidden; use the visible main area.
    const main = page.locator("#main-content").filter({ visible: true });
    await expect(main.getByRole("heading", { level: 1 })).toHaveText("Predictions");

    // Model quality: the sentence, and not a single measured figure.
    const quality = main.locator("[data-model-quality]");
    await expect(quality).toBeVisible();
    await expect(quality).not.toHaveAttribute("data-model-quality", "ready");
    await expect(quality).toContainText("Not enough data yet");
    await expect(main.locator("[data-quality-number]")).toHaveCount(0);

    // No draft estimate can be asked for, and none is shown.
    await expect(main.locator("[data-predict-draft='unavailable']")).toContainText("Not enough data yet");
    await expect(main.getByRole("button", { name: "Predict", exact: true })).toHaveCount(0);
    await expect(main.locator("[data-prediction='ready']")).toHaveCount(0);

    // Best time: the chart's empty state, no cell and no suggested time.
    const bestTimes = main.locator("[data-best-times]");
    await expect(bestTimes).toHaveAttribute("data-best-times", "none");
    await expect(bestTimes.getByRole("heading", { name: "Not enough data yet" })).toBeVisible();
    await expect(bestTimes.getByRole("button", { name: "View as table" })).toHaveCount(0);

    // Nowhere on the page is there a percentage, a confidence label or the word "Estimate" on a value.
    await expect(main).not.toContainText("%");
    await expect(main).not.toContainText(/(Low|Medium|High) confidence/);
    await expect(main.getByText("No estimate has been stored for this account yet.", { exact: false })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("another account can be chosen with the keyboard and is just as honest", async ({ browser, baseURL }) => {
  const { context, page } = await openAs(browser, baseURL, VIEWER, PREDICTIONS);
  try {
    const picker = page.getByRole("group", { name: "Choose an account" });
    await picker.getByLabel("Account", { exact: true }).selectOption({ label: "Acme (mock LinkedIn Page) (LinkedIn)" });
    await picker.getByRole("button", { name: "Show" }).press("Enter");
    await page.waitForURL((url) => url.searchParams.get("account") === LINKEDIN_ACCOUNT);

    // The page signed in from stays in the document, hidden; use the visible main area.
    const main = page.locator("#main-content").filter({ visible: true });
    await expect(main.locator("[data-model-quality]")).toContainText("Not enough data yet");
    await expect(main.locator("[data-quality-number]")).toHaveCount(0);
    await expect(main).not.toContainText("%");
  } finally {
    await context.close();
  }
});

test("an account id from another workspace falls back to an own account", async ({ browser, baseURL }) => {
  // The mock Facebook Page of globex.
  const foreign = "bbbbbbbb-0000-4000-8000-0000000000b1";
  const { context, page } = await openAs(browser, baseURL, VIEWER, `${PREDICTIONS}?account=${foreign}`);
  try {
    // The page signed in from stays in the document, hidden; use the visible main area.
    const main = page.locator("#main-content").filter({ visible: true });
    await expect(main.getByRole("heading", { level: 1 })).toHaveText("Predictions");
    await expect(main).not.toContainText("Globex");
    await expect(main.locator("[data-model-quality]")).toContainText("Not enough data yet");
  } finally {
    await context.close();
  }
});

test("a signed-out visitor is sent to the login page", async ({ page }) => {
  await page.goto(PREDICTIONS);
  await page.waitForURL((url) => url.pathname === "/login");
});
