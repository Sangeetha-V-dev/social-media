import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { ACCOUNTS, ACME_ID, OWNER, VIEWER, localAdmin, must, openAs, type Db } from "./engagement-helpers";

/**
 * Inbox: conversation list, thread navigation at desktop and phone width, the reply-window
 * state in the message box, the read-only view of a viewer, and live updates.
 *
 * Nothing is sent to a platform: the specs stop before "Send message". Rows are inserted with
 * the secret key of the local stack (see engagement-helpers.ts) and removed afterwards.
 */

const INBOX = "/w/acme/inbox";
const HOUR = 3_600_000;

type Conversation = { id: string; name: string };

type Fixture = {
  tag: string;
  open: Conversation;
  closed: Conversation;
  pending: Conversation;
};

// One worker, in order: the tests share the rows created in beforeAll.
test.describe.configure({ mode: "serial" });

let admin: Db;
let fixture: Fixture;

async function removeRows(tag: string) {
  // Messages go with their conversation.
  await admin.from("conversations").delete().eq("workspace_id", ACME_ID).like("external_conversation_id", `${tag}%`);
}

type MessageSeed = { direction: "inbound" | "outbound"; body: string; at: number };

async function insertConversation(
  tag: string,
  key: string,
  account: { id: string },
  platform: string,
  values: { name: string; status?: string; unread?: number; messages: MessageSeed[] },
): Promise<Conversation> {
  const inbound = values.messages.filter((message) => message.direction === "inbound");
  const lastInbound = inbound.at(-1)?.at ?? null;
  const last = values.messages.at(-1);
  const conversation = must(
    await admin
      .from("conversations")
      .insert({
        workspace_id: ACME_ID,
        social_account_id: account.id,
        platform,
        external_conversation_id: `${tag}-${key}`,
        participant_external_id: `${tag}-${key}-person`,
        participant_name: values.name,
        status: values.status ?? "open",
        unread_count: values.unread ?? 0,
        last_message_at: last ? new Date(last.at).toISOString() : null,
        last_message_preview: last?.body ?? null,
        last_inbound_at: lastInbound ? new Date(lastInbound).toISOString() : null,
        reply_window_expires_at: lastInbound ? new Date(lastInbound + 24 * HOUR).toISOString() : null,
      })
      .select("id")
      .single(),
    `insert the ${key} conversation`,
  );

  const { error } = await admin.from("messages").insert(
    values.messages.map((message, index) => ({
      workspace_id: ACME_ID,
      conversation_id: conversation.id,
      external_message_id: `${tag}-${key}-m${index}`,
      direction: message.direction,
      sender_type: message.direction === "inbound" ? "contact" : "member",
      message_type: "text",
      body: message.body,
      status: message.direction === "inbound" ? "received" : "sent",
      platform_created_at: new Date(message.at).toISOString(),
    })),
  );
  if (error) throw new Error(`Could not insert the ${key} messages: ${error.message}`);
  return { id: conversation.id, name: values.name };
}

test.beforeAll(async ({}, testInfo) => {
  admin = localAdmin();
  // Unique per project and stable across the workers of one run.
  const tag = `e2e-inbox-${testInfo.project.name}`;
  await removeRows(tag);
  const now = Date.now();

  fixture = {
    tag,
    // The person wrote three hours ago: the reply window is open for 21 more hours.
    open: await insertConversation(tag, "open", ACCOUNTS.facebook, "facebook", {
      name: `Alex Open ${tag}`,
      unread: 2,
      messages: [
        { direction: "inbound", body: `Do you deliver? ${tag}`, at: now - 5 * HOUR },
        { direction: "outbound", body: `Yes, we do. ${tag}`, at: now - 4 * HOUR },
        { direction: "inbound", body: `Great, when? See https://example.com/order ${tag}`, at: now - 3 * HOUR },
      ],
    }),
    // The person wrote three days ago: the reply window is closed.
    closed: await insertConversation(tag, "closed-window", ACCOUNTS.facebook, "facebook", {
      name: `Casey Late ${tag}`,
      messages: [{ direction: "inbound", body: `An old question ${tag}`, at: now - 72 * HOUR }],
    }),
    pending: await insertConversation(tag, "pending", ACCOUNTS.instagram, "instagram", {
      name: `Robin Pending ${tag}`,
      status: "pending",
      messages: [{ direction: "inbound", body: `Waiting for an answer ${tag}`, at: now - 2 * HOUR }],
    }),
  };
});

test.afterAll(async () => {
  if (admin && fixture) await removeRows(fixture.tag);
});

const isWide = (page: Page) => (page.viewportSize()?.width ?? 0) >= 1024;

const listItem = (page: Page, conversation: Conversation) =>
  page.getByRole("region", { name: "Conversations" }).getByRole("link").filter({ hasText: conversation.name });

async function unreadCount(conversation: Conversation) {
  const { data } = await admin.from("conversations").select("unread_count").eq("id", conversation.id).single();
  return data?.unread_count;
}

test.describe("conversation list and thread", () => {
  test("lists open conversations and opens a thread", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, INBOX);
    try {
      await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();

      const list = page.getByRole("region", { name: "Conversations" });
      await expect(list.getByRole("link", { name: "Open", exact: true })).toHaveAttribute("aria-current", "page");
      await expect(listItem(page, fixture.open)).toBeVisible();
      await expect(listItem(page, fixture.closed)).toBeVisible();
      await expect(listItem(page, fixture.pending)).toHaveCount(0);
      // The newest message is the preview; unread messages are counted.
      await expect(listItem(page, fixture.open)).toContainText("Great, when?");
      await expect(listItem(page, fixture.open)).toContainText("2 unread");

      if (isWide(page)) {
        await expect(page.getByRole("heading", { name: "Choose a conversation" })).toBeVisible();
      } else {
        await expect(page.getByRole("heading", { name: "Choose a conversation" })).toBeHidden();
      }

      await listItem(page, fixture.open).click();
      await expect(page).toHaveURL(new RegExp(`/w/acme/inbox/${fixture.open.id}$`));

      const thread = page.getByRole("region", { name: "Message thread" });
      await expect(thread.getByRole("heading", { level: 2, name: fixture.open.name })).toBeVisible();
      const log = thread.getByRole("log");
      await expect(log.getByText(`Do you deliver? ${fixture.tag}`)).toBeVisible();
      await expect(log.getByText(`Yes, we do. ${fixture.tag}`)).toBeVisible();
      // A URL in a message is a safe link; the rest is text.
      await expect(log.getByRole("link", { name: "https://example.com/order" })).toHaveAttribute(
        "rel",
        "noopener noreferrer nofollow",
      );

      // The message box shows the state of the reply window.
      await expect(thread.getByText(/^Reply window closes in 20h$/)).toBeVisible();
      await expect(thread.getByRole("textbox", { name: "Message" })).toBeEnabled();
      await expect(thread.getByRole("button", { name: "Send message" })).toBeDisabled();
      await thread.getByRole("textbox", { name: "Message" }).fill("Tomorrow morning.");
      await expect(thread.getByRole("button", { name: "Send message" })).toBeEnabled();

      const contact = page.getByRole("complementary", { name: "Contact and context" });
      await expect(contact).toContainText(fixture.open.name);
      await expect(contact).toContainText("Wrote to you on Facebook");
      await expect(contact.getByRole("combobox", { name: "Status" })).toHaveValue("open");

      if (isWide(page)) {
        // Three panes side by side: the list stays, with this conversation marked.
        await expect(listItem(page, fixture.open)).toHaveAttribute("aria-current", "page");
        await expect(listItem(page, fixture.closed)).toBeVisible();
        await expect(thread.getByRole("link", { name: "Back to conversations" })).toBeHidden();
      } else {
        // Below lg the list is its own page: the thread has a way back.
        await expect(page.getByRole("region", { name: "Conversations" })).toBeHidden();
        await thread.getByRole("link", { name: "Back to conversations" }).click();
        await expect(page).toHaveURL(/\/w\/acme\/inbox$/);
        await expect(listItem(page, fixture.open)).toBeVisible();
      }

      // Opening the conversation as someone who can reply marked it read.
      await expect.poll(() => unreadCount(fixture.open)).toBe(0);
    } finally {
      await context.close();
    }
  });

  test("the status tabs switch the list", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, INBOX);
    try {
      const list = page.getByRole("region", { name: "Conversations" });
      await list.getByRole("link", { name: "Pending", exact: true }).click();
      await expect(page).toHaveURL(/status=pending/);
      await expect(listItem(page, fixture.pending)).toBeVisible();
      await expect(listItem(page, fixture.open)).toHaveCount(0);

      await list.getByRole("link", { name: "Spam", exact: true }).click();
      await expect(page).toHaveURL(/status=spam/);
      await expect(listItem(page, fixture.pending)).toHaveCount(0);

      // An unusable value in the address falls back to the open list.
      await page.goto(`${INBOX}?status=everything&account=1&cursor=%3C`);
      await expect(listItem(page, fixture.open)).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("a conversation of another workspace, or a broken id, is not found", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, INBOX);
    try {
      for (const id of [randomUUID(), "not-a-uuid"]) {
        await page.goto(`${INBOX}/${id}`);
        // The shell streams first, so the answer is the not-found panel, not an HTTP status.
        await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
        await expect(page.getByRole("region", { name: "Message thread" })).toHaveCount(0);
      }
    } finally {
      await context.close();
    }
  });
});

test.describe("reply window", () => {
  test("a closed window blocks the message box and explains why", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, `${INBOX}/${fixture.closed.id}`);
    try {
      const thread = page.getByRole("region", { name: "Message thread" });
      await expect(thread.getByText(`An old question ${fixture.tag}`)).toBeVisible();

      await expect(
        thread.getByText(
          "The reply window is closed. Facebook allows a reply only within 24 hours of the person's last message. You can reply again after they write to you.",
        ),
      ).toBeVisible();
      await expect(thread.getByRole("textbox", { name: "Message" })).toBeDisabled();
      await expect(thread.getByRole("button", { name: "Send message" })).toBeDisabled();

      // The context panel says the same.
      await expect(page.getByRole("complementary", { name: "Contact and context" })).toContainText(
        "The reply window is closed",
      );
    } finally {
      await context.close();
    }
  });
});

test.describe("viewer", () => {
  test("reads the thread but cannot reply, change the status or mark it read", async ({ browser, baseURL }) => {
    await admin.from("conversations").update({ unread_count: 1 }).eq("id", fixture.open.id);

    const { context, page } = await openAs(browser, baseURL, VIEWER, `${INBOX}/${fixture.open.id}`);
    try {
      const thread = page.getByRole("region", { name: "Message thread" });
      await expect(thread.getByText(`Do you deliver? ${fixture.tag}`)).toBeVisible();
      await expect(thread.getByText(/Your role can read the inbox but cannot send messages/)).toBeVisible();
      await expect(thread.getByRole("textbox")).toHaveCount(0);
      await expect(thread.getByRole("button", { name: "Send message" })).toHaveCount(0);

      const contact = page.getByRole("complementary", { name: "Contact and context" });
      await expect(contact).toContainText(fixture.open.name);
      await expect(contact.getByRole("combobox")).toHaveCount(0);

      // Reading as a viewer does not mark the conversation read for the team.
      await page.waitForLoadState("networkidle");
      expect(await unreadCount(fixture.open)).toBe(1);
    } finally {
      await context.close();
      await admin.from("conversations").update({ unread_count: 0 }).eq("id", fixture.open.id);
    }
  });
});

test.describe("live updates", () => {
  test("a new message appears in the open thread without a reload", async ({ browser, baseURL }) => {
    const { context, page } = await openAs(browser, baseURL, OWNER, `${INBOX}/${fixture.open.id}`);
    try {
      const thread = page.getByRole("region", { name: "Message thread" });
      await expect(thread.getByText(`Do you deliver? ${fixture.tag}`)).toBeVisible();
      // Give the Realtime channel a moment to join before the row is written.
      await page.waitForTimeout(2_000);

      const body = `Are you still there? ${fixture.tag} ${Date.now()}`;
      const { error } = await admin.from("messages").insert({
        workspace_id: ACME_ID,
        conversation_id: fixture.open.id,
        external_message_id: `${fixture.tag}-open-live-${Date.now()}`,
        direction: "inbound",
        sender_type: "contact",
        message_type: "text",
        body,
        status: "received",
        platform_created_at: new Date().toISOString(),
      });
      expect(error).toBeNull();

      await expect(thread.getByText(body)).toBeVisible({ timeout: 20_000 });
    } finally {
      await context.close();
    }
  });
});
