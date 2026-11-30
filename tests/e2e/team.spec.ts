import { expect, test, type Browser, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/database.types";

import { getLocalSupabaseEnv } from "../helpers/local-supabase-env.mjs";

/**
 * Team: invitations, accepting, roles and removal, with the users from supabase/seed.sql
 * on the local Supabase stack.
 *
 * How the invitation link is read: application email goes through the provider's HTTPS API
 * (lib/notifications/mailer.ts), not through the local SMTP catcher. The test server has no
 * email provider, and in that case the "Invite member" dialog shows the link to the admin.
 * The specs read it there.
 *
 * Re-runnable: before and after the tests the state is reset with the owner's own session
 * (Row Level Security applies). The secret key of the local stack is used for one thing only:
 * clearing the invitation rate-limit counter. Each Playwright project has its own invitees,
 * so the two projects can run at the same time.
 */

const PASSWORD = "SocialFlow-Local-1!";
const ACME_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const TEAM = "/w/acme/team";
const OWNER = "owner@acme.test";
const VIEWER = "viewer@acme.test";

type Person = { email: string; name: string };

type Cast = {
  /** Member of globex who accepts an invitation to acme. */
  invitee: Person;
  /** Member of globex whose invitations are revoked or expire. */
  refused: Person;
  /** Member of acme whose role is changed and changed back. */
  subject: Person & { role: "editor" | "contributor" };
};

const CASTS: Record<string, Cast> = {
  chromium: {
    invitee: { email: "viewer@globex.test", name: "Victor Viewer" },
    refused: { email: "contributor@globex.test", name: "Cara Contributor" },
    subject: { email: "editor@acme.test", name: "Erin Editor", role: "editor" },
  },
  mobile: {
    invitee: { email: "editor@globex.test", name: "Eli Editor" },
    refused: { email: "admin@globex.test", name: "Anna Admin" },
    subject: { email: "contributor@acme.test", name: "Chris Contributor", role: "contributor" },
  },
};

function castFor(projectName: string): Cast {
  const cast = CASTS[projectName];
  if (!cast) throw new Error(`No test users are assigned to the Playwright project "${projectName}".`);
  return cast;
}

type Db = SupabaseClient<Database>;

/** A Supabase client signed in as a seed user. Row Level Security applies to everything it does. */
async function signedInDb(email: string): Promise<Db> {
  const env = getLocalSupabaseEnv();
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("The local Supabase stack did not report its URL and publishable key.");

  const db = createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await db.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`Could not sign in ${email} on the local stack: ${error.message}`);
  return db;
}

/**
 * Invitations are limited to 20 per hour per workspace, and each run sends several. The
 * counter table is server-only, so this one step uses the secret key of the LOCAL stack to
 * clear the counter of acme; otherwise the third run within an hour would be refused.
 */
async function clearInvitationRateLimit() {
  const env = getLocalSupabaseEnv();
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = env.SUPABASE_SECRET_KEY;
  if (!url || !secretKey) throw new Error("The local Supabase stack did not report its URL and secret key.");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Refusing to use a secret key against a Supabase URL that is not local.");
  }

  const admin = createClient<Database>(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await admin
    .from("rate_limit_counters")
    .delete()
    .eq("key", `teamInvitation:workspace:${ACME_ID}`);
  if (error) throw new Error(`Could not clear the invitation rate limit: ${error.message}`);
}

/** Puts acme back to its seed state for this project's users. */
async function resetTeam(db: Db, projectName: string) {
  const cast = castFor(projectName);
  const outsiders = [cast.invitee.email, cast.refused.email];

  const { data: members, error } = await db.rpc("get_workspace_members", { p_workspace_id: ACME_ID });
  if (error) throw new Error(`Could not list the members of acme: ${error.message}`);

  for (const member of members ?? []) {
    if (outsiders.includes(member.email)) {
      await db.rpc("remove_member", { p_member_id: member.member_id });
    }
    if (member.email === cast.subject.email && member.role !== cast.subject.role) {
      await db.rpc("set_member_role", { p_member_id: member.member_id, p_role: cast.subject.role });
    }
  }

  await db.from("workspace_invitations").delete().eq("workspace_id", ACME_ID).in("email", outsiders);
  await db
    .from("workspace_invitations")
    .delete()
    .eq("workspace_id", ACME_ID)
    .like("email", `e2e-${projectName}-%`);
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

/** Invites through the dialog and returns the path of the invitation link shown to the admin. */
async function invite(page: Page, email: string, roleLabel: string): Promise<string> {
  await page.getByRole("button", { name: "Invite member" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite member" });
  await dialog.getByLabel(/^Email address/).fill(email);
  await dialog.getByLabel(/^Role/).selectOption({ label: roleLabel });
  await dialog.getByRole("button", { name: "Send invitation" }).click();

  const link = await dialog.getByLabel("Invitation link").inputValue();
  expect(link).toMatch(/\/invite\/[A-Za-z0-9_-]{43}$/);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();

  await expect(pendingRow(page, email)).toBeVisible();
  return new URL(link).pathname;
}

const membersTable = (page: Page) => page.getByRole("table", { name: /^Members of/ });
const pendingTable = (page: Page) => page.getByRole("table", { name: "Pending invitations" });
const memberRow = (page: Page, text: string) => membersTable(page).getByRole("row").filter({ hasText: text });
const pendingRow = (page: Page, email: string) => pendingTable(page).getByRole("row").filter({ hasText: email });

async function revoke(page: Page, email: string) {
  await page.getByRole("button", { name: `Revoke invitation to ${email}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Revoke invitation" }).click();
  await expect(pendingRow(page, email)).toHaveCount(0);
}

/**
 * The message of the invitation page. Filtered by text because the route announcer of
 * Next.js is an alert as well.
 */
const invitationAlert = (page: Page) => page.getByRole("alert").filter({ hasText: /invitation/i });

/** Opens the link as an already signed-in user and clicks "Accept invitation". */
async function accept(page: Page, invitePath: string) {
  await page.goto(invitePath);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Join a workspace");
  await page.getByRole("button", { name: "Accept invitation" }).click();
}

// One user list is shared by the tests of a project, so they run one after another in one
// worker (the config default is fully parallel). Not "serial": a failure should not skip the rest.
test.describe.configure({ mode: "default" });

let ownerDb: Db;

test.beforeAll(async ({}, testInfo) => {
  await clearInvitationRateLimit();
  ownerDb = await signedInDb(OWNER);
  await resetTeam(ownerDb, testInfo.project.name);
});

test.afterAll(async ({}, testInfo) => {
  if (ownerDb) await resetTeam(ownerDb, testInfo.project.name);
});

test("a viewer sees the team without any management control", async ({ browser, baseURL }) => {
  const { context, page } = await openAs(browser, baseURL, VIEWER, TEAM);
  try {
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Team");
    await expect(memberRow(page, "Olivia Owner")).toBeVisible();
    await expect(memberRow(page, "Vera Viewer")).toContainText("You");

    await expect(page.getByRole("button", { name: "Invite member" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Pending invitations", exact: true })).toHaveCount(0);
    // No role selector, no row menu, and no email addresses for a viewer.
    await expect(membersTable(page).getByRole("combobox")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Actions for/ })).toHaveCount(0);
    await expect(page.getByText("owner@acme.test")).toHaveCount(0);
    // Leaving is the one thing every member except the owner may do.
    await expect(page.getByRole("button", { name: "Leave workspace" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("the server refuses team changes from a viewer, whatever the interface shows", async () => {
  // The Server Actions answer FORBIDDEN for this role (unit tests in features/team). This
  // checks the last layer: with the viewer's own session the database refuses as well.
  const viewerDb = await signedInDb(VIEWER);

  const { data: members } = await viewerDb.rpc("get_workspace_members", { p_workspace_id: ACME_ID });
  const editor = (members ?? []).find((member) => member.full_name === "Erin Editor");
  expect(editor).toBeDefined();
  // A viewer never receives email addresses.
  expect((members ?? []).every((member) => member.email === null)).toBe(true);

  const insert = await viewerDb.from("workspace_invitations").insert({
    workspace_id: ACME_ID,
    email: `e2e-refused-${Date.now()}@example.test`,
    role: "admin",
    token_hash: "0".repeat(64),
  });
  expect(insert.error).not.toBeNull();

  const role = await viewerDb.rpc("set_member_role", { p_member_id: editor?.member_id ?? "", p_role: "viewer" });
  expect(role.error?.message).toBe("FORBIDDEN");

  const remove = await viewerDb.rpc("remove_member", { p_member_id: editor?.member_id ?? "" });
  expect(remove.error?.message).toBe("FORBIDDEN");

  const invitations = await viewerDb.from("workspace_invitations").select("id").eq("workspace_id", ACME_ID);
  expect(invitations.data ?? []).toHaveLength(0);
});

test("invite, accept with the invited account, appear in the members, then be removed", async ({ browser, baseURL }, testInfo) => {
  const { invitee } = castFor(testInfo.project.name);
  const owner = await openAs(browser, baseURL, OWNER, TEAM);
  const guest = await openAs(browser, baseURL, invitee.email, "/workspaces");
  try {
    const invitePath = await invite(owner.page, invitee.email, "Viewer");
    await expect(pendingRow(owner.page, invitee.email)).toContainText("Viewer");

    // Not a member yet: the workspace does not exist for them.
    await guest.page.goto("/w/acme/dashboard");
    await expect(guest.page.getByRole("heading", { level: 1 })).toHaveText("Page not found");

    await accept(guest.page, invitePath);
    await guest.page.waitForURL("**/w/acme/dashboard");

    // The owner sees the new member and the invitation is no longer pending.
    await owner.page.reload();
    await expect(memberRow(owner.page, invitee.email)).toContainText(invitee.name);
    await expect(owner.page.getByRole("heading", { name: "Pending invitations", exact: true })).toBeVisible();
    await expect(pendingRow(owner.page, invitee.email)).toHaveCount(0);

    // The link works once.
    await accept(guest.page, invitePath);
    await expect(invitationAlert(guest.page)).toContainText("already been used");

    // Removing takes effect on the next request of the removed member.
    await owner.page.getByRole("button", { name: `Actions for ${invitee.name}` }).click();
    await owner.page.getByRole("menuitem", { name: "Remove from workspace" }).click();
    await owner.page.getByRole("dialog").getByRole("button", { name: "Remove member" }).click();
    await expect(memberRow(owner.page, invitee.email)).toHaveCount(0);

    await guest.page.goto("/w/acme/dashboard");
    await expect(guest.page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
  } finally {
    await owner.context.close();
    await guest.context.close();
  }
});

test("an invitation cannot be accepted with another account", async ({ browser, baseURL }, testInfo) => {
  const { refused } = castFor(testInfo.project.name);
  const invited = `e2e-${testInfo.project.name}-${Date.now().toString(36)}@example.test`;
  const owner = await openAs(browser, baseURL, OWNER, TEAM);
  const other = await openAs(browser, baseURL, refused.email, "/workspaces");
  try {
    const invitePath = await invite(owner.page, invited, "Editor");

    await accept(other.page, invitePath);
    await expect(invitationAlert(other.page)).toContainText(
      "not valid for the account you are signed in with",
    );
    await expect(other.page.getByRole("button", { name: "Accept invitation" })).toHaveCount(0);

    // Nothing was granted, and the invitation is still pending for the right person.
    await other.page.goto("/w/acme/dashboard");
    await expect(other.page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
    await owner.page.reload();
    await expect(pendingRow(owner.page, invited)).toBeVisible();

    await revoke(owner.page, invited);
  } finally {
    await owner.context.close();
    await other.context.close();
  }
});

test("a revoked invitation and an expired invitation both fail", async ({ browser, baseURL }, testInfo) => {
  const { refused } = castFor(testInfo.project.name);
  const owner = await openAs(browser, baseURL, OWNER, TEAM);
  const guest = await openAs(browser, baseURL, refused.email, "/workspaces");
  try {
    // Revoked.
    const revokedPath = await invite(owner.page, refused.email, "Contributor");
    await revoke(owner.page, refused.email);
    await accept(guest.page, revokedPath);
    await expect(invitationAlert(guest.page)).toContainText("withdrawn");

    // Expired: a new invitation whose expiry is moved into the past by the owner.
    const expiredPath = await invite(owner.page, refused.email, "Contributor");
    const { error } = await ownerDb
      .from("workspace_invitations")
      .update({ expires_at: new Date(Date.now() - 60_000).toISOString() })
      .eq("workspace_id", ACME_ID)
      .eq("email", refused.email)
      .eq("status", "pending");
    expect(error).toBeNull();

    await owner.page.reload();
    await expect(pendingRow(owner.page, refused.email)).toContainText("Expired");
    await accept(guest.page, expiredPath);
    await expect(invitationAlert(guest.page)).toContainText("expired");

    // Neither attempt created a membership.
    await guest.page.goto("/w/acme/dashboard");
    await expect(guest.page.getByRole("heading", { level: 1 })).toHaveText("Page not found");

    // "Resend" makes a new link and a new expiry; the old link stays dead.
    await owner.page.getByRole("button", { name: `Resend invitation to ${refused.email}` }).click();
    const linkDialog = owner.page.getByRole("dialog", { name: "New invitation link" });
    const freshLink = await linkDialog.getByLabel("Invitation link").inputValue();
    expect(new URL(freshLink).pathname).not.toBe(expiredPath);
    await linkDialog.getByRole("button", { name: "Done" }).click();
    await owner.page.reload();
    await expect(pendingRow(owner.page, refused.email)).not.toContainText("Expired");

    await accept(guest.page, expiredPath);
    await expect(invitationAlert(guest.page)).toContainText("not valid for the account");

    await revoke(owner.page, refused.email);
  } finally {
    await owner.context.close();
    await guest.context.close();
  }
});

test("a malformed invitation link is answered without asking the server to accept it", async ({ browser, baseURL }, testInfo) => {
  const { refused } = castFor(testInfo.project.name);
  const guest = await openAs(browser, baseURL, refused.email, "/workspaces");
  try {
    await guest.page.goto("/invite/not-a-real-token");
    await expect(guest.page.getByRole("heading", { level: 1 })).toHaveText("Join a workspace");
    await expect(invitationAlert(guest.page)).toContainText("This invitation link is not valid");
    await expect(guest.page.getByRole("button", { name: "Accept invitation" })).toHaveCount(0);
  } finally {
    await guest.context.close();
  }
});

test("a signed-out visitor is sent to the login page and comes back to the invitation", async ({ browser, baseURL }, testInfo) => {
  const { refused } = castFor(testInfo.project.name);
  const context = await browser.newContext({ baseURL });
  const visitor = await context.newPage();
  try {
    const invitePath = `/invite/${"A".repeat(43)}`;
    await visitor.goto(invitePath);
    await visitor.waitForURL(/\/login\?/);
    expect(new URL(visitor.url()).searchParams.get("next")).toBe(invitePath);

    await visitor.getByLabel(/^Email/).fill(refused.email);
    await visitor.getByLabel(/^Password/).fill(PASSWORD);
    await visitor.getByRole("button", { name: "Sign in" }).click();
    await visitor.waitForURL(`**${invitePath}`);

    // An unknown token gets the same answer as a link meant for somebody else.
    await visitor.getByRole("button", { name: "Accept invitation" }).click();
    await expect(invitationAlert(visitor)).toContainText("not valid for the account");
  } finally {
    await context.close();
  }
});

test("a role change takes effect on the next request, without signing in again", async ({ browser, baseURL }, testInfo) => {
  const { subject } = castFor(testInfo.project.name);
  const owner = await openAs(browser, baseURL, OWNER, TEAM);
  const member = await openAs(browser, baseURL, subject.email, TEAM);
  const roleSelect = owner.page.getByRole("combobox", { name: `Role of ${subject.name}` });
  try {
    await expect(member.page.getByRole("heading", { level: 1 })).toHaveText("Team");
    await expect(member.page.getByRole("button", { name: "Invite member" })).toHaveCount(0);

    await roleSelect.selectOption("admin");
    await expect(owner.page.getByText("Role changed")).toBeVisible();
    await expect(roleSelect).toHaveValue("admin");

    // Same session, next request: the member is an admin now.
    await member.page.reload();
    await expect(member.page.getByRole("button", { name: "Invite member" })).toBeVisible();
    await expect(member.page.getByRole("heading", { name: "Pending invitations", exact: true })).toBeVisible();
    // An admin never gets controls on the owner's row or on their own.
    await expect(member.page.getByRole("combobox", { name: "Role of Olivia Owner" })).toHaveCount(0);
    await expect(member.page.getByRole("combobox", { name: `Role of ${subject.name}` })).toHaveCount(0);

    await roleSelect.selectOption(subject.role);
    await expect(roleSelect).toHaveValue(subject.role);
    await member.page.reload();
    await expect(member.page.getByRole("button", { name: "Invite member" })).toHaveCount(0);
  } finally {
    await owner.context.close();
    await member.context.close();
  }
});
