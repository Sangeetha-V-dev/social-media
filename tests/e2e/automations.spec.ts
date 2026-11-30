import { expect, test, type Page } from "@playwright/test";

import { ACCOUNTS, ACME_ID, localAdmin, must, openAs, OWNER, type Db } from "./engagement-helpers";

/**
 * Automations: build a workflow in the step form, test it with the dry run, activate it,
 * see it in the list and pause it; who may open the builder; the auto-send opt-in dialog.
 *
 * Uses the seeded workspace `acme` on the local stack. Workflows carry a tag that is unique
 * to the run and the Playwright project and are deleted before and after with the secret
 * key of the LOCAL stack (the same helper as the comments and inbox specs). Nothing is sent
 * to a platform: the workflows here notify and assign only, and the opt-in is never
 * confirmed.
 */

const EDITOR = "editor@acme.test";
const ADMIN = "admin@acme.test";
const LIST = "/w/acme/automations";
const NEW = "/w/acme/automations/new";
const WORKFLOW_URL = /\/w\/acme\/automations\/[0-9a-f-]{36}$/;

let db: Db;
const run = Date.now().toString(36);

function tag(projectName: string): string {
  return `e2e-${projectName}-${run}`;
}

async function removeWorkflows(projectName: string) {
  await db.from("automation_workflows").delete().eq("workspace_id", ACME_ID).like("name", `%e2e-${projectName}-%`);
}

/** Next.js keeps the previous page in the document, hidden: only act on what is visible. */
function shown(page: Page, label: string | RegExp) {
  return page.getByLabel(label).filter({ visible: true });
}

test.beforeAll(() => {
  db = localAdmin();
});

test.beforeEach(async ({}, testInfo) => {
  await removeWorkflows(testInfo.project.name);
});

test.afterEach(async ({}, testInfo) => {
  await removeWorkflows(testInfo.project.name);
});

test("an owner builds, tests, activates and pauses a workflow", async ({ browser, baseURL }, testInfo) => {
  const name = `Negative comments ${tag(testInfo.project.name)}`;
  const { context, page } = await openAs(browser, baseURL, OWNER, NEW);

  await expect(page.getByRole("heading", { level: 1, name: "New workflow" })).toBeVisible();

  // Saving an empty form explains what is missing, step by step.
  await page.getByRole("button", { name: "Save workflow" }).click();
  await expect(page.getByText("Give the workflow a name.").filter({ visible: true })).toBeVisible();
  await expect(page.getByText("Add at least one action.").filter({ visible: true })).toBeVisible();

  await shown(page, /^Name/).fill(name);
  await expect(shown(page, /^Trigger/)).toHaveValue("comment_received");

  // Condition: sentiment is negative.
  await shown(page, "Add a condition").selectOption("sentiment");
  await page.getByRole("button", { name: "Add condition" }).click();
  await expect(page.getByRole("heading", { name: "Condition 1: Sentiment is" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Negative" })).toBeChecked();

  // Actions: assign to me, then notify the admins; then reorder with the keyboard.
  await shown(page, "Add an action").selectOption("assign_to_member");
  await page.getByRole("button", { name: "Add action" }).click();
  await shown(page, "Add an action").selectOption("create_notification");
  await page.getByRole("button", { name: "Add action" }).click();
  await shown(page, /^Title/).fill("A negative comment needs an answer");

  const moveUp = page.getByRole("button", { name: "Move action 2, Notify people, up" });
  await moveUp.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Action 1: Notify people" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Action 2: Assign to a member" })).toBeVisible();
  await expect(shown(page, /^Assign to/)).toContainText("Me (");

  await page.getByRole("button", { name: "Save workflow" }).click();
  await page.waitForURL(WORKFLOW_URL);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  const status = page.getByRole("region", { name: "Status" });
  await expect(status.getByText("Draft", { exact: true })).toBeVisible();

  // Dry run: each step's result, nothing sent.
  await page.getByRole("tab", { name: "Test run" }).click();
  await shown(page, "Sample text").fill("This is the worst service I have ever had");
  await shown(page, "Sample sentiment").selectOption("negative");
  await page.getByRole("button", { name: "Run test" }).click();
  await expect(page.getByText("The conditions match. This is what the actions would do. Nothing was sent.")).toBeVisible();
  await expect(page.getByText("Would notify the owners and admins.")).toBeVisible();
  await expect(page.getByText("Would assign the comment to the chosen member.")).toBeVisible();

  await shown(page, "Sample sentiment").selectOption("positive");
  await page.getByRole("button", { name: "Run test" }).click();
  await expect(page.getByText("The conditions do not match, so no action would run. Nothing was sent.")).toBeVisible();

  // The test run created no run, no notification and no assignment.
  const saved = must(
    await db.from("automation_workflows").select("id, status, requires_approval, auto_send_enabled").eq("workspace_id", ACME_ID).eq("name", name).single(),
    "read the saved workflow",
  );
  expect(saved).toMatchObject({ status: "draft", requires_approval: true, auto_send_enabled: false });
  const { count } = await db.from("automation_runs").select("id", { count: "exact", head: true }).eq("workflow_id", saved.id);
  expect(count).toBe(0);

  // Activate.
  await page.getByRole("button", { name: "Activate", exact: true }).click();
  await expect(status.getByText("Active", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();

  // The list shows it with its status and "never ran".
  await page.goto(LIST);
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row.getByText("Active", { exact: true })).toBeVisible();
  await expect(row.getByText("A comment is received")).toBeVisible();
  await expect(row.getByText("Never")).toBeVisible();

  // Pause it from its page; the run history is empty.
  await row.getByRole("link", { name }).click();
  await page.waitForURL(WORKFLOW_URL);
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("region", { name: "Status" }).getByText("Paused", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Run history" }).click();
  await expect(page.getByRole("heading", { name: "No runs yet" })).toBeVisible();

  const paused = must(await db.from("automation_workflows").select("status").eq("id", saved.id).single(), "read the paused workflow");
  expect(paused.status).toBe("paused");
  const audit = must(
    await db.from("activity_logs").select("action").eq("workspace_id", ACME_ID).eq("entity_id", saved.id).order("created_at"),
    "read the audit log",
  );
  expect(audit.map((entry) => entry.action)).toEqual(["automation.created", "automation.activated", "automation.paused"]);

  await context.close();
});

test("an editor cannot open the list, the builder or a workflow", async ({ browser, baseURL }, testInfo) => {
  const workflow = must(
    await db
      .from("automation_workflows")
      .insert({
        workspace_id: ACME_ID,
        name: `Hidden from editors ${tag(testInfo.project.name)}`,
        trigger_type: "comment_received",
        actions: [{ type: "archive" }],
      })
      .select("id")
      .single(),
    "create a workflow",
  );

  const { context, page } = await openAs(browser, baseURL, EDITOR, "/w/acme/dashboard");
  for (const path of [LIST, NEW, `${LIST}/${workflow.id}`]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true })).toHaveText("Page not found");
  }
  await expect(page.getByRole("button", { name: "Save workflow" })).toHaveCount(0);
  await context.close();
});

test("the auto-send dialog states the risk and requires the daily limit", async ({ browser, baseURL }, testInfo) => {
  const workflow = must(
    await db
      .from("automation_workflows")
      .insert({
        workspace_id: ACME_ID,
        name: `Template reply ${tag(testInfo.project.name)}`,
        trigger_type: "comment_received",
        // Facebook only: the one seeded account on a platform where the opt-in is offered.
        conditions: [{ type: "account", accountIds: [ACCOUNTS.facebook.id] }],
        actions: [{ type: "send_template_reply", text: "Thanks for your comment!" }],
      })
      .select("id")
      .single(),
    "create a workflow",
  );
  const url = `${LIST}/${workflow.id}`;

  // An admin sees the control too (owner and admin only; an editor cannot open the page at all).
  const admin = await openAs(browser, baseURL, ADMIN, url);
  await expect(admin.page.getByRole("button", { name: "Send without approval…" })).toBeVisible();
  await admin.context.close();

  const { context, page } = await openAs(browser, baseURL, OWNER, url);
  await expect(page.getByText("Replies of this workflow wait in the approval queue until a person approves them.")).toBeVisible();

  await page.getByRole("button", { name: "Send without approval…" }).click();
  const dialog = page.getByRole("dialog", { name: "Send replies without approval?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Nobody reads them first.")).toBeVisible();
  await expect(dialog.getByText("It cannot be taken back from here.")).toBeVisible();

  // Without a limit nothing is switched on.
  await dialog.getByRole("button", { name: "Turn on sending without approval" }).click();
  await expect(dialog.getByText("Enter a daily limit. It is required.")).toBeVisible();

  // With a limit but without the confirmation, still nothing.
  await dialog.getByLabel(/^Daily limit/).fill("0");
  await dialog.getByRole("button", { name: "Turn on sending without approval" }).click();
  await expect(dialog.getByText("Enter a whole number from 1 to 10,000.")).toBeVisible();
  await dialog.getByLabel(/^Daily limit/).fill("5");
  await dialog.getByRole("button", { name: "Turn on sending without approval" }).click();
  await expect(dialog.getByText("Confirm that you understand the risk.")).toBeVisible();

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  const row = must(await db.from("automation_workflows").select("auto_send_enabled, requires_approval, auto_send_daily_cap").eq("id", workflow.id).single(), "read the workflow");
  expect(row).toEqual({ auto_send_enabled: false, requires_approval: true, auto_send_daily_cap: null });
  await context.close();
});
