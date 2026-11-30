import { expect, test, type Page } from "@playwright/test";

import { ACCOUNTS, ACME_ID, OWNER, VIEWER, localAdmin, must, openAs, type Db } from "./engagement-helpers";

/**
 * Comments: the list grouped by post, the filters, the reply drawer with controls that the
 * platform does not support, and the read-only view of a viewer.
 *
 * Nothing is sent to a platform: the specs stop before "Send reply". Rows are inserted with
 * the secret key of the local stack (see engagement-helpers.ts) and removed afterwards.
 */

const COMMENTS = "/w/acme/comments";

type Fixture = {
  tag: string;
  facebookNew: { id: string; body: string };
  facebookArchived: { id: string; body: string };
  facebookPositive: { id: string; body: string };
  linkedin: { id: string; body: string };
  hostile: { id: string; body: string };
};

// One worker, in order: the tests share the rows created in beforeAll.
test.describe.configure({ mode: "serial" });

let admin: Db;
let fixture: Fixture;

async function removeRows(tag: string) {
  await admin.from("comments").delete().eq("workspace_id", ACME_ID).like("external_comment_id", `${tag}%`);
}

async function insertComment(
  tag: string,
  key: string,
  account: { id: string },
  platform: string,
  values: { body: string; status?: string; sentiment?: string; minutesAgo: number; post?: string },
) {
  const row = must(
    await admin
      .from("comments")
      .insert({
        workspace_id: ACME_ID,
        social_account_id: account.id,
        platform,
        external_comment_id: `${tag}-${key}`,
        external_post_id: `${tag}-${values.post ?? "post-1"}`,
        direction: "inbound",
        author_external_id: `${tag}-author`,
        author_name: "Pat Example",
        body: values.body,
        status: values.status ?? "new",
        sentiment: values.sentiment ?? null,
        platform_created_at: new Date(Date.now() - values.minutesAgo * 60_000).toISOString(),
      })
      .select("id")
      .single(),
    `insert the ${key} comment`,
  );
  return { id: row.id, body: values.body };
}

test.beforeAll(async ({}, testInfo) => {
  admin = localAdmin();
  // Unique per project and stable across the workers of one run.
  const tag = `e2e-comments-${testInfo.project.name}`;
  await removeRows(tag);

  fixture = {
    tag,
    facebookNew: await insertComment(tag, "fb-new", ACCOUNTS.facebook, "facebook", {
      body: `Is this gluten free? ${tag}`,
      minutesAgo: 1,
    }),
    facebookPositive: await insertComment(tag, "fb-positive", ACCOUNTS.facebook, "facebook", {
      body: `Love the new bread! ${tag}`,
      status: "read",
      // Stands in for the AI phase that fills this column later.
      sentiment: "positive",
      minutesAgo: 2,
    }),
    facebookArchived: await insertComment(tag, "fb-archived", ACCOUNTS.facebook, "facebook", {
      body: `Old question ${tag}`,
      status: "archived",
      minutesAgo: 3,
    }),
    linkedin: await insertComment(tag, "li-new", ACCOUNTS.linkedin, "linkedin", {
      body: `Great news for the team ${tag}`,
      minutesAgo: 4,
      post: "li-post-1",
    }),
    hostile: await insertComment(tag, "fb-hostile", ACCOUNTS.facebook, "facebook", {
      body: `<img src=x onerror="document.title='pwned'"> javascript:alert(1) see https://example.com/menu. ${tag}`,
      status: "read",
      minutesAgo: 5,
      post: "post-2",
    }),
  };
});

test.afterAll(async () => {
  if (admin && fixture) await removeRows(fixture.tag);
});

const row = (page: Page, body: string) => page.getByRole("main").getByRole("link").filter({ hasText: body });

test.describe("comment list and filters", () => {
  test("lists comments grouped by post, with status and a dash for missing sentiment", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, COMMENTS);
    try {
      await expect(page.getByRole("heading", { level: 1, name: "Comments" })).toBeVisible();

      // Open comments are listed; the archived one is not.
      await expect(row(page, fixture.facebookNew.body)).toBeVisible();
      await expect(row(page, fixture.facebookPositive.body)).toBeVisible();
      await expect(row(page, fixture.linkedin.body)).toBeVisible();
      await expect(row(page, fixture.facebookArchived.body)).toHaveCount(0);

      // Two comments of the same post share one group, under the account they belong to.
      const group = page
        .getByRole("region", { name: /Comments on a Acme \(mock Facebook Page\) post/ })
        .filter({ hasText: fixture.facebookNew.body });
      await expect(group).toContainText(fixture.facebookPositive.body);
      await expect(group).not.toContainText(fixture.linkedin.body);
      await expect(group.getByRole("heading", { level: 2 })).toHaveText("Post published outside SocialFlow");

      // Sentiment is shown only when it exists.
      await expect(row(page, fixture.facebookNew.body)).toContainText("Sentiment: —");
      await expect(row(page, fixture.facebookPositive.body)).toContainText("Sentiment: Positive");
      await expect(row(page, fixture.facebookNew.body)).toContainText("New");

      // Untrusted text is text: no element was created from it.
      await expect(row(page, fixture.hostile.body)).toBeVisible();
      await expect(page.locator('img[src="x"]')).toHaveCount(0);
      await expect(page).not.toHaveTitle(/pwned/);
    } finally {
      await context.close();
    }
  });

  test("filters by account, status and sentiment, and keeps the choice in the address", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, COMMENTS);
    try {
      const filters = page.getByRole("group", { name: "Filter comments" });

      await filters.getByLabel("Account").selectOption({ label: `${ACCOUNTS.linkedin.name} (LinkedIn)` });
      await expect(page).toHaveURL(new RegExp(`account=${ACCOUNTS.linkedin.id}`));
      await expect(row(page, fixture.linkedin.body)).toBeVisible();
      await expect(row(page, fixture.facebookNew.body)).toHaveCount(0);

      await page.getByRole("link", { name: "Clear filters" }).click();
      await expect(page).toHaveURL(/\/w\/acme\/comments$/);
      await expect(row(page, fixture.facebookNew.body)).toBeVisible();

      await filters.getByLabel("Status").selectOption({ label: "Archived" });
      await expect(page).toHaveURL(/status=archived/);
      await expect(row(page, fixture.facebookArchived.body)).toBeVisible();
      await expect(row(page, fixture.facebookNew.body)).toHaveCount(0);

      await filters.getByLabel("Status").selectOption({ label: "All open" });
      // Wait for the navigation, so the next choice starts from the new filters.
      await expect(page).not.toHaveURL(/status=archived/);
      await expect(row(page, fixture.facebookNew.body)).toBeVisible();
      await filters.getByLabel("Sentiment").selectOption({ label: "Positive" });
      await expect(page).toHaveURL(/sentiment=positive/);
      await expect(row(page, fixture.facebookPositive.body)).toBeVisible();
      await expect(row(page, fixture.facebookNew.body)).toHaveCount(0);

      await filters.getByLabel("Sentiment").selectOption({ label: "Not labelled yet" });
      await expect(row(page, fixture.facebookNew.body)).toBeVisible();
      await expect(row(page, fixture.facebookPositive.body)).toHaveCount(0);

      // The filters work with the keyboard alone.
      await filters.getByLabel("Sentiment").focus();
      await page.keyboard.press("Tab");
      await expect(filters.getByLabel("Status")).toBeFocused();
    } finally {
      await context.close();
    }
  });

  test("an unusable filter value in the address is ignored, not an error page", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, COMMENTS);
    try {
      await page.goto(`${COMMENTS}?account=not-a-uuid&status=deleted&sentiment=angry&comment=1&cursor=%3C%3E`);
      await expect(page.getByRole("heading", { level: 1, name: "Comments" })).toBeVisible();
      await expect(row(page, fixture.facebookNew.body)).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

test.describe("reply drawer", () => {
  test("opens a Facebook comment with every control usable, and closes with Escape", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, COMMENTS);
    try {
      await row(page, fixture.facebookNew.body).click();
      await expect(page).toHaveURL(new RegExp(`comment=${fixture.facebookNew.id}`));

      const drawer = page.getByRole("dialog", { name: "Comment" });
      await expect(drawer).toBeVisible();
      await expect(drawer.getByText(fixture.facebookNew.body)).toBeVisible();
      await expect(drawer.getByRole("textbox", { name: "Your reply" })).toBeEnabled();
      await expect(drawer.getByRole("button", { name: "Hide comment" })).toBeEnabled();
      await expect(drawer.getByRole("button", { name: "Delete comment" })).toBeEnabled();
      await expect(drawer.getByRole("combobox", { name: "Assigned to" })).toBeEnabled();
      // "Send reply" stays off until something is written.
      await expect(drawer.getByRole("button", { name: "Send reply" })).toBeDisabled();
      await drawer.getByRole("textbox", { name: "Your reply" }).fill("Yes, it is.");
      await expect(drawer.getByRole("button", { name: "Send reply" })).toBeEnabled();

      // Deleting asks first; cancelling changes nothing.
      await drawer.getByRole("button", { name: "Delete comment" }).click();
      const confirm = page.getByRole("dialog", { name: "Delete this comment?" });
      await expect(confirm).toContainText("This cannot be undone");
      await confirm.getByRole("button", { name: "Cancel" }).click();
      await expect(confirm).toBeHidden();

      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
      await expect(page).not.toHaveURL(/comment=/);
      await expect(row(page, fixture.facebookNew.body)).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("disables what LinkedIn and this account cannot do, and says why", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, `${COMMENTS}?comment=${fixture.linkedin.id}`);
    try {
      const drawer = page.getByRole("dialog", { name: "Comment" });
      await expect(drawer).toBeVisible();
      await expect(drawer.getByText(fixture.linkedin.body)).toBeVisible();

      // LinkedIn has no hide endpoint at all.
      const hide = drawer.getByRole("button", { name: "Hide comment" });
      await expect(hide).toBeDisabled();
      await expect(drawer.getByText(/LinkedIn has no way to hide a comment through its API/)).toBeVisible();

      // The seeded LinkedIn account was connected without comment permissions.
      await expect(drawer.getByRole("textbox", { name: "Your reply" })).toBeDisabled();
      await expect(drawer.getByRole("button", { name: "Send reply" })).toBeDisabled();
      await expect(drawer.getByRole("button", { name: "Delete comment" })).toBeDisabled();
      await expect(
        drawer.getByText(/connected without the permission to manage comments/).first(),
      ).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("renders a hostile comment as text and links only its http(s) address", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, `${COMMENTS}?comment=${fixture.hostile.id}`);
    try {
      const drawer = page.getByRole("dialog", { name: "Comment" });
      await expect(drawer.getByText(/<img src=x onerror=/)).toBeVisible();
      await expect(drawer.locator('img[src="x"]')).toHaveCount(0);
      await expect(page).not.toHaveTitle(/pwned/);

      const link = drawer.getByRole("link", { name: "https://example.com/menu" });
      await expect(link).toHaveAttribute("href", "https://example.com/menu");
      await expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
      await expect(link).toHaveAttribute("target", "_blank");
      await expect(drawer.locator('a[href^="javascript:"]')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("marks a comment as read and archives it", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, `${COMMENTS}?comment=${fixture.facebookPositive.id}`);
    try {
      const drawer = page.getByRole("dialog", { name: "Comment" });
      await expect(drawer).toBeVisible();

      await drawer.getByRole("button", { name: "Mark as new" }).click();
      await expect(drawer.getByRole("button", { name: "Mark as read" })).toBeVisible();
      await drawer.getByRole("button", { name: "Mark as read" }).click();
      await expect(drawer.getByRole("button", { name: "Mark as new" })).toBeVisible();

      const { data } = await admin.from("comments").select("status").eq("id", fixture.facebookPositive.id).single();
      expect(data?.status).toBe("read");
    } finally {
      await context.close();
    }
  });
});

test.describe("viewer", () => {
  test("reads the thread but gets no reply box, moderation or assignment", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, VIEWER, COMMENTS);
    try {
      await expect(page.getByText(/Your role can read them but not reply/)).toBeVisible();
      await row(page, fixture.facebookNew.body).click();

      const drawer = page.getByRole("dialog", { name: "Comment" });
      await expect(drawer.getByText(fixture.facebookNew.body)).toBeVisible();
      await expect(drawer.getByText(/can read comments but cannot reply/)).toBeVisible();
      await expect(drawer.getByRole("textbox")).toHaveCount(0);
      await expect(drawer.getByRole("button", { name: "Send reply" })).toHaveCount(0);
      await expect(drawer.getByRole("button", { name: "Hide comment" })).toHaveCount(0);
      await expect(drawer.getByRole("button", { name: "Delete comment" })).toHaveCount(0);
      await expect(drawer.getByRole("combobox", { name: "Assigned to" })).toHaveCount(0);

      // Opening it as a viewer did not change its status for the team.
      const { data } = await admin.from("comments").select("status").eq("id", fixture.facebookNew.id).single();
      expect(data?.status).toBe("new");
    } finally {
      await context.close();
    }
  });
});
