import { randomInt } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { assignCommentAction, setCommentStatusAction } from "@/features/comments/actions";
import { countNewComments, getCommentThread, listCommentAccounts, listComments } from "@/features/comments/queries";
import {
  assignConversationAction,
  markConversationReadAction,
  setConversationStatusAction,
} from "@/features/inbox/actions";
import { countUnread, getConversation, listConversations } from "@/features/inbox/queries";
import type { Role } from "@/lib/dal/permissions";
import type { Database } from "@/types/database.types";

/**
 * The comment and inbox queries, and the actions that write with the user's own session,
 * against the local Supabase stack: real columns, real filters, real Row Level Security.
 *
 * The data access layer normally reads the session from the request cookies. Here it is
 * replaced by a client signed in as a real seed user, so RLS applies exactly as in the app.
 * Rows are created on one account that only this run uses, in the seeded workspace `globex`.
 */

const GLOBEX_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const GLOBEX_EDITOR_ID = "b0000000-0000-4000-8000-000000000003";
const PASSWORD = "SocialFlow-Local-1!";
const seed = String(randomInt(100_000, 999_999));
const POST_A = `post-a-${seed}`;
const POST_B = `post-b-${seed}`;
const TOTAL_ON_POST_B = 28;

const state = vi.hoisted(() => ({ ctx: null as unknown }));

vi.mock("@/lib/dal/workspace", () => ({
  requireWorkspacePermission: async () => state.ctx,
  authorizeAction: async () => ({ ok: true, ctx: state.ctx }),
}));
// Server Actions refresh the page; there is no request here.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
// Keeps the shared database free of notification rows from this test.
vi.mock("@/lib/notifications/notify", () => ({ notify: vi.fn(async () => ({ ok: true, recipients: 0 })) }));

type Db = SupabaseClient<Database>;

let admin: Db;
let accountId: string;
let rootId: string;
let replyId: string;
let conversationId: string;
const sessions = new Map<string, Db>();

function localEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!url || !publishableKey || !secretKey) throw new Error("The local Supabase environment is not set.");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Refusing to run against a Supabase URL that is not local.");
  }
  return { url, publishableKey, secretKey };
}

async function signedIn(email: string): Promise<Db> {
  const cached = sessions.get(email);
  if (cached) return cached;
  const { url, publishableKey } = localEnv();
  const db = createClient<Database>(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.auth.signInWithPassword({ email, password: PASSWORD });
  if (error || !data.user) throw new Error(`Could not sign in ${email}: ${error?.message}`);
  sessions.set(email, db);
  return db;
}

/** Makes the mocked data access layer answer as this member of globex. */
async function actAs(email: string, role: Role, workspaceId = GLOBEX_ID) {
  const supabase = await signedIn(email);
  const { data } = await supabase.auth.getUser();
  state.ctx = {
    supabase,
    role,
    user: { id: data.user?.id ?? "", email, aal: "aal1" },
    workspace: { id: workspaceId, slug: "globex", name: "Globex", timezone: "UTC" },
  };
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

beforeAll(async () => {
  const { url, secretKey } = localEnv();
  admin = createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const account = await admin
    .from("social_accounts")
    .insert({
      workspace_id: GLOBEX_ID,
      platform: "linkedin",
      account_type: "organization",
      external_account_id: `integration-queries-${seed}`,
      display_name: `Integration queries ${seed}`,
      username: `queries-${seed}`,
      status: "active",
    })
    .select("id")
    .single();
  if (account.error) throw new Error(`Could not create the test account: ${account.error.message}`);
  accountId = account.data.id;

  const base = { workspace_id: GLOBEX_ID, social_account_id: accountId, platform: "linkedin" };
  const root = await admin
    .from("comments")
    .insert({
      ...base,
      external_comment_id: `root-${seed}`,
      external_post_id: POST_A,
      direction: "inbound",
      author_name: "Pat <b>Example</b>",
      author_avatar_url: "javascript:alert(1)",
      body: `Root comment ${seed}`,
      status: "new",
      platform_created_at: minutesAgo(1),
    })
    .select("id")
    .single();
  if (root.error) throw new Error(root.error.message);
  rootId = root.data.id;

  const reply = await admin
    .from("comments")
    .insert({
      ...base,
      external_comment_id: `reply-${seed}`,
      external_post_id: POST_A,
      parent_comment_id: rootId,
      external_parent_id: `root-${seed}`,
      direction: "outbound",
      author_name: "The account",
      body: `Our answer ${seed}`,
      status: "read",
      platform_created_at: minutesAgo(0.5),
    })
    .select("id")
    .single();
  if (reply.error) throw new Error(reply.error.message);
  replyId = reply.data.id;

  // Enough comments on a second post to need a second page; one is archived, one deleted.
  const many = Array.from({ length: TOTAL_ON_POST_B }, (_, index) => ({
    ...base,
    external_comment_id: `b-${seed}-${String(index).padStart(2, "0")}`,
    external_post_id: POST_B,
    direction: "inbound",
    author_name: `Person ${index}`,
    body: `Comment ${index} ${seed}`,
    status: index === 0 ? "archived" : index === 1 ? "deleted" : "read",
    sentiment: index === 2 ? "negative" : null,
    platform_created_at: minutesAgo(10 + index),
  }));
  const inserted = await admin.from("comments").insert(many);
  if (inserted.error) throw new Error(inserted.error.message);

  const conversation = await admin
    .from("conversations")
    .insert({
      workspace_id: GLOBEX_ID,
      social_account_id: accountId,
      platform: "linkedin",
      external_conversation_id: `conversation-${seed}`,
      participant_external_id: `person-${seed}`,
      participant_name: "Sam Sender",
      status: "open",
      unread_count: 3,
      last_message_at: minutesAgo(2),
      last_message_preview: `Latest ${seed}`,
      last_inbound_at: minutesAgo(2),
    })
    .select("id")
    .single();
  if (conversation.error) throw new Error(conversation.error.message);
  conversationId = conversation.data.id;

  const messages = await admin.from("messages").insert([
    {
      workspace_id: GLOBEX_ID,
      conversation_id: conversationId,
      external_message_id: `m1-${seed}`,
      direction: "inbound",
      sender_type: "contact",
      message_type: "image",
      body: null,
      attachments: [
        { type: "image", url: "https://cdn.example.com/a.jpg" },
        { type: "file", url: "javascript:alert(1)" },
      ],
      status: "received",
      platform_created_at: minutesAgo(5),
    },
    {
      workspace_id: GLOBEX_ID,
      conversation_id: conversationId,
      external_message_id: `m2-${seed}`,
      direction: "inbound",
      sender_type: "contact",
      message_type: "text",
      body: `Latest ${seed}`,
      // A bulk insert sends every column for every row: the default has to be spelled out.
      attachments: [],
      status: "received",
      platform_created_at: minutesAgo(2),
    },
  ]);
  if (messages.error) throw new Error(messages.error.message);
});

afterAll(async () => {
  if (!admin) return;
  // Comments, conversations and messages go with the account.
  if (accountId) await admin.from("social_accounts").delete().eq("id", accountId).eq("workspace_id", GLOBEX_ID);
});

describe("comment queries", () => {
  it("lists inbound comments of the account, grouped by post, newest first, with a cursor", async () => {
    await actAs("viewer@globex.test", "viewer");

    const first = await listComments("globex", { accountId });

    // 1 on post A + 26 open ones on post B = 27: a full page of 25, and 2 more.
    expect(first.count).toBe(25);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(first.groups.map((group) => group.post.externalPostId)).toEqual([POST_A, POST_B]);
    expect(first.groups[0]?.comments.map((comment) => comment.id)).toEqual([rootId]);
    // The account's own reply is part of the thread, not of the list.
    expect(first.groups.flatMap((group) => group.comments).some((comment) => comment.id === replyId)).toBe(false);
    expect(first.groups[0]?.account).toMatchObject({ id: accountId, platform: "linkedin", username: `queries-${seed}` });
    // Not published from the app: there is no post text to show, and none is made up.
    expect(first.groups[0]?.post).toEqual({ externalPostId: POST_A, postVariantId: null, excerpt: null, url: null });

    const root = first.groups[0]?.comments[0];
    // Untrusted values arrive untouched as text; a non-http avatar address is dropped.
    expect(root).toMatchObject({ authorName: "Pat <b>Example</b>", authorAvatarUrl: null, status: "new", sentiment: null });

    const second = await listComments("globex", { accountId }, first.nextCursor);
    expect(second.count).toBe(2);
    expect(second.nextCursor).toBeNull();
    // The pages do not overlap, and the second holds the two oldest comments.
    const firstIds = new Set(first.groups.flatMap((group) => group.comments).map((comment) => comment.id));
    const secondPage = second.groups.flatMap((group) => group.comments);
    expect(secondPage.some((comment) => firstIds.has(comment.id))).toBe(false);
    expect(secondPage.map((comment) => comment.body)).toEqual([`Comment 26 ${seed}`, `Comment 27 ${seed}`]);

    // A damaged cursor starts from the top instead of failing.
    expect((await listComments("globex", { accountId }, "%%%")).count).toBe(25);
  });

  it("filters by status and sentiment, and never lists deleted comments", async () => {
    await actAs("viewer@globex.test", "viewer");

    const fresh = await listComments("globex", { accountId, status: "new" });
    expect(fresh.groups.flatMap((group) => group.comments).map((comment) => comment.id)).toEqual([rootId]);

    const archived = await listComments("globex", { accountId, status: "archived" });
    expect(archived.groups.flatMap((group) => group.comments).map((comment) => comment.body)).toEqual([`Comment 0 ${seed}`]);

    const negative = await listComments("globex", { accountId, sentiment: "negative" });
    expect(negative.groups.flatMap((group) => group.comments).map((comment) => comment.sentiment)).toEqual(["negative"]);

    const unlabelled = await listComments("globex", { accountId, sentiment: "unlabelled" });
    expect(unlabelled.groups.flatMap((group) => group.comments).every((comment) => comment.sentiment === null)).toBe(true);

    for (const status of ["active", "new", "read", "replied", "archived"] as const) {
      const list = await listComments("globex", { accountId, status });
      expect(list.groups.flatMap((group) => group.comments).some((comment) => comment.body === `Comment 1 ${seed}`)).toBe(false);
    }

    // Invalid filters are ignored rather than trusted.
    const ignored = await listComments("globex", { accountId: "not-a-uuid" } as never);
    expect(ignored.count).toBeGreaterThan(0);
  });

  it("returns a thread from its root or from a reply, with what the account can do", async () => {
    await actAs("viewer@globex.test", "viewer");

    for (const id of [rootId, replyId]) {
      const thread = await getCommentThread("globex", id);
      expect(thread?.selectedId).toBe(id);
      expect(thread?.root.id).toBe(rootId);
      expect(thread?.replies.map((reply) => reply.id)).toEqual([replyId]);
      expect(thread?.replies[0]).toMatchObject({ direction: "outbound", parentCommentId: rootId });
      // LinkedIn: reply and delete exist, hide does not, and the reason is given.
      expect(thread?.capabilities.reply.allowed).toBe(true);
      expect(thread?.capabilities.delete.allowed).toBe(true);
      expect(thread?.capabilities.hide).toEqual({
        allowed: false,
        reason: "LinkedIn has no way to hide a comment through its API. You can delete the comment instead.",
      });
    }

    expect(await getCommentThread("globex", "not-a-uuid")).toBeNull();
    expect(await getCommentThread("globex", crypto.randomUUID())).toBeNull();
  });

  it("counts new comments and lists the accounts for the filter", async () => {
    await actAs("viewer@globex.test", "viewer");

    expect(await countNewComments("globex")).toBeGreaterThanOrEqual(1);
    const accounts = await listCommentAccounts("globex");
    expect(accounts.find((account) => account.id === accountId)).toMatchObject({ platform: "linkedin" });
  });

  it("shows nothing to a member of another workspace, even with this workspace's id", async () => {
    // What a missing membership check would look like: RLS still answers with nothing.
    await actAs("owner@acme.test", "owner", GLOBEX_ID);

    expect((await listComments("globex", { accountId })).count).toBe(0);
    expect(await getCommentThread("globex", rootId)).toBeNull();
    expect(await countNewComments("globex")).toBe(0);
    expect((await listConversations("globex")).items).toEqual([]);
    expect(await getConversation("globex", conversationId)).toBeNull();
    expect(await countUnread("globex")).toBe(0);
  });
});

describe("inbox queries", () => {
  it("lists open conversations and reads one with its messages, oldest first", async () => {
    await actAs("viewer@globex.test", "viewer");

    const list = await listConversations("globex", { accountId });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      id: conversationId,
      platform: "linkedin",
      participantName: "Sam Sender",
      status: "open",
      unreadCount: 3,
      lastMessagePreview: `Latest ${seed}`,
    });
    expect((await listConversations("globex", { accountId, status: "closed" })).items).toEqual([]);

    const conversation = await getConversation("globex", conversationId);
    expect(conversation?.messages.map((message) => message.body)).toEqual([null, `Latest ${seed}`]);
    expect(conversation?.messages[0]).toMatchObject({ direction: "inbound", senderType: "contact", messageType: "image" });
    // Attachments are links at most, and only to http(s) addresses.
    expect(conversation?.messages[0]?.attachments).toEqual([
      { type: "image", url: "https://cdn.example.com/a.jpg" },
      { type: "file", url: null },
    ]);
    expect(conversation?.hasOlderMessages).toBe(false);
    // LinkedIn has no messaging for this app: the reply box is disabled with a reason.
    expect(conversation?.send.allowed).toBe(false);
    expect(conversation?.send.reason).toContain("LinkedIn");
    expect(conversation?.textLimit).toBeNull();

    expect(await countUnread("globex")).toBeGreaterThanOrEqual(1);
    expect(await getConversation("globex", "not-a-uuid")).toBeNull();
  });
});

describe("actions that write with the member's own session", () => {
  const input = { workspaceSlug: "globex" };

  it("lets an editor change status and assignment of a comment", async () => {
    await actAs("editor@globex.test", "editor");

    expect(await setCommentStatusAction({ ...input, commentIds: [rootId], status: "read" })).toEqual({ ok: true, data: undefined });
    expect(await assignCommentAction({ ...input, commentId: rootId, assigneeId: GLOBEX_EDITOR_ID })).toEqual({
      ok: true,
      data: undefined,
    });

    const { data } = await admin.from("comments").select("status, assigned_to").eq("id", rootId).single();
    expect(data).toEqual({ status: "read", assigned_to: GLOBEX_EDITOR_ID });

    // A member of another workspace cannot be given the comment.
    const outsider = await assignCommentAction({ ...input, commentId: rootId, assigneeId: "a0000000-0000-4000-8000-000000000001" });
    expect(outsider).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
  });

  it("never brings a deleted comment back", async () => {
    await actAs("editor@globex.test", "editor");
    const { data: deleted } = await admin
      .from("comments")
      .select("id")
      .eq("social_account_id", accountId)
      .eq("external_comment_id", `b-${seed}-01`)
      .single();

    expect(await setCommentStatusAction({ ...input, commentIds: [deleted?.id ?? ""], status: "read" })).toEqual({
      ok: true,
      data: undefined,
    });

    const { data } = await admin.from("comments").select("status").eq("id", deleted?.id ?? "").single();
    expect(data?.status).toBe("deleted");
  });

  it("lets an editor mark a conversation read, close it and assign it", async () => {
    await actAs("editor@globex.test", "editor");

    expect(await markConversationReadAction({ ...input, conversationId })).toEqual({ ok: true, data: undefined });
    expect(await setConversationStatusAction({ ...input, conversationId, status: "pending" })).toEqual({ ok: true, data: undefined });
    expect(await assignConversationAction({ ...input, conversationId, assigneeId: GLOBEX_EDITOR_ID })).toEqual({
      ok: true,
      data: undefined,
    });

    const { data } = await admin
      .from("conversations")
      .select("unread_count, status, assigned_to")
      .eq("id", conversationId)
      .single();
    expect(data).toEqual({ unread_count: 0, status: "pending", assigned_to: GLOBEX_EDITOR_ID });
  });

  it("the database refuses the same writes from a viewer's session, whatever the code asked for", async () => {
    const viewer = await signedIn("viewer@globex.test");

    const comment = await viewer.from("comments").update({ status: "archived" }).eq("id", rootId).select("id");
    const conversation = await viewer.from("conversations").update({ status: "spam" }).eq("id", conversationId).select("id");
    // Columns that only the server may write are refused for every user session.
    const editor = await signedIn("editor@globex.test");
    const hidden = await editor.from("comments").update({ is_hidden: true }).eq("id", rootId).select("id");
    const forged = await editor.from("messages").insert({
      workspace_id: GLOBEX_ID,
      conversation_id: conversationId,
      direction: "outbound",
      sender_type: "member",
      status: "sent",
      body: "forged",
    });

    expect(comment.data ?? []).toEqual([]);
    expect(conversation.data ?? []).toEqual([]);
    expect(hidden.error).not.toBeNull();
    expect(forged.error).not.toBeNull();

    const { data } = await admin.from("comments").select("status, is_hidden").eq("id", rootId).single();
    expect(data).toEqual({ status: "read", is_hidden: false });
  });
});
