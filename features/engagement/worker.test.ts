import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { SocialApiError } from "@/lib/social/errors";
import { facebookAdapter } from "@/lib/social/facebook";
import { instagramAdapter } from "@/lib/social/instagram";
import { installSocialTestEnv } from "@/lib/social/testing/test-env";
import {
  Secret,
  type AdapterContext,
  type NormalisedComment,
  type NormalisedConversation,
  type NormalisedEvent,
  type SocialAdapter,
} from "@/lib/social/types";
import { youtubeAdapter } from "@/lib/social/youtube";

import { FakeEngagementDb } from "./testing/fake-db";
import {
  WEBHOOK_RETRY,
  nextWebhookAttemptAt,
  parseStoredEvent,
  processWebhookEvent,
  runSyncEngagement,
  serialiseEvent,
  storeWebhookDelivery,
  type WebhookEventRow,
} from "./worker";

vi.mock("@/lib/logger", () => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => logger };
  return { logger };
});

installSocialTestEnv();

const WORKSPACE = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER_WORKSPACE = "bbbbbbbb-0000-4000-8000-000000000001";
const FB_PAGE = "100000000000001";
const IG_ACCOUNT = "17840000000000001";
const NOW = new Date("2026-11-29T12:10:00.000Z");

const fixtureBody = (platform: string, name: string) =>
  JSON.stringify(JSON.parse(readFileSync(join(process.cwd(), "tests", "fixtures", platform, `${name}.json`), "utf8")));

let db: FakeEngagementDb;

function seedAccount(overrides: Record<string, unknown> = {}) {
  return db.seed("social_accounts", {
    workspace_id: WORKSPACE,
    platform: "facebook",
    external_account_id: FB_PAGE,
    display_name: "Acme Page",
    status: "active",
    capabilities: {},
    last_synced_at: null,
    engagement_synced_at: null,
    engagement_sync_attempted_at: null,
    ...overrides,
  });
}

async function store(platform: "facebook" | "instagram", body: string): Promise<WebhookEventRow[]> {
  const adapter = platform === "facebook" ? facebookAdapter : instagramAdapter;
  return storeWebhookDelivery(platform, body, adapter.parseWebhook!(body), { admin: db.asClient() });
}

const deps = () => ({ admin: db.asClient(), now: () => NOW });

beforeEach(() => {
  db = new FakeEngagementDb();
  db.now = () => NOW;
});

describe("stored event format", () => {
  it("round-trips a comment event, turning dates back into Date objects", () => {
    const [event] = facebookAdapter.parseWebhook!(fixtureBody("facebook", "webhook-feed-comment"));
    const restored = parseStoredEvent(JSON.parse(JSON.stringify(serialiseEvent(event as NormalisedEvent))));

    expect(restored).toEqual(event);
    expect(restored?.type === "comment" && restored.comment?.platformCreatedAt).toBeInstanceOf(Date);
  });

  it.each([null, {}, { v: 2, event: {} }, { v: 1, event: { type: "comment" } }, { v: 1, unhandled: true }, "text"])(
    "gives null for a payload it does not understand: %j",
    (payload) => {
      expect(parseStoredEvent(payload)).toBeNull();
    },
  );
});

describe("storeWebhookDelivery", () => {
  it("stores one row per event, keyed by the event's dedupe key", async () => {
    const rows = await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));

    // The fixture holds a new comment, a reaction (not handled) and a removed comment.
    expect(rows).toHaveLength(2);
    expect(db.rows("webhook_events").map((row) => row.dedupe_key)).toEqual([
      "facebook:comment:100000000000001_200000000000001_500000000000004:created:1795953590",
      "facebook:comment:100000000000001_200000000000001_500000000000005:deleted:1795953600",
    ]);
    expect(db.rows("webhook_events").every((row) => row.status === "received")).toBe(true);
  });

  it("stores nothing new for a repeated delivery", async () => {
    const body = fixtureBody("facebook", "webhook-feed-comment");
    await store("facebook", body);
    const again = await store("facebook", body);

    expect(again).toEqual([]);
    expect(db.rows("webhook_events")).toHaveLength(2);
  });

  it("keeps a verified delivery without usable events as one ignored row, without its content", async () => {
    const body = JSON.stringify({ object: "page", entry: [{ id: FB_PAGE, changes: [{ field: "feed", value: { item: "reaction" } }] }] });
    const rows = await storeWebhookDelivery("facebook", body, [], { admin: db.asClient() });
    await storeWebhookDelivery("facebook", body, [], { admin: db.asClient() });

    expect(rows).toEqual([]);
    expect(db.rows("webhook_events")).toHaveLength(1);
    const row = db.rows("webhook_events")[0];
    expect(row?.status).toBe("ignored");
    expect(String(row?.dedupe_key)).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(JSON.stringify(row?.payload)).not.toContain("reaction");
  });
});

describe("processWebhookEvent", () => {
  it("creates the comment once, however often the event is processed", async () => {
    const account = seedAccount();
    const [event] = await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));

    const first = await processWebhookEvent(event as WebhookEventRow, deps());
    const second = await processWebhookEvent(event as WebhookEventRow, deps());

    expect(first).toEqual({ status: "processed", comments: 1, messages: 0 });
    expect(second).toEqual({ status: "processed", comments: 0, messages: 0 });
    expect(db.rows("comments")).toHaveLength(1);
    // One real INSERT means one `comment.created` broadcast.
    expect(db.insertsInto("comments")).toHaveLength(1);

    expect(db.rows("comments")[0]).toMatchObject({
      workspace_id: WORKSPACE,
      social_account_id: account.id,
      platform: "facebook",
      external_comment_id: "100000000000001_200000000000001_500000000000004",
      external_post_id: "100000000000001_200000000000001",
      direction: "inbound",
      author_name: "Test Person One",
      status: "new",
      sentiment: null,
    });
    expect(db.rows("webhook_events")[0]).toMatchObject({
      status: "processed",
      workspace_id: WORKSPACE,
      social_account_id: account.id,
      processed_at: NOW.toISOString(),
    });
  });

  it("gives one comment when a second delivery repeats the same event", async () => {
    seedAccount();
    const body = fixtureBody("facebook", "webhook-feed-comment");

    for (const row of await store("facebook", body)) await processWebhookEvent(row, deps());
    for (const row of await store("facebook", body)) await processWebhookEvent(row, deps());

    expect(db.rows("comments")).toHaveLength(1);
  });

  it("does not undo what the team did when the event is processed again", async () => {
    seedAccount();
    const [event] = await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));
    await processWebhookEvent(event as WebhookEventRow, deps());
    Object.assign(db.rows("comments")[0] as object, { status: "archived", assigned_to: "a0000000-0000-4000-8000-000000000003" });

    await processWebhookEvent(event as WebhookEventRow, deps());

    expect(db.rows("comments")[0]).toMatchObject({
      status: "archived",
      assigned_to: "a0000000-0000-4000-8000-000000000003",
    });
  });

  it("ignores an event for an account that is not connected, and stores nothing", async () => {
    const [event] = await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));

    const outcome = await processWebhookEvent(event as WebhookEventRow, deps());

    expect(outcome.status).toBe("ignored");
    expect(db.rows("comments")).toHaveLength(0);
    expect(db.rows("webhook_events")[0]).toMatchObject({ status: "ignored", workspace_id: null });
  });

  it("ignores an event for a disconnected account", async () => {
    seedAccount({ status: "disconnected" });
    const [event] = await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));

    expect((await processWebhookEvent(event as WebhookEventRow, deps())).status).toBe("ignored");
    expect(db.rows("comments")).toHaveLength(0);
  });

  it("writes to every workspace that connected the same account, each with its own workspace id", async () => {
    seedAccount();
    seedAccount({ workspace_id: OTHER_WORKSPACE });
    const [event] = await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));

    await processWebhookEvent(event as WebhookEventRow, deps());

    expect(db.rows("comments").map((row) => row.workspace_id).sort()).toEqual([WORKSPACE, OTHER_WORKSPACE]);
  });

  it("marks a stored comment as deleted when the platform removes it", async () => {
    const account = seedAccount();
    db.seed("comments", {
      workspace_id: WORKSPACE,
      social_account_id: account.id,
      external_comment_id: "100000000000001_200000000000001_500000000000005",
      status: "read",
    });
    const rows = await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));

    await processWebhookEvent(rows[1] as WebhookEventRow, deps());

    expect(db.find("comments", "100000000000001_200000000000001_500000000000005")?.status).toBe("deleted");
  });

  it("stores an Instagram comment from the Instagram payload shape", async () => {
    seedAccount({ platform: "instagram", external_account_id: IG_ACCOUNT });
    const [event] = await store("instagram", fixtureBody("instagram", "webhook-comment"));

    await processWebhookEvent(event as WebhookEventRow, deps());

    expect(db.rows("comments")[0]).toMatchObject({
      platform: "instagram",
      external_post_id: "17890000000000001",
      author_name: "test_person_one",
      body: "Where is your shop?",
    });
  });

  it("creates the conversation and its messages once, and keeps the unread count right", async () => {
    const account = seedAccount();
    const body = fixtureBody("facebook", "webhook-message");
    const rows = await store("facebook", body);
    // An inbound message and the Page's own echo; the read receipt carries no message.
    expect(rows).toHaveLength(2);

    await processWebhookEvent(rows[0] as WebhookEventRow, deps());
    await processWebhookEvent(rows[0] as WebhookEventRow, deps());

    expect(db.rows("conversations")).toHaveLength(1);
    expect(db.rows("messages")).toHaveLength(1);
    expect(db.rows("conversations")[0]).toMatchObject({
      workspace_id: WORKSPACE,
      social_account_id: account.id,
      participant_external_id: "600000000000001",
      external_conversation_id: "participant:600000000000001",
      unread_count: 1,
      last_message_preview: "Hello!",
      last_inbound_at: "2026-11-29T12:00:00.000Z",
      reply_window_expires_at: "2026-11-30T12:00:00.000Z",
    });
    expect(db.rows("messages")[0]).toMatchObject({ direction: "inbound", sender_type: "contact", status: "received" });

    // The echo of the Page's answer: stored as outbound, and nothing is waiting any more.
    await processWebhookEvent(rows[1] as WebhookEventRow, deps());
    await processWebhookEvent(rows[1] as WebhookEventRow, deps());

    expect(db.rows("conversations")).toHaveLength(1);
    expect(db.rows("messages")).toHaveLength(2);
    expect(db.rows("conversations")[0]).toMatchObject({
      unread_count: 0,
      last_message_preview: "Hi, how can we help?",
      last_inbound_at: "2026-11-29T12:00:00.000Z",
    });
    expect(db.rows("messages")[1]).toMatchObject({ direction: "outbound", sender_type: "member", status: "sent" });
  });

  it("stores the message and its summary together: a failed attempt leaves neither, the retry counts once", async () => {
    seedAccount();
    const [event] = await store("facebook", fixtureBody("facebook", "webhook-message"));
    // The database function fails as a whole: no message without its summary.
    db.failNext.set("rpc:ingest_message", "connection lost");

    const first = await processWebhookEvent(event as WebhookEventRow, deps());
    expect(first.status).toBe("failed");
    expect(db.rows("messages")).toHaveLength(0);
    expect(db.rows("conversations")[0]).toMatchObject({ unread_count: 0, last_message_at: null });
    expect(db.rows("webhook_events")[0]).toMatchObject({ status: "failed", error_message: "messages.ingest (XX000)" });

    const retry = await processWebhookEvent(event as WebhookEventRow, deps());
    const again = await processWebhookEvent(event as WebhookEventRow, deps());

    expect(retry).toEqual({ status: "processed", comments: 0, messages: 1 });
    expect(again).toEqual({ status: "processed", comments: 0, messages: 0 });
    expect(db.rows("messages")).toHaveLength(1);
    // Counted once, however often it is processed after that.
    expect(db.rows("conversations")[0]).toMatchObject({
      unread_count: 1,
      last_message_preview: "Hello!",
      last_inbound_at: "2026-11-29T12:00:00.000Z",
    });
  });

  it("uses one database call per conversation and per message, scoped to the account's workspace", async () => {
    const account = seedAccount();
    const [event] = await store("facebook", fixtureBody("facebook", "webhook-message"));
    const rpc = vi.spyOn(db, "rpc");

    await processWebhookEvent(event as WebhookEventRow, deps());

    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["ensure_conversation", "ingest_message"]);
    expect(rpc.mock.calls[0]?.[1]).toEqual({
      p_workspace_id: WORKSPACE,
      p_social_account_id: account.id,
      // A webhook knows the person, not the thread.
      p_external_conversation_id: undefined,
      p_participant_external_id: "600000000000001",
      p_participant_name: undefined,
      p_participant_avatar_url: undefined,
    });
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({
      p_workspace_id: WORKSPACE,
      p_conversation_id: db.rows("conversations")[0]?.id,
      p_direction: "inbound",
      p_message_type: "text",
      p_platform_created_at: "2026-11-29T12:00:00.000Z",
      p_preview: "Hello!",
      p_body: "Hello!",
      p_attachments: [],
      // 24 hours after the person's message (Messenger policy).
      p_reply_window_expires_at: "2026-11-30T12:00:00.000Z",
      p_sender_type: undefined,
      p_sent_by: undefined,
    });
  });

  it("keeps one conversation per person when the webhook and the sync job both see it", async () => {
    const account = seedAccount();
    const rows = await store("facebook", fixtureBody("facebook", "webhook-message"));
    await processWebhookEvent(rows[0] as WebhookEventRow, deps());
    expect(db.rows("conversations")[0]?.external_conversation_id).toBe("participant:600000000000001");

    const conversation: NormalisedConversation = {
      externalConversationId: "t_real_thread",
      participantExternalId: "600000000000001",
      participantName: "Test Person One",
      participantAvatarUrl: null,
      lastMessageAt: new Date("2026-11-29T12:00:00.000Z"),
      messages: [],
    };
    await runSyncEngagement(cron(), {
      ...deps(),
      getAdapter: () => fakeAdapter({ platform: "facebook", fetchConversations: async () => ({ items: [conversation], nextCursor: null }) }),
      getContext: async (ref) => fakeAdapterContext(ref),
    });
    // A later webhook still has no thread id.
    await processWebhookEvent(rows[1] as WebhookEventRow, deps());

    expect(db.rows("conversations")).toHaveLength(1);
    expect(db.rows("conversations")[0]).toMatchObject({
      social_account_id: account.id,
      // The synthetic id was replaced by the platform's.
      external_conversation_id: "t_real_thread",
      participant_external_id: "600000000000001",
      participant_name: "Test Person One",
    });
    expect(db.rows("messages")).toHaveLength(2);
  });

  it("does not let an older message move the preview backwards or count as unread", async () => {
    const account = seedAccount();
    const conversationRow = db.seed("conversations", {
      workspace_id: WORKSPACE,
      social_account_id: account.id,
      platform: "facebook",
      external_conversation_id: "participant:600000000000001",
      participant_external_id: "600000000000001",
      unread_count: 2,
      last_message_at: "2026-11-29T12:05:00.000Z",
      last_message_preview: "The newest one",
      last_inbound_at: "2026-11-29T12:05:00.000Z",
      reply_window_expires_at: "2026-11-30T12:05:00.000Z",
    });
    // The fixture's message is from 12:00, five minutes older than what is stored.
    const [event] = await store("facebook", fixtureBody("facebook", "webhook-message"));

    expect(await processWebhookEvent(event as WebhookEventRow, deps())).toMatchObject({ status: "processed", messages: 1 });

    expect(db.find("conversations", conversationRow.id as string)).toMatchObject({
      unread_count: 2,
      last_message_at: "2026-11-29T12:05:00.000Z",
      last_message_preview: "The newest one",
      last_inbound_at: "2026-11-29T12:05:00.000Z",
      reply_window_expires_at: "2026-11-30T12:05:00.000Z",
    });
    expect(db.rows("messages")).toHaveLength(1);
  });

  it("opens a closed conversation again when the person writes", async () => {
    const account = seedAccount();
    db.seed("conversations", {
      workspace_id: WORKSPACE,
      social_account_id: account.id,
      platform: "facebook",
      external_conversation_id: "t_real_conversation",
      participant_external_id: "600000000000001",
      status: "closed",
    });
    const [event] = await store("facebook", fixtureBody("facebook", "webhook-message"));

    await processWebhookEvent(event as WebhookEventRow, deps());

    expect(db.rows("conversations")).toHaveLength(1);
    expect(db.rows("conversations")[0]).toMatchObject({
      status: "open",
      unread_count: 1,
      external_conversation_id: "t_real_conversation",
    });
  });

  it("marks the event failed, without throwing, when the database refuses", async () => {
    seedAccount();
    const [event] = await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));
    db.failNext.set("comments:upsert", "connection lost");

    const outcome = await processWebhookEvent(event as WebhookEventRow, deps());

    expect(outcome.status).toBe("failed");
    expect(db.rows("webhook_events")[0]).toMatchObject({
      status: "failed",
      error_message: "comments.insert (XX000)",
      // First failure: tried again five minutes later.
      attempts: 1,
      next_attempt_at: "2026-11-29T12:15:00.000Z",
    });
    expect(db.rows("webhook_events")[0]?.processed_at).toBeNull();
  });

  it("backs off further with every failure and stops scheduling after the last attempt", async () => {
    seedAccount();
    await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));
    const waits: Array<string | null> = [];

    for (let failure = 1; failure <= WEBHOOK_RETRY.maxAttempts; failure += 1) {
      db.failNext.set("comments:upsert", "connection lost");
      // The job passes the stored row, which carries the attempts so far.
      const row = { ...db.rows("webhook_events")[0] } as WebhookEventRow;
      await processWebhookEvent(row, deps());
      expect(db.rows("webhook_events")[0]?.attempts).toBe(failure);
      waits.push(db.rows("webhook_events")[0]?.next_attempt_at as string | null);
    }

    expect(waits).toEqual([
      "2026-11-29T12:15:00.000Z", // + 5 minutes
      "2026-11-29T12:40:00.000Z", // + 30 minutes
      "2026-11-29T14:10:00.000Z", // + 2 hours
      "2026-11-29T18:10:00.000Z", // + 6 hours
      null, // given up
    ]);
    expect(db.rows("webhook_events")[0]?.status).toBe("failed");
  });

  it("clears the retry time when a retried event succeeds, and keeps the attempt count as history", async () => {
    seedAccount();
    await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));
    db.failNext.set("comments:upsert", "connection lost");
    await processWebhookEvent({ ...db.rows("webhook_events")[0] } as WebhookEventRow, deps());

    const outcome = await processWebhookEvent({ ...db.rows("webhook_events")[0] } as WebhookEventRow, deps());

    expect(outcome.status).toBe("processed");
    expect(db.rows("webhook_events")[0]).toMatchObject({ status: "processed", attempts: 1, next_attempt_at: null, error_message: null });
  });

  it("ignores a YouTube upload notification: it carries nothing for comments", async () => {
    seedAccount({ platform: "youtube", external_account_id: "UCfake0000000000000000001" });
    const push = JSON.parse(readFileSync(join(process.cwd(), "tests", "fixtures", "youtube", "push-notification.json"), "utf8")) as { body: string };
    const rows = await storeWebhookDelivery("youtube", push.body, youtubeAdapter.parseWebhook!(push.body), {
      admin: db.asClient(),
    });

    expect((await processWebhookEvent(rows[0] as WebhookEventRow, deps())).status).toBe("ignored");
    expect(db.rows("comments")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Sync job
// ---------------------------------------------------------------------------

const fakeAdapterContext = (ref: { socialAccountId: string; workspaceId: string }): AdapterContext => ({
  socialAccountId: ref.socialAccountId,
  workspaceId: ref.workspaceId,
  platform: "youtube",
  externalAccountId: "UCfake0000000000000000001",
  accessToken: new Secret("FAKE-TOKEN"),
  grantedScopes: [],
  metadata: {},
});

function comment(id: string, at: string, overrides: Partial<NormalisedComment> = {}): NormalisedComment {
  return {
    externalCommentId: id,
    externalPostId: "fakeVid0001",
    externalParentId: null,
    authorExternalId: "UCviewer",
    authorName: "Viewer",
    authorAvatarUrl: null,
    body: `Comment ${id}`,
    isHidden: false,
    isOwn: false,
    platformCreatedAt: new Date(at),
    ...overrides,
  };
}

function fakeAdapter(overrides: Partial<SocialAdapter>): SocialAdapter {
  return { platform: "youtube", ...overrides } as SocialAdapter;
}

const cron = (elapsedMs = 0) => ({ runId: "run-1", elapsedMs: () => elapsedMs });

describe("runSyncEngagement", () => {
  it("polls YouTube comments and stores them once across runs", async () => {
    const account = seedAccount({ platform: "youtube", external_account_id: "UCfake0000000000000000001" });
    const fetchComments = vi.fn<NonNullable<SocialAdapter["fetchComments"]>>(async (_ctx, cursor) => ({
      items: [
        comment("c2", "2026-11-29T11:00:00.000Z", { externalParentId: "c1", externalCommentId: "c1.r1" }),
        comment("c1", "2026-11-29T10:00:00.000Z"),
      ].filter((item) => !cursor.since || item.platformCreatedAt > cursor.since),
      nextCursor: null,
    }));
    const options = {
      ...deps(),
      getAdapter: () => fakeAdapter({ fetchComments }),
      getContext: async (ref: { socialAccountId: string; workspaceId: string }) => fakeAdapterContext(ref),
    };

    const first = await runSyncEngagement(cron(), options);
    const second = await runSyncEngagement(cron(), options);

    expect(first).toMatchObject({ accounts: 1, accountsFailed: 0, comments: 2, messages: 0, stoppedEarly: false });
    expect(second).toMatchObject({ accounts: 1, comments: 0 });
    expect(db.rows("comments")).toHaveLength(2);

    // The first run has no cursor; the second asks only for what is newer than the newest stored comment.
    expect(fetchComments.mock.calls[0]?.[1]).toMatchObject({ cursor: null, since: null });
    // Ten minutes before the newest stored comment: the overlap that catches late rows.
    expect(fetchComments.mock.calls[1]?.[1].since?.toISOString()).toBe("2026-11-29T10:50:00.000Z");
    // Channel-wide listing: no post id.
    expect(fetchComments.mock.calls[0]?.[1].externalPostId).toBeUndefined();

    // The reply was stored after its parent and points at it.
    const parent = db.find("comments", "c1");
    expect(db.find("comments", "c1.r1")?.parent_comment_id).toBe(parent?.id);
    expect(db.find("social_accounts", account.id as string)).toMatchObject({
      last_synced_at: NOW.toISOString(),
      engagement_synced_at: NOW.toISOString(),
      engagement_sync_attempted_at: NOW.toISOString(),
    });
  });

  it("polls per post on the webhook platforms, for posts published from the app", async () => {
    const account = seedAccount();
    db.seed("post_variants", {
      workspace_id: WORKSPACE,
      social_account_id: account.id,
      external_post_id: "100000000000001_200000000000001",
      published_at: "2026-11-29T09:00:00.000Z",
    });
    db.seed("post_variants", { workspace_id: WORKSPACE, social_account_id: account.id, external_post_id: null });
    const fetchComments = vi.fn<NonNullable<SocialAdapter["fetchComments"]>>(async (_ctx, cursor) => ({
      items: [comment("fb-c1", "2026-11-29T10:00:00.000Z", { externalPostId: cursor.externalPostId ?? "" })],
      nextCursor: null,
    }));

    const stats = await runSyncEngagement(cron(), {
      ...deps(),
      getAdapter: () => fakeAdapter({ platform: "facebook", fetchComments }),
      getContext: async (ref) => fakeAdapterContext(ref),
    });

    expect(stats).toMatchObject({ accounts: 1, comments: 1 });
    expect(fetchComments).toHaveBeenCalledTimes(1);
    expect(fetchComments.mock.calls[0]?.[1].externalPostId).toBe("100000000000001_200000000000001");
    // The comment is linked to the post it belongs to.
    expect(db.rows("comments")[0]?.post_variant_id).toBe(db.rows("post_variants")[0]?.id);
  });

  it("stores polled conversations, counting only what is still unanswered as unread", async () => {
    seedAccount({ platform: "instagram", external_account_id: IG_ACCOUNT });
    const conversation: NormalisedConversation = {
      externalConversationId: "t_conversation_1",
      participantExternalId: "8000000000000001",
      participantName: "test_person_one",
      participantAvatarUrl: null,
      lastMessageAt: new Date("2026-11-29T11:30:00.000Z"),
      // Newest first, as the platform returns them.
      messages: [
        { externalMessageId: "m3", direction: "inbound", messageType: "text", body: "Still there?", attachments: [], senderExternalId: "8000000000000001", platformCreatedAt: new Date("2026-11-29T11:30:00.000Z") },
        { externalMessageId: "m2", direction: "outbound", messageType: "text", body: "Hello!", attachments: [], senderExternalId: IG_ACCOUNT, platformCreatedAt: new Date("2026-11-29T11:00:00.000Z") },
        { externalMessageId: "m1", direction: "inbound", messageType: "image", body: null, attachments: [{ type: "image", url: "javascript:alert(1)" }], senderExternalId: "8000000000000001", platformCreatedAt: new Date("2026-11-29T10:00:00.000Z") },
      ],
    };
    const fetchConversations = vi.fn(async () => ({ items: [conversation], nextCursor: null }));
    const options = {
      ...deps(),
      getAdapter: () => fakeAdapter({ platform: "instagram", fetchConversations }),
      getContext: async (ref: { socialAccountId: string; workspaceId: string }) => fakeAdapterContext(ref),
    };

    const first = await runSyncEngagement(cron(), options);
    const second = await runSyncEngagement(cron(), options);

    expect(first).toMatchObject({ messages: 3 });
    expect(second).toMatchObject({ messages: 0 });
    expect(db.rows("conversations")).toHaveLength(1);
    expect(db.rows("messages")).toHaveLength(3);
    expect(db.rows("conversations")[0]).toMatchObject({
      external_conversation_id: "t_conversation_1",
      participant_name: "test_person_one",
      unread_count: 1,
      last_message_preview: "Still there?",
      last_inbound_at: "2026-11-29T11:30:00.000Z",
    });
    // An attachment URL that is not http(s) is dropped, not stored.
    expect(db.find("messages", "m1")?.attachments).toEqual([{ type: "image", url: null }]);
  });

  it("keeps going when one account fails, and never throws", async () => {
    const broken = seedAccount({ platform: "youtube", external_account_id: "UCbroken00000000000000001" });
    seedAccount({ platform: "youtube", external_account_id: "UCfake0000000000000000001", workspace_id: OTHER_WORKSPACE });
    const fetchComments = vi.fn<NonNullable<SocialAdapter["fetchComments"]>>(async (ctx) => {
      if (ctx.socialAccountId === broken.id) {
        throw new SocialApiError({ category: "quota", platform: "youtube", message: "quota exceeded access_token=SECRET" });
      }
      return { items: [comment("ok-1", "2026-11-29T10:00:00.000Z")], nextCursor: null };
    });

    const stats = await runSyncEngagement(cron(), {
      ...deps(),
      getAdapter: () => fakeAdapter({ fetchComments }),
      getContext: async (ref) => fakeAdapterContext(ref),
    });

    expect(stats).toMatchObject({ accounts: 2, accountsFailed: 1, comments: 1 });
    expect(db.rows("comments")).toHaveLength(1);
    // Only the account that really synced is stamped: "last synced" is shown to people.
    expect(db.find("social_accounts", broken.id as string)).toMatchObject({
      last_synced_at: null,
      engagement_synced_at: null,
      // The failed attempt is recorded, so the account does not stay first in every run.
      engagement_sync_attempted_at: NOW.toISOString(),
    });
    expect(db.rows("social_accounts").filter((row) => row.last_synced_at === NOW.toISOString())).toHaveLength(1);
    expect(db.rows("social_accounts").filter((row) => row.engagement_synced_at === NOW.toISOString())).toHaveLength(1);
  });

  it("visits accounts by their last attempt, oldest first, so a failing account does not block the others", async () => {
    // The broken account was tried a minute ago and has never synced; the healthy ones were tried earlier.
    const broken = seedAccount({
      platform: "youtube",
      external_account_id: "UCbroken00000000000000001",
      last_synced_at: null,
      engagement_sync_attempted_at: "2026-11-29T12:09:00.000Z",
    });
    const older = seedAccount({
      platform: "youtube",
      external_account_id: "UCfake0000000000000000001",
      workspace_id: OTHER_WORKSPACE,
      last_synced_at: "2026-11-29T12:00:00.000Z",
      engagement_sync_attempted_at: "2026-11-29T12:00:00.000Z",
    });
    const never = seedAccount({ platform: "youtube", external_account_id: "UCfake0000000000000000002" });
    const visited: string[] = [];
    const fetchComments = vi.fn<NonNullable<SocialAdapter["fetchComments"]>>(async (ctx) => {
      visited.push(ctx.socialAccountId);
      if (ctx.socialAccountId === broken.id) throw new SocialApiError({ category: "quota", platform: "youtube", message: "quota" });
      return { items: [], nextCursor: null };
    });

    await runSyncEngagement(cron(), {
      ...deps(),
      getAdapter: () => fakeAdapter({ fetchComments }),
      getContext: async (ref) => fakeAdapterContext(ref),
    });

    // Never attempted first, then the oldest attempt; the failing account is last, not first.
    expect(visited).toEqual([never.id, older.id, broken.id]);
  });

  it("records an attempt for an account that has nothing to poll, without calling it synced", async () => {
    const account = seedAccount({ platform: "linkedin", external_account_id: "urn:li:organization:1", capabilities: { comments: false } });

    await runSyncEngagement(cron(), {
      ...deps(),
      getAdapter: () => fakeAdapter({ fetchComments: vi.fn() }),
      getContext: async (ref) => fakeAdapterContext(ref),
    });

    expect(db.find("social_accounts", account.id as string)).toMatchObject({
      engagement_sync_attempted_at: NOW.toISOString(),
      engagement_synced_at: null,
      last_synced_at: null,
    });
  });

  it("skips accounts that cannot be used and accounts without the capability", async () => {
    seedAccount({ platform: "youtube", status: "needs_reauth" });
    seedAccount({ platform: "linkedin", external_account_id: "urn:li:organization:1", capabilities: { comments: false } });
    const fetchComments = vi.fn();
    const getContext = vi.fn(async (ref: { socialAccountId: string; workspaceId: string }) => fakeAdapterContext(ref));

    const stats = await runSyncEngagement(cron(), {
      ...deps(),
      getAdapter: () => fakeAdapter({ fetchComments }),
      getContext,
    });

    // The LinkedIn account is visited but nothing is asked of the platform.
    expect(stats).toMatchObject({ accounts: 1, accountsFailed: 0, comments: 0 });
    expect(getContext).not.toHaveBeenCalled();
    expect(fetchComments).not.toHaveBeenCalled();
  });

  it("stops before polling when the time budget is used up", async () => {
    seedAccount({ platform: "youtube" });
    const fetchComments = vi.fn();

    const stats = await runSyncEngagement(cron(250_000), {
      ...deps(),
      getAdapter: () => fakeAdapter({ fetchComments }),
      getContext: async (ref) => fakeAdapterContext(ref),
    });

    expect(stats).toMatchObject({ accounts: 0, stoppedEarly: true });
    expect(fetchComments).not.toHaveBeenCalled();
  });

  it("retries failed events and events that were stored but never processed", async () => {
    seedAccount();
    const rows = await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));
    const [created, removed] = db.rows("webhook_events");
    Object.assign(created as object, { status: "failed", received_at: "2026-11-29T12:00:00.000Z" });
    // Stored three minutes ago and still `received`: its after() never finished.
    Object.assign(removed as object, { status: "received", received_at: "2026-11-29T12:07:00.000Z" });
    expect(rows).toHaveLength(2);

    const stats = await runSyncEngagement(cron(), { ...deps(), getAdapter: () => fakeAdapter({}), getContext: async (ref) => fakeAdapterContext(ref) });

    expect(stats).toMatchObject({ webhookEventsRetried: 2, webhookEventsProcessed: 2, webhookEventsFailed: 0 });
    expect(db.rows("webhook_events").map((row) => row.status)).toEqual(["processed", "processed"]);
    expect(db.rows("comments")).toHaveLength(1);
  });

  it("leaves a freshly stored event to its own after() and an old failure alone", async () => {
    seedAccount();
    await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));
    const [fresh, old] = db.rows("webhook_events");
    Object.assign(fresh as object, { status: "received", received_at: "2026-11-29T12:09:30.000Z" });
    Object.assign(old as object, { status: "failed", received_at: "2026-11-27T12:00:00.000Z" });

    const stats = await runSyncEngagement(cron(), { ...deps(), getAdapter: () => fakeAdapter({}), getContext: async (ref) => fakeAdapterContext(ref) });

    expect(stats).toMatchObject({ webhookEventsRetried: 0 });
    expect(db.rows("webhook_events").map((row) => row.status)).toEqual(["received", "failed"]);
  });

  it("waits for the back-off of a failed event and gives up after the last attempt", async () => {
    seedAccount();
    await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));
    const [waiting, exhausted] = db.rows("webhook_events");
    // Failed a minute ago: not due before 12:14.
    Object.assign(waiting as object, { status: "failed", attempts: 1, next_attempt_at: "2026-11-29T12:14:00.000Z", received_at: "2026-11-29T12:08:00.000Z" });
    Object.assign(exhausted as object, { status: "failed", attempts: WEBHOOK_RETRY.maxAttempts, next_attempt_at: null, received_at: "2026-11-29T03:00:00.000Z" });
    const options = { getAdapter: () => fakeAdapter({}), getContext: async (ref: { socialAccountId: string; workspaceId: string }) => fakeAdapterContext(ref) };

    const early = await runSyncEngagement(cron(), { ...deps(), ...options });
    expect(early).toMatchObject({ webhookEventsRetried: 0 });
    expect(db.rows("webhook_events").map((row) => row.status)).toEqual(["failed", "failed"]);

    // Five minutes later the first one is due; the exhausted one is still left alone.
    const later = await runSyncEngagement(cron(), { admin: db.asClient(), now: () => new Date("2026-11-29T12:15:00.000Z"), ...options });
    expect(later).toMatchObject({ webhookEventsRetried: 1, webhookEventsProcessed: 1 });
    expect(db.rows("webhook_events").map((row) => row.status)).toEqual(["processed", "failed"]);
  });

  it("counts a failed retry and schedules the next one later", async () => {
    seedAccount();
    await store("facebook", fixtureBody("facebook", "webhook-feed-comment"));
    const [event, other] = db.rows("webhook_events");
    Object.assign(event as object, { status: "failed", attempts: 2, next_attempt_at: "2026-11-29T12:00:00.000Z", received_at: "2026-11-29T11:00:00.000Z" });
    Object.assign(other as object, { status: "processed" });
    db.failNext.set("comments:upsert", "connection lost");

    const stats = await runSyncEngagement(cron(), { ...deps(), getAdapter: () => fakeAdapter({}), getContext: async (ref) => fakeAdapterContext(ref) });

    expect(stats).toMatchObject({ webhookEventsRetried: 1, webhookEventsFailed: 1 });
    // Third failure: two hours.
    expect(db.rows("webhook_events")[0]).toMatchObject({ status: "failed", attempts: 3, next_attempt_at: "2026-11-29T14:10:00.000Z" });
  });
});

describe("nextWebhookAttemptAt", () => {
  it("waits 5 minutes, 30 minutes, 2 hours and 6 hours, then stops", () => {
    const minutes = (attempts: number) => {
      const next = nextWebhookAttemptAt(attempts, NOW);
      return next === null ? null : (next.getTime() - NOW.getTime()) / 60_000;
    };
    expect([1, 2, 3, 4, 5, 6].map(minutes)).toEqual([5, 30, 120, 360, null, null]);
  });

  it("gives up well inside the 36 hours in which an event is retried at all", () => {
    const total = WEBHOOK_RETRY.backoffMs.reduce((sum, delay) => sum + delay, 0);
    expect(WEBHOOK_RETRY.backoffMs).toHaveLength(WEBHOOK_RETRY.maxAttempts - 1);
    expect(total).toBeLessThan(36 * 3_600_000);
  });
});
