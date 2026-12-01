import { createHmac, randomInt } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { GET, POST } from "@/app/api/webhooks/[platform]/route";
import type { Database } from "@/types/database.types";

/**
 * A signed webhook, end to end against the local Supabase stack:
 * route → signature check → `webhook_events` → processing → `comments` / `messages` rows,
 * and the Realtime broadcast that the insert triggers.
 *
 * No platform is called. The deliveries are built here and signed with the mock app secret of
 * the integration environment. Everything is keyed to one Facebook Page id that only this run
 * uses, in the seeded workspace `globex`; the secret key of the local stack creates and
 * removes the rows of this test only.
 */

const GLOBEX_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const PASSWORD = "SocialFlow-Local-1!";
const seed = String(randomInt(100_000, 999_999));
const PAGE_ID = `9000${seed}00001`;
const POST_ID = `${PAGE_ID}_2000${seed}`;
const PERSON_ID = `6000${seed}00001`;

const scheduled = vi.hoisted(() => ({ callbacks: [] as Array<() => unknown> }));

// `after()` needs a Next.js request scope. Here the callbacks are collected and run by hand,
// which is exactly the order of events in production: answer first, process afterwards.
vi.mock("next/server", () => ({
  after: (callback: () => unknown) => {
    scheduled.callbacks.push(callback);
  },
}));

type Db = SupabaseClient<Database>;

let admin: Db;
let accountId: string;

function localEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const appSecret = process.env.META_APP_SECRET;
  if (!url || !publishableKey || !secretKey || !appSecret) throw new Error("The local environment is not set.");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Refusing to run against a Supabase URL that is not local.");
  }
  return { url, publishableKey, secretKey, appSecret };
}

async function signedIn(email: string): Promise<Db> {
  const { url, publishableKey } = localEnv();
  const db = createClient<Database>(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await db.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`Could not sign in ${email}: ${error.message}`);
  return db;
}

const sign = (body: string, secret = localEnv().appSecret) =>
  `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;

const context = (platform: string) =>
  ({ params: Promise.resolve({ platform }) }) as unknown as RouteContext<"/api/webhooks/[platform]">;

function deliver(body: string, signature: string) {
  return POST(
    new Request("http://localhost:3000/api/webhooks/facebook", {
      method: "POST",
      body,
      headers: { "content-type": "application/json", "x-hub-signature-256": signature },
    }),
    context("facebook"),
  );
}

async function runAfter() {
  const callbacks = scheduled.callbacks.splice(0);
  for (const callback of callbacks) await callback();
  return callbacks.length;
}

function commentDelivery(commentId: string, message: string, createdTime: number) {
  return JSON.stringify({
    object: "page",
    entry: [
      {
        id: PAGE_ID,
        time: createdTime + 5,
        changes: [
          {
            field: "feed",
            value: {
              item: "comment",
              verb: "add",
              comment_id: commentId,
              post_id: POST_ID,
              parent_id: POST_ID,
              from: { id: PERSON_ID, name: "Integration Person" },
              message,
              created_time: createdTime,
            },
          },
        ],
      },
    ],
  });
}

function messageDelivery(mid: string, text: string, timestamp: number) {
  return JSON.stringify({
    object: "page",
    entry: [
      {
        id: PAGE_ID,
        time: timestamp,
        messaging: [{ sender: { id: PERSON_ID }, recipient: { id: PAGE_ID }, timestamp, message: { mid, text } }],
      },
    ],
  });
}

async function eventsFor(fragment: string) {
  const { data, error } = await admin
    .from("webhook_events")
    .select("id, dedupe_key, status, workspace_id, social_account_id, processed_at")
    .eq("platform", "facebook")
    .like("dedupe_key", `%${fragment}%`);
  if (error) throw new Error(error.message);
  return data;
}

async function commentsFor(externalCommentId: string) {
  const { data, error } = await admin
    .from("comments")
    .select("id, workspace_id, social_account_id, body, direction, status, author_name, external_post_id, sentiment")
    .eq("social_account_id", accountId)
    .eq("external_comment_id", externalCommentId);
  if (error) throw new Error(error.message);
  return data;
}

beforeAll(async () => {
  const { url, secretKey } = localEnv();
  admin = createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const account = await admin
    .from("social_accounts")
    .insert({
      workspace_id: GLOBEX_ID,
      platform: "facebook",
      account_type: "page",
      external_account_id: PAGE_ID,
      display_name: `Integration engagement ${seed}`,
      status: "active",
    })
    .select("id")
    .single();
  if (account.error) throw new Error(`Could not create the test account: ${account.error.message}`);
  accountId = account.data.id;
});

afterAll(async () => {
  if (!admin) return;
  // Comments and conversations (with their messages) go with the account.
  await admin.from("webhook_events").delete().eq("platform", "facebook").like("dedupe_key", `%${seed}%`);
  if (accountId) await admin.from("social_accounts").delete().eq("id", accountId).eq("workspace_id", GLOBEX_ID);
});

describe("signed webhook → stored → processed", () => {
  const commentId = `${POST_ID}_5000${seed}1`;
  const body = commentDelivery(commentId, `Is this gluten free? ${seed}`, Math.floor(Date.now() / 1000) - 30);

  it("answers the subscription handshake only with the verify token", async () => {
    const url = new URL("http://localhost:3000/api/webhooks/facebook");
    url.searchParams.set("hub.mode", "subscribe");
    url.searchParams.set("hub.challenge", "challenge-123");
    url.searchParams.set("hub.verify_token", process.env.META_WEBHOOK_VERIFY_TOKEN ?? "");

    const accepted = await GET(new Request(url), context("facebook"));
    expect(accepted.status).toBe(200);
    expect(await accepted.text()).toBe("challenge-123");

    url.searchParams.set("hub.verify_token", "guess");
    expect((await GET(new Request(url), context("facebook"))).status).toBe(403);
  });

  it("rejects a wrong signature with 401 and stores nothing", async () => {
    const response = await deliver(body, sign(body, "not-the-app-secret"));

    expect(response.status).toBe(401);
    expect(await eventsFor(commentId)).toHaveLength(0);
    expect(await commentsFor(commentId)).toHaveLength(0);
    expect(scheduled.callbacks).toHaveLength(0);
  });

  it("stores a signed delivery, answers 200, then creates the comment and broadcasts it", async () => {
    // A member of the workspace listens on the private inbox channel, as the browser does.
    const owner = await signedIn("owner@globex.test");
    await owner.realtime.setAuth();
    const received: unknown[] = [];
    const channel = owner
      .channel(`workspace:${GLOBEX_ID}:inbox`, { config: { private: true } })
      .on("broadcast", { event: "comment.created" }, (message) => received.push(message.payload));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The Realtime channel did not subscribe in time.")), 15_000);
      channel.subscribe((status) => {
        if (status === "SUBSCRIBED") {
          clearTimeout(timer);
          resolve();
        }
      });
    });

    try {
      const response = await deliver(body, sign(body));

      expect(response.status).toBe(200);
      // Stored before the answer, not processed yet.
      const stored = await eventsFor(commentId);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ status: "received", processed_at: null });
      expect(await commentsFor(commentId)).toHaveLength(0);

      expect(await runAfter()).toBe(1);

      const comments = await commentsFor(commentId);
      expect(comments).toHaveLength(1);
      expect(comments[0]).toMatchObject({
        workspace_id: GLOBEX_ID,
        social_account_id: accountId,
        body: `Is this gluten free? ${seed}`,
        direction: "inbound",
        status: "new",
        author_name: "Integration Person",
        external_post_id: POST_ID,
        // Filled by the AI phase, never guessed here.
        sentiment: null,
      });

      const processed = await eventsFor(commentId);
      expect(processed[0]).toMatchObject({
        status: "processed",
        workspace_id: GLOBEX_ID,
        social_account_id: accountId,
      });
      expect(processed[0]?.processed_at).not.toBeNull();

      // The insert fired the trigger: the member's channel gets the id, and only the id.
      await vi.waitFor(
        () => {
          expect(received).toContainEqual(
            expect.objectContaining({ id: comments[0]?.id, social_account_id: accountId, status: "new" }),
          );
        },
        { timeout: 15_000, interval: 250 },
      );
      expect(JSON.stringify(received)).not.toContain("gluten");
    } finally {
      await owner.removeChannel(channel);
    }
  });

  it("acknowledges the same delivery again and still has one event and one comment", async () => {
    const response = await deliver(body, sign(body));

    expect(response.status).toBe(200);
    // Nothing new was stored, so nothing was scheduled.
    expect(scheduled.callbacks).toHaveLength(0);
    expect(await eventsFor(commentId)).toHaveLength(1);
    expect(await commentsFor(commentId)).toHaveLength(1);
  });

  it("shows the comment to a member of the workspace and to nobody else", async () => {
    const [member, outsider] = await Promise.all([signedIn("viewer@globex.test"), signedIn("owner@acme.test")]);

    const seen = await member.from("comments").select("id").eq("external_comment_id", commentId);
    const hidden = await outsider.from("comments").select("id").eq("external_comment_id", commentId);

    expect(seen.data).toHaveLength(1);
    expect(hidden.data).toEqual([]);

    // The webhook inbox is server-only: no user session can read it.
    const events = await member.from("webhook_events").select("id").limit(1);
    expect(events.data ?? []).toEqual([]);
  });

  it("ignores a signed delivery for a Page that nobody connected", async () => {
    const strangerComment = `8000${seed}_1_2`;
    const stranger = commentDelivery(strangerComment, "hello", Math.floor(Date.now() / 1000)).replaceAll(PAGE_ID, `8000${seed}00009`);

    expect((await deliver(stranger, sign(stranger))).status).toBe(200);
    await runAfter();

    const events = await eventsFor(strangerComment);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ status: "ignored", workspace_id: null });
    const { data } = await admin.from("comments").select("id").eq("external_comment_id", strangerComment);
    expect(data).toEqual([]);
  });
});

describe("signed message webhook → conversation and message", () => {
  const mid = `m_integration_${seed}_1`;
  const sentAt = Date.now() - 60_000;

  it("creates the conversation once and keeps its summary columns", async () => {
    const body = messageDelivery(mid, `Hello from ${seed}`, sentAt);

    expect((await deliver(body, sign(body))).status).toBe(200);
    await runAfter();
    // A second delivery of the same message, as Meta does when it retries.
    expect((await deliver(body, sign(body))).status).toBe(200);
    await runAfter();

    const { data: conversations, error } = await admin
      .from("conversations")
      .select("id, workspace_id, participant_external_id, status, unread_count, last_message_preview, last_inbound_at, reply_window_expires_at")
      .eq("social_account_id", accountId);
    if (error) throw new Error(error.message);
    expect(conversations).toHaveLength(1);
    const conversation = conversations[0];
    expect(conversation).toMatchObject({
      workspace_id: GLOBEX_ID,
      participant_external_id: PERSON_ID,
      status: "open",
      unread_count: 1,
      last_message_preview: `Hello from ${seed}`,
    });
    // The reply window ends 24 hours after the person's message.
    expect(Date.parse(conversation?.reply_window_expires_at ?? "") - Date.parse(conversation?.last_inbound_at ?? "")).toBe(
      24 * 3_600_000,
    );
    expect(Date.parse(conversation?.last_inbound_at ?? "")).toBe(sentAt);

    const { data: messages } = await admin
      .from("messages")
      .select("direction, sender_type, status, body, external_message_id")
      .eq("conversation_id", conversation?.id ?? "");
    expect(messages).toEqual([
      { direction: "inbound", sender_type: "contact", status: "received", body: `Hello from ${seed}`, external_message_id: mid },
    ]);
  });

  it("adds a second message to the same conversation and counts it as unread", async () => {
    const body = messageDelivery(`m_integration_${seed}_2`, "Are you open today?", sentAt + 30_000);

    expect((await deliver(body, sign(body))).status).toBe(200);
    await runAfter();

    const { data: conversations } = await admin
      .from("conversations")
      .select("unread_count, last_message_preview")
      .eq("social_account_id", accountId);
    expect(conversations).toEqual([{ unread_count: 2, last_message_preview: "Are you open today?" }]);
  });
});
