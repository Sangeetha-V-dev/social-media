import { expect, test, type Browser, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/database.types";

import { getLocalSupabaseEnv } from "../helpers/local-supabase-env.mjs";

/**
 * Composer, posts list and approval, with the users and mock accounts from supabase/seed.sql
 * on the local Supabase stack. The workspace `acme` requires approval.
 *
 * Re-runnable: every post a run creates has a title that starts with `e2e-<project>-` and is
 * removed before and after the tests with the owner's own session (Row Level Security
 * applies). Posts used as fixtures are created with the session of the user who writes them,
 * through the same database function the application uses. No secret key is needed.
 */

const PASSWORD = "SocialFlow-Local-1!";
const ACME_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const FACEBOOK_ACCOUNT = "aaaaaaaa-0000-4000-8000-0000000000a1";
const EDITOR_ID = "a0000000-0000-4000-8000-000000000003";
const POSTS = "/w/acme/posts";
const CREATE = "/w/acme/create";

const OWNER = "owner@acme.test";
const EDITOR = "editor@acme.test";
const CONTRIBUTOR = "contributor@acme.test";
const VIEWER = "viewer@acme.test";

type Db = SupabaseClient<Database>;

/** A Supabase client signed in as a seed user. Row Level Security applies to everything it does. */
async function signedInDb(email: string): Promise<Db> {
  const env = getLocalSupabaseEnv();
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("The local Supabase stack did not report its URL and publishable key.");

  const db = createClient<Database>(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await db.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`Could not sign in ${email} on the local stack: ${error.message}`);
  return db;
}

const prefixOf = (projectName: string) => `e2e-${projectName}-`;

/** Deletes the posts earlier runs of this project left behind (variants and media go with them). */
async function removeTestPosts(ownerDb: Db, projectName: string) {
  const { error } = await ownerDb
    .from("posts")
    .delete()
    .eq("workspace_id", ACME_ID)
    .like("title", `${prefixOf(projectName)}%`);
  if (error) throw new Error(`Could not remove the test posts: ${error.message}`);
}

/** A valid draft for the mock Facebook Page, written by whoever `db` is signed in as. */
async function createDraft(db: Db, title: string): Promise<string> {
  const { data, error } = await db.rpc("create_post_with_variants", {
    p_workspace_id: ACME_ID,
    p_payload: {
      title,
      content: "A draft created for an end-to-end test.",
      variants: [{ social_account_id: FACEBOOK_ACCOUNT }],
    },
  });
  if (error || typeof data !== "string") throw new Error(`Could not create a draft: ${error?.message ?? "no id"}`);
  return data;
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

const checks = (page: Page) => page.getByRole("region", { name: "Checks" });
const submitButton = (page: Page) => page.getByRole("button", { name: "Submit for approval" });

// The tests of one project share the cleanup, so they run one after another in one worker.
test.describe.configure({ mode: "default" });

let ownerDb: Db;

test.beforeAll(async ({}, testInfo) => {
  ownerDb = await signedInDb(OWNER);
  await removeTestPosts(ownerDb, testInfo.project.name);
});

test.afterAll(async ({}, testInfo) => {
  if (ownerDb) await removeTestPosts(ownerDb, testInfo.project.name);
});

test("a viewer reads the posts list without any control to create or change posts", async ({ browser, baseURL }) => {
  const { context, page } = await openAs(browser, baseURL, VIEWER, POSTS);
  try {
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Posts");
    const table = page.getByRole("table", { name: "Posts" });
    await expect(table.getByRole("row").filter({ hasText: "Launch day" })).toBeVisible();

    await expect(page.getByRole("link", { name: "Create post" })).toHaveCount(0);
    await expect(table.getByRole("checkbox")).toHaveCount(0);

    // The row menu offers reading only.
    await page.getByRole("button", { name: "Actions for Draft idea" }).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "View" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Edit" })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Duplicate" })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Delete" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // The tabs are links and filter the list.
    await page.getByRole("navigation", { name: "Posts by status" }).getByRole("link", { name: /^Failed/ }).click();
    await expect(page).toHaveURL(/tab=failed/);
    await expect(table.getByRole("row").filter({ hasText: "Weekend offer" })).toBeVisible();
    await expect(table.getByRole("row").filter({ hasText: "Launch day" })).toHaveCount(0);

    // The composer does not exist for a viewer.
    await page.goto(CREATE);
    await expect(page.getByLabel("Post text")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save draft" })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("a post with two variants: a validation error blocks submitting until it is fixed, then it is saved", async ({
  browser,
  baseURL,
}, testInfo) => {
  const title = `${prefixOf(testInfo.project.name)}two-variants-${Date.now()}`;
  const { context, page } = await openAs(browser, baseURL, CONTRIBUTOR, CREATE);
  try {
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Create post");

    await page.getByRole("checkbox", { name: /mock Facebook Page/ }).check();
    await page.getByRole("checkbox", { name: /mock LinkedIn Page/ }).check();
    await page.getByLabel("Title", { exact: true }).fill(title);
    await page.getByLabel("Post text").fill("Our spring collection is here.");

    // The live preview follows the text for both accounts.
    await expect(page.getByRole("article", { name: /Preview for Facebook/ })).toContainText("Our spring collection is here.");
    await expect(page.getByRole("article", { name: /Preview for LinkedIn/ })).toContainText("Our spring collection is here.");
    await expect(checks(page).getByRole("status")).toHaveText("No errors");
    await expect(submitButton(page)).toBeEnabled();

    // A link makes the post invalid for LinkedIn only: its link posts need a title.
    await page.getByLabel("Link", { exact: true }).fill("https://example.test/spring");
    await expect(checks(page).getByRole("status")).toContainText("1 error to fix");
    const linkedinIssues = checks(page).getByRole("list", { name: /^LinkedIn/ });
    await expect(linkedinIssues).toContainText("Add a title for the link");
    await expect(checks(page).getByText("Ready for Facebook")).toBeVisible();
    await expect(submitButton(page)).toBeDisabled();

    // Fix it on the LinkedIn tab, and give LinkedIn its own text.
    await page.getByRole("tab", { name: /LinkedIn/ }).click();
    await page.getByLabel(/^Link title/).fill("Spring collection");
    await page.getByLabel("Text for LinkedIn").fill("Spring is here. Read what is new.");

    await expect(checks(page).getByRole("status")).toHaveText("No errors");
    await expect(submitButton(page)).toBeEnabled();
    await expect(page.getByRole("article", { name: /Preview for LinkedIn/ })).toContainText("Spring is here. Read what is new.");
    await expect(page.getByRole("article", { name: /Preview for Facebook/ })).toContainText("Our spring collection is here.");

    // The composer must fit the screen: content wider than a phone makes the browser zoom
    // the layout out, and the sticky footer can then no longer be tapped reliably.
    const width = await page.evaluate(() => {
      const limit = screen.width + 1;
      const offenders = Array.from(document.querySelectorAll<HTMLElement>("body *"))
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          if (rect.width === 0 || rect.right <= limit) return false;
          const style = getComputedStyle(element);
          if (style.position === "fixed") return false; // follows the viewport, not a cause
          const parent = element.parentElement?.getBoundingClientRect();
          return !parent || parent.right <= limit;
        })
        .slice(0, 6)
        .map((element) => {
          const rect = element.getBoundingClientRect();
          const classes = (element.getAttribute("class") ?? "").slice(0, 100);
          return `<${element.tagName.toLowerCase()} class="${classes}"> width=${Math.round(rect.width)}`;
        });
      return { fits: window.innerWidth <= limit, offenders };
    });
    expect(width.fits, `Wider than the screen:\n${width.offenders.join("\n")}`).toBe(true);
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page).toHaveURL(/\/w\/acme\/posts\/[0-9a-f-]{36}\/edit$/);
    // Next.js keeps the page it navigated away from in the document, hidden,
    // so match only the visible indicator.
    await expect(page.getByText("All changes saved").filter({ visible: true })).toBeVisible();

    // What was stored: a draft with one variant per account, each with its own text and options.
    const { data: post } = await ownerDb
      .from("posts")
      .select("id, status, content, link_url")
      .eq("workspace_id", ACME_ID)
      .eq("title", title)
      .single();
    expect(post).toMatchObject({
      status: "draft",
      content: "Our spring collection is here.",
      link_url: "https://example.test/spring",
    });
    const { data: variants } = await ownerDb
      .from("post_variants")
      .select("platform, content, platform_options")
      .eq("post_id", post?.id ?? "")
      .order("platform");
    expect(variants).toEqual([
      { platform: "facebook", content: null, platform_options: {} },
      {
        platform: "linkedin",
        content: "Spring is here. Read what is new.",
        platform_options: { articleTitle: "Spring collection" },
      },
    ]);

    // A later edit is saved without pressing the button.
    await page.getByRole("tab", { name: "Shared text" }).click();
    await page.getByLabel("Post text").fill("Our spring collection is here. Take a look.");
    await expect
      .poll(
        async () => {
          const { data } = await ownerDb.from("posts").select("content").eq("id", post?.id ?? "").single();
          return data?.content;
        },
        { timeout: 20_000 },
      )
      .toBe("Our spring collection is here. Take a look.");
    await expect(page.getByText("All changes saved").filter({ visible: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("a contributor submits a draft and an editor approves it", async ({ browser, baseURL }, testInfo) => {
  const title = `${prefixOf(testInfo.project.name)}approval-${Date.now()}`;
  const contributorDb = await signedInDb(CONTRIBUTOR);
  const postId = await createDraft(contributorDb, title);
  const postPath = `${POSTS}/${postId}`;

  const author = await openAs(browser, baseURL, CONTRIBUTOR, postPath);
  try {
    await expect(author.page.getByRole("heading", { level: 1 })).toHaveText(title);
    // A contributor has no approval controls.
    await expect(author.page.getByRole("button", { name: "Approve" })).toHaveCount(0);

    await author.page.getByRole("button", { name: "Submit for approval" }).click();
    await expect(author.page.getByRole("main").getByText("Pending approval").first()).toBeVisible();
    await expect(author.page.getByRole("button", { name: "Submit for approval" })).toHaveCount(0);
  } finally {
    await author.context.close();
  }

  const approver = await openAs(browser, baseURL, EDITOR, postPath);
  try {
    await approver.page.getByRole("button", { name: "Approve" }).click();
    await expect(approver.page.getByRole("main").getByText("Approved").first()).toBeVisible();
    await expect(approver.page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  } finally {
    await approver.context.close();
  }

  const { data: post } = await ownerDb.from("posts").select("status, approved_by, approved_at").eq("id", postId).single();
  expect(post).toMatchObject({ status: "approved", approved_by: EDITOR_ID });
  expect(post?.approved_at).not.toBeNull();

  // The approver was told when the post was submitted.
  const editorDb = await signedInDb(EDITOR);
  const { data: notices } = await editorDb
    .from("notifications")
    .select("type")
    .eq("entity_id", postId)
    .eq("type", "post.approval_requested");
  expect(notices).toHaveLength(1);
});

test("an editor sends a post back with a reason and it becomes a draft again", async ({ browser, baseURL }, testInfo) => {
  const title = `${prefixOf(testInfo.project.name)}rejection-${Date.now()}`;
  const contributorDb = await signedInDb(CONTRIBUTOR);
  const postId = await createDraft(contributorDb, title);
  const { error } = await contributorDb.from("posts").update({ status: "pending_approval" }).eq("id", postId);
  if (error) throw new Error(`Could not submit the test post: ${error.message}`);

  const { context, page } = await openAs(browser, baseURL, EDITOR, `${POSTS}/${postId}`);
  try {
    await page.getByRole("button", { name: "Reject" }).click();
    const dialog = page.getByRole("dialog", { name: "Send back for changes" });

    // A reason is required.
    await dialog.getByRole("button", { name: "Send back" }).click();
    await expect(dialog.getByText("Say what should change")).toBeVisible();

    await dialog.getByLabel(/^What should change/).fill("Please mention the opening hours.");
    await dialog.getByRole("button", { name: "Send back" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("main").getByText("Draft", { exact: true }).first()).toBeVisible();
  } finally {
    await context.close();
  }

  const { data: notices } = await contributorDb
    .from("notifications")
    .select("body")
    .eq("entity_id", postId)
    .eq("type", "post.rejected");
  expect(notices).toEqual([{ body: "Please mention the opening hours." }]);
});

test("a contributor cannot edit another user's draft", async ({ browser, baseURL }, testInfo) => {
  const title = `${prefixOf(testInfo.project.name)}editors-draft-${Date.now()}`;
  const editorDb = await signedInDb(EDITOR);
  const postId = await createDraft(editorDb, title);

  const { context, page } = await openAs(browser, baseURL, CONTRIBUTOR, `${POSTS}/${postId}`);
  try {
    // The post is readable, without controls to change it.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(page.getByRole("link", { name: "Edit", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Submit for approval" })).toHaveCount(0);

    // Opening the editor by its address leads back to the read-only page.
    await page.goto(`${POSTS}/${postId}/edit`);
    await expect(page).toHaveURL(new RegExp(`${POSTS}/${postId}$`));
    await expect(page.getByLabel("Post text")).toHaveCount(0);
  } finally {
    await context.close();
  }

  // The database refuses the same change made directly with the contributor's session.
  const contributorDb = await signedInDb(CONTRIBUTOR);
  const { data: changed } = await contributorDb.from("posts").update({ title: "changed by someone else" }).eq("id", postId).select("id");
  expect(changed ?? []).toEqual([]);
  const { data: post } = await ownerDb.from("posts").select("title").eq("id", postId).single();
  expect(post?.title).toBe(title);
});
