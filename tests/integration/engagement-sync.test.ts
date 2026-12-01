import { randomInt } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { runSyncEngagement, serialiseEvent, type EngagementDeps } from "@/features/engagement/worker";
import { SocialApiError } from "@/lib/social/errors";
import type { AdapterContext, NormalisedComment, NormalisedConversation, SocialAdapter } from "@/lib/social/types";
import type { Database } from "@/types/database.types";

/**
 * The sync-engagement job against the local Supabase stack, with a fake adapter (no platform,
 * not even the mock server, is called).
 *
 * The job is restricted to three accounts that this test creates in the seeded workspace
 * `globex`, so no other row of the shared database is read or changed. The secret key of the
 * local stack creates and removes the rows of this test only.
 */

const GLOBEX_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const seed = String(randomInt(100_000, 999_999));
const CHANNEL_ID = `UCintegration${seed}0000001`;
const INSTAGRAM_ID = `1784${seed}0000001`;
const BROKEN_ID = `UCbroken${seed}000000000001`;
const VIDEO_ID = `vid${seed}01`;

type Db = SupabaseClient<Database>;

let admin: Db;
let youtubeAccountId: string;
let instagramAccountId: string;
let brokenAccountId: string;

function localEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secretKey) throw new Error("The local Supabase environment is not set.");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Refusing to run against a Supabase URL that is not local.");
  }
  return { url, secretKey };
}

function jobContext() {
  const startedAt = Date.now();
  return { runId: crypto.randomUUID(), elapsedMs: () => Date.now() - startedAt };
}

function comment(id: string, at: string, overrides: Partial<NormalisedComment> = {}): NormalisedComment {
  return {
    externalCommentId: id,
    externalPostId: VIDEO_ID,
    externalParentId: null,
    authorExternalId: `UCviewer${seed}`,
    authorName: "Integration Viewer",
    authorAvatarUrl: null,
    body: `Comment ${id}`,
    isHidden: false,
    isOwn: false,
    platformCreatedAt: new Date(at),
    ...overrides,
  };
}

const TOP = `c-${seed}-top`;
const REPLY = `c-${seed}-top.reply`;
const LATER = `c-${seed}-later`;

/** What the fake platform holds. A test adds to it between runs. */
const platform = {
  comments: [
    comment(REPLY, "2026-11-29T11:00:00.000Z", { externalParentId: TOP, isOwn: true, authorName: "The channel", body: "Thanks!" }),
    comment(TOP, "2026-11-29T10:00:00.000Z"),
  ],
};

const conversation: NormalisedConversation = {
  externalConversationId: `t_integration_${seed}`,
  participantExternalId: `8000${seed}00001`,
  participantName: "integration_person",
  participantAvatarUrl: null,
  lastMessageAt: new Date("2026-11-29T11:30:00.000Z"),
  messages: [
    { externalMessageId: `m-${seed}-2`, direction: "inbound", messageType: "text", body: "Still there?", attachments: [], senderExternalId: `8000${seed}00001`, platformCreatedAt: new Date("2026-11-29T11:30:00.000Z") },
    { externalMessageId: `m-${seed}-1`, direction: "inbound", messageType: "text", body: "Hello", attachments: [], senderExternalId: `8000${seed}00001`, platformCreatedAt: new Date("2026-11-29T11:00:00.000Z") },
  ],
};

const fetchComments = vi.fn<NonNullable<SocialAdapter["fetchComments"]>>();
const fetchConversations = vi.fn<NonNullable<SocialAdapter["fetchConversations"]>>();

function deps(now: Date): EngagementDeps {
  return {
    admin,
    accountIds: [youtubeAccountId, instagramAccountId, brokenAccountId],
    now: () => now,
    getContext: async (ref) =>
      ({ socialAccountId: ref.socialAccountId, workspaceId: ref.workspaceId }) as AdapterContext,
    getAdapter: (platformId) =>
      ({
        platform: platformId,
        ...(platformId === "youtube" ? { fetchComments } : { fetchConversations }),
      }) as unknown as SocialAdapter,
  };
}

async function storedComments() {
  const { data, error } = await admin
    .from("comments")
    .select("id, workspace_id, external_comment_id, parent_comment_id, direction, status, body")
    .eq("social_account_id", youtubeAccountId)
    .order("platform_created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return data;
}

beforeAll(async () => {
  const { url, secretKey } = localEnv();
  admin = createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const insert = async (platformId: string, externalAccountId: string, accountType: string) => {
    const { data, error } = await admin
      .from("social_accounts")
      .insert({
        workspace_id: GLOBEX_ID,
        platform: platformId,
        account_type: accountType,
        external_account_id: externalAccountId,
        display_name: `Integration sync ${platformId} ${seed}`,
        status: "active",
      })
      .select("id")
      .single();
    if (error) throw new Error(`Could not create the test account: ${error.message}`);
    return data.id;
  };
  youtubeAccountId = await insert("youtube", CHANNEL_ID, "channel");
  instagramAccountId = await insert("instagram", INSTAGRAM_ID, "business");
  brokenAccountId = await insert("youtube", BROKEN_ID, "channel");

  fetchComments.mockImplementation(async (ctx, cursor) => {
    if (ctx.socialAccountId === brokenAccountId) {
      throw new SocialApiError({ category: "quota", platform: "youtube", message: "quotaExceeded" });
    }
    return {
      items: platform.comments.filter((item) => !cursor.since || item.platformCreatedAt > cursor.since),
      nextCursor: null,
    };
  });
  fetchConversations.mockImplementation(async () => ({ items: [conversation], nextCursor: null }));
});

afterAll(async () => {
  if (!admin) return;
  await admin.from("webhook_events").delete().like("dedupe_key", `%${seed}%`);
  // Comments, conversations and messages go with the accounts.
  for (const id of [youtubeAccountId, instagramAccountId, brokenAccountId]) {
    if (id) await admin.from("social_accounts").delete().eq("id", id).eq("workspace_id", GLOBEX_ID);
  }
});

describe("runSyncEngagement", () => {
  const firstRun = new Date("2026-11-29T12:00:00.000Z");

  it("polls comments and conversations, and one failing account does not stop the others", async () => {
    const stats = await runSyncEngagement(jobContext(), deps(firstRun));

    expect(stats).toMatchObject({ accounts: 3, accountsFailed: 1, comments: 2, messages: 2, stoppedEarly: false });

    const comments = await storedComments();
    expect(comments.map((row) => row.external_comment_id)).toEqual([TOP, REPLY]);
    expect(comments.every((row) => row.workspace_id === GLOBEX_ID)).toBe(true);
    // The channel's own reply hangs under the comment it answers, which is now "replied".
    expect(comments[1]).toMatchObject({ direction: "outbound", parent_comment_id: comments[0]?.id, status: "read" });
    expect(comments[0]).toMatchObject({ direction: "inbound", status: "replied" });

    const { data: conversations } = await admin
      .from("conversations")
      .select("external_conversation_id, participant_name, unread_count, last_message_preview, reply_window_expires_at")
      .eq("social_account_id", instagramAccountId);
    expect(conversations).toEqual([
      {
        external_conversation_id: `t_integration_${seed}`,
        participant_name: "integration_person",
        unread_count: 2,
        last_message_preview: "Still there?",
        reply_window_expires_at: "2026-11-30T11:30:00+00:00",
      },
    ]);

    // Only a sync that worked is recorded as "last synced"; the failing account is tried again next time.
    const { data: accounts } = await admin
      .from("social_accounts")
      .select("id, last_synced_at")
      .in("id", [youtubeAccountId, instagramAccountId, brokenAccountId]);
    const syncedAt = new Map(accounts?.map((row) => [row.id, row.last_synced_at]));
    expect(Date.parse(syncedAt.get(youtubeAccountId) ?? "")).toBe(firstRun.getTime());
    expect(Date.parse(syncedAt.get(instagramAccountId) ?? "")).toBe(firstRun.getTime());
    expect(syncedAt.get(brokenAccountId)).toBeNull();
  });

  it("reads only what is new on the next run and stores nothing twice", async () => {
    fetchComments.mockClear();
    platform.comments.unshift(comment(LATER, "2026-11-29T12:02:00.000Z"));

    const stats = await runSyncEngagement(jobContext(), deps(new Date("2026-11-29T12:05:00.000Z")));

    expect(stats).toMatchObject({ comments: 1, messages: 0 });
    // The stored cursor: the newest comment already saved for the account.
    const call = fetchComments.mock.calls.find(([ctx]) => ctx.socialAccountId === youtubeAccountId);
    // Ten minutes before the newest stored comment: the overlap that catches late rows.
    expect(call?.[1].since?.toISOString()).toBe("2026-11-29T10:50:00.000Z");
    expect((await storedComments()).map((row) => row.external_comment_id)).toEqual([TOP, REPLY, LATER]);

    const { count } = await admin
      .from("messages")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", GLOBEX_ID)
      .in("external_message_id", [`m-${seed}-1`, `m-${seed}-2`]);
    expect(count).toBe(2);
  });

  it("keeps what the team did when the same comments are read again", async () => {
    await admin.from("comments").update({ status: "archived" }).eq("social_account_id", youtubeAccountId).eq("external_comment_id", LATER);
    // A platform that returns everything again, whatever the cursor says.
    fetchComments.mockImplementation(async () => ({ items: platform.comments, nextCursor: null }));

    const stats = await runSyncEngagement(jobContext(), { ...deps(new Date("2026-11-29T12:10:00.000Z")), accountIds: [youtubeAccountId] });

    expect(stats).toMatchObject({ accounts: 1, comments: 0 });
    const comments = await storedComments();
    expect(comments).toHaveLength(3);
    expect(comments.find((row) => row.external_comment_id === LATER)?.status).toBe("archived");
  });

  it("retries a stored webhook event that failed", async () => {
    const externalCommentId = `c-${seed}-from-webhook`;
    const { error } = await admin.from("webhook_events").insert({
      platform: "youtube",
      dedupe_key: `integration:${seed}:failed-event`,
      // Stored as failed by an earlier attempt, with the account it belongs to.
      status: "failed",
      error_message: "comments.insert (57014)",
      workspace_id: GLOBEX_ID,
      social_account_id: youtubeAccountId,
      payload: serialiseEvent({
        type: "comment",
        action: "created",
        externalAccountId: CHANNEL_ID,
        dedupeKey: `integration:${seed}:failed-event`,
        externalCommentId,
        occurredAt: new Date(),
        comment: comment(externalCommentId, new Date().toISOString(), { body: "Arrived by webhook" }),
      }),
    });
    if (error) throw new Error(error.message);

    const stats = await runSyncEngagement(jobContext(), { ...deps(new Date()), accountIds: [youtubeAccountId] });

    expect(stats).toMatchObject({ webhookEventsRetried: 1, webhookEventsProcessed: 1, webhookEventsFailed: 0 });
    const { data: event } = await admin
      .from("webhook_events")
      .select("status, error_message")
      .eq("dedupe_key", `integration:${seed}:failed-event`)
      .single();
    expect(event).toEqual({ status: "processed", error_message: null });
    const { data: stored } = await admin
      .from("comments")
      .select("body, workspace_id")
      .eq("social_account_id", youtubeAccountId)
      .eq("external_comment_id", externalCommentId);
    expect(stored).toEqual([{ body: "Arrived by webhook", workspace_id: GLOBEX_ID }]);
  });
});
