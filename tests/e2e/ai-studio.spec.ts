import { expect, test, type Page } from "@playwright/test";

import { ACME_ID, OWNER, VIEWER, localAdmin, must, openAs, type Db } from "./engagement-helpers";

/**
 * AI Studio with the FAKE provider. The app under test must run with `AI_PROVIDER=fake`
 * (playwright.config.ts `webServer.env`); no AI key is needed and no real provider is called.
 * Every generated text carries "FAKE AI OUTPUT" and the page labels it "Synthetic test output".
 *
 * Credits: the meter test uses `acme` (pro plan). The "no credits left" test uses `globex`
 * (free plan, 20 credits) so that it cannot disable the tools for the other tests, which run
 * at the same time in the other Playwright project. Its counter is left at the limit: no other
 * spec uses AI in `globex`, and a database reset clears it.
 */

const STUDIO = "/w/acme/ai-studio";
const GLOBEX_OWNER = "owner@globex.test";
const FAKE_MARKER = "FAKE AI OUTPUT";

let admin: Db;
const createdPosts: string[] = [];

function currentPeriod(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

async function remaining(page: Page): Promise<number> {
  const value = await page.locator('[data-slot="ai-credits"]').first().getAttribute("data-remaining");
  return Number(value);
}

async function generateCaptions(page: Page, topic: string) {
  const panel = page.getByRole("tabpanel", { name: "Captions" });
  await panel.getByRole("textbox", { name: /What is the post about/ }).fill(topic);
  await panel.getByRole("button", { name: "Generate captions" }).click();
  await expect(panel.locator('[data-slot="ai-result"]').first()).toBeVisible();
  return panel;
}

test.beforeAll(() => {
  admin = localAdmin();
});

test.afterAll(async () => {
  for (const postId of createdPosts) {
    await admin.from("posts").delete().eq("workspace_id", ACME_ID).eq("id", postId);
  }
});

test.describe("AI Studio", () => {
  test("shows the six tools and keeps the open tool in the address", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, STUDIO);
    try {
      await expect(page.getByRole("heading", { level: 1, name: "AI Studio" })).toBeVisible();
      const tabs = page.getByRole("tablist", { name: "AI tools" });
      await expect(tabs.getByRole("tab")).toHaveText(["Captions", "Hashtags", "Rewrite", "Repurpose", "Ideas", "Campaign"]);
      await expect(tabs.getByRole("tab", { name: "Captions" })).toHaveAttribute("aria-selected", "true");

      await tabs.getByRole("tab", { name: "Rewrite" }).click();
      await expect(page).toHaveURL(/tool=rewrite/);
      await expect(page.getByRole("tabpanel", { name: "Rewrite" }).getByRole("textbox", { name: /Text to rewrite/ })).toBeVisible();

      // The address alone opens the tool; an unknown tool opens the first one.
      await page.goto(`${STUDIO}?tool=ideas`);
      await expect(tabs.getByRole("tab", { name: "Ideas" })).toHaveAttribute("aria-selected", "true");
      await page.goto(`${STUDIO}?tool=nonsense`);
      await expect(tabs.getByRole("tab", { name: "Captions" })).toHaveAttribute("aria-selected", "true");

      // The tabs work with the keyboard.
      await tabs.getByRole("tab", { name: "Captions" }).focus();
      await page.keyboard.press("ArrowRight");
      await expect(tabs.getByRole("tab", { name: "Hashtags" })).toHaveAttribute("aria-selected", "true");
    } finally {
      await context.close();
    }
  });

  test("generates captions, labels them as synthetic and uses a credit", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, STUDIO);
    try {
      await expect(page.locator('[data-slot="ai-credits"]').first()).toBeVisible();
      const before = await remaining(page);

      const panel = await generateCaptions(page, "Our spring sale starts on Monday");

      const results = panel.locator('[data-slot="ai-result"]');
      await expect(results.first().locator('[data-slot="ai-result-text"]')).toContainText(FAKE_MARKER);
      await expect(results.first().getByText("Synthetic test output")).toBeVisible();
      await expect(results.first().getByRole("button", { name: "Copy" })).toBeVisible();
      await expect(results.first().getByRole("button", { name: "Use in composer" })).toBeVisible();

      // The meter went down (the other Playwright project may use credits of acme too).
      await expect.poll(() => remaining(page)).toBeLessThan(before);

      // The call is in the log of the workspace, as a success of the fake provider.
      const log = must(
        await admin
          .from("ai_generations")
          .select("kind, provider, status, credits_used")
          .eq("workspace_id", ACME_ID)
          .eq("kind", "caption")
          .order("created_at", { ascending: false })
          .limit(1)
          .single(),
        "read the newest caption generation",
      );
      expect(log).toMatchObject({ provider: "fake", status: "succeeded", credits_used: 1 });
    } finally {
      await context.close();
    }
  });

  test("Use in composer opens the composer with the caption as editable text", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, STUDIO);
    try {
      const panel = await generateCaptions(page, "A new sourdough loaf");
      const first = panel.locator('[data-slot="ai-result"]').first();
      const caption = (await first.locator('[data-slot="ai-result-text"]').innerText()).trim();

      await first.getByRole("button", { name: "Use in composer" }).click();
      await page.waitForURL(/\/w\/acme\/posts\/[0-9a-f-]{36}\/edit$/);
      const postId = page.url().split("/posts/")[1]?.split("/")[0] ?? "";
      createdPosts.push(postId);

      const editor = page.getByRole("main").getByRole("textbox", { name: "Post text" }).last();
      await expect(editor).toHaveValue(caption);
      // It is ordinary text: it can be changed.
      await editor.fill(`${caption} Edited by a person.`);
      await expect(editor).toHaveValue(`${caption} Edited by a person.`);

      // A draft, marked as started from AI, and not scheduled.
      const post = must(
        await admin.from("posts").select("status, source, scheduled_at").eq("workspace_id", ACME_ID).eq("id", postId).single(),
        "read the draft",
      );
      expect(post).toMatchObject({ status: "draft", source: "ai", scheduled_at: null });
    } finally {
      await context.close();
    }
  });

  test("disables the tools with the message when the credits are used up", async ({ browser, baseURL }) => {
    const globex = must(await admin.from("workspaces").select("id, plan_id").eq("slug", "globex").single(), "read globex");
    const plan = must(await admin.from("subscription_plans").select("limits").eq("id", globex.plan_id).single(), "read the plan");
    const limit = (plan.limits as { ai_credits_per_month?: number }).ai_credits_per_month ?? 0;
    must(
      await admin
        .from("usage_counters")
        .upsert(
          { workspace_id: globex.id, period_start: currentPeriod(), metric: "ai_credits", value: limit },
          { onConflict: "workspace_id,period_start,metric" },
        )
        .select("value")
        .single(),
      "set the AI credits of globex to the limit",
    );

    const { context, page } = await openAs(browser, baseURL, GLOBEX_OWNER, "/w/globex/ai-studio");
    try {
      const panel = page.getByRole("tabpanel", { name: "Captions" });
      await expect(panel.locator('[data-slot="ai-blocked"]')).toContainText("used all of its AI credits for this month");
      await expect(panel.getByRole("button", { name: "Generate captions" })).toBeDisabled();
      await expect(panel.getByRole("textbox", { name: /What is the post about/ })).toBeDisabled();
      await expect(page.locator('[data-slot="ai-credits"]').first()).toHaveAttribute("data-remaining", "0");

      // Every tool is blocked, not only the first.
      await page.getByRole("tab", { name: "Hashtags" }).click();
      await expect(page.getByRole("tabpanel", { name: "Hashtags" }).getByRole("button", { name: "Suggest hashtags" })).toBeDisabled();
    } finally {
      await context.close();
    }
  });

  test("a viewer has no AI Studio", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, VIEWER, "/w/acme/dashboard");
    try {
      await page.goto(STUDIO);
      // The not-found page: no heading of the section and no tools.
      await expect(page.getByRole("heading", { level: 1, name: "AI Studio" })).toHaveCount(0);
      await expect(page.getByRole("tablist", { name: "AI tools" })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
