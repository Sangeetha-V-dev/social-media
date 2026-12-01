import { randomInt } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { getAnalyticsOverview, getPlatformComparison, listTopPosts } from "@/features/analytics/queries";
import { runSyncAnalytics, type SyncAnalyticsDeps } from "@/features/analytics/worker";
import type { AccountMetrics, AdapterContext, MetricValues, PostMetrics } from "@/lib/social/types";
import type { Database } from "@/types/database.types";

/**
 * The sync-analytics job and the analytics queries against the local Supabase stack.
 *
 * The job runs with the real database store and a fake adapter (no platform, not even the
 * mock server, is called). It is restricted to one account that this test creates in the
 * seeded workspace `globex`, so no other row of the shared database is touched. The secret
 * key of the local stack is used to set up and clean up the rows of this test only.
 */

const GLOBEX_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const GLOBEX_OWNER_ID = "b0000000-0000-4000-8000-000000000001";
const PASSWORD = "SocialFlow-Local-1!";
const seed = String(randomInt(100_000, 999_999));

const state = vi.hoisted(() => ({ ctx: null as unknown }));

// The queries normally get their context from the request cookies. Here it is a client
// signed in as a real seed user, so Row Level Security applies exactly as in the app.
vi.mock("@/lib/dal/workspace", () => ({
  requireWorkspacePermission: async () => state.ctx,
}));

type Db = SupabaseClient<Database>;

let admin: Db;
let accountId: string;
let postId: string;
let variantId: string;

const EMPTY: MetricValues = {
  impressions: null,
  views: null,
  reach: null,
  likes: null,
  commentsCount: null,
  shares: null,
  saves: null,
  clicks: null,
  followers: null,
};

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
  const { url, publishableKey } = localEnv();
  const db = createClient<Database>(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await db.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`Could not sign in ${email}: ${error.message}`);
  return db;
}

function jobContext() {
  const startedAt = Date.now();
  return { runId: crypto.randomUUID(), elapsedMs: () => Date.now() - startedAt };
}

/** A fake LinkedIn-like adapter: reports views and likes, never impressions or reach. */
function deps(now: Date, likes: number): SyncAnalyticsDeps {
  const today = now.toISOString().slice(0, 10);
  return {
    accountIds: [accountId],
    now: () => now,
    getContext: async (ref) => ({ socialAccountId: ref.socialAccountId, workspaceId: ref.workspaceId }) as AdapterContext,
    getAdapter: () =>
      ({
        capabilities: { analytics: { account: true, post: true } },
        fetchAccountMetrics: async (): Promise<AccountMetrics[]> => [
          { ...EMPTY, date: today, views: 400, likes, commentsCount: 4, followers: 1200, raw: { viewCount: 400 } },
        ],
        fetchPostMetrics: async (_ctx: AdapterContext, ids: string[]): Promise<PostMetrics[]> =>
          ids.map((externalPostId) => ({
            ...EMPTY,
            externalPostId,
            capturedAt: now,
            views: 300,
            likes,
            commentsCount: 3,
            raw: { viewCount: 300 },
          })),
      }) as unknown as ReturnType<NonNullable<SyncAnalyticsDeps["getAdapter"]>>,
  };
}

async function snapshots(scope: "account" | "post") {
  const { data, error } = await admin
    .from("analytics_snapshots")
    .select("workspace_id, scope, post_variant_id, snapshot_date, captured_at, impressions, views, likes, comments_count, followers, engagement_rate, raw_metrics")
    .eq("social_account_id", accountId)
    .eq("scope", scope)
    .order("snapshot_date", { ascending: true });
  if (error) throw new Error(error.message);
  return data;
}

// 10:00 UTC today; the second run is seven hours later on the same UTC day.
const firstRun = new Date(`${new Date().toISOString().slice(0, 10)}T10:00:00.000Z`);
const secondRun = new Date(firstRun.getTime() + 7 * 3_600_000);
const today = firstRun.toISOString().slice(0, 10);

beforeAll(async () => {
  const { url, secretKey } = localEnv();
  admin = createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const account = await admin
    .from("social_accounts")
    .insert({
      workspace_id: GLOBEX_ID,
      platform: "linkedin",
      account_type: "organization",
      external_account_id: `integration-analytics-${seed}`,
      display_name: `Integration analytics ${seed}`,
      status: "active",
    })
    .select("id")
    .single();
  if (account.error) throw new Error(`Could not create the test account: ${account.error.message}`);
  accountId = account.data.id;

  const publishedAt = new Date(firstRun.getTime() - 3 * 86_400_000).toISOString();
  const post = await admin
    .from("posts")
    .insert({
      workspace_id: GLOBEX_ID,
      author_id: GLOBEX_OWNER_ID,
      title: `Integration analytics post ${seed}`,
      content: "A post that only this test measures.",
      status: "published",
      published_at: publishedAt,
    })
    .select("id")
    .single();
  if (post.error) throw new Error(`Could not create the test post: ${post.error.message}`);
  postId = post.data.id;

  const variant = await admin
    .from("post_variants")
    .insert({
      workspace_id: GLOBEX_ID,
      post_id: postId,
      social_account_id: accountId,
      platform: "linkedin",
      status: "published",
      external_post_id: `integration-post-${seed}`,
      published_at: publishedAt,
    })
    .select("id")
    .single();
  if (variant.error) throw new Error(`Could not create the test variant: ${variant.error.message}`);
  variantId = variant.data.id;

  const owner = await signedIn("owner@globex.test");
  state.ctx = { supabase: owner, workspace: { id: GLOBEX_ID, slug: "globex", timezone: "UTC" }, role: "owner" };
});

afterAll(async () => {
  if (!admin) return;
  // Snapshots go with the account and the variant (on delete cascade).
  if (postId) await admin.from("posts").delete().eq("id", postId).eq("workspace_id", GLOBEX_ID);
  if (accountId) await admin.from("social_accounts").delete().eq("id", accountId).eq("workspace_id", GLOBEX_ID);
});

describe("sync-analytics job", () => {
  it("stores one snapshot per account and per post for the day", async () => {
    const stats = await runSyncAnalytics(jobContext(), deps(firstRun, 16));

    expect(stats).toMatchObject({ accountsSeen: 1, accountsSynced: 1, accountsFailed: 0, accountSnapshots: 1, postSnapshots: 1 });

    const accountRows = await snapshots("account");
    expect(accountRows).toHaveLength(1);
    expect(accountRows[0]).toMatchObject({
      workspace_id: GLOBEX_ID,
      snapshot_date: today,
      post_variant_id: null,
      // Not reported by the platform: stored as NULL, not 0.
      impressions: null,
      views: 400,
      likes: 16,
      comments_count: 4,
      followers: 1200,
      engagement_rate: 0.05,
      raw_metrics: { viewCount: 400, formula: "(likes + comments_count) / views" },
    });

    const postRows = await snapshots("post");
    expect(postRows).toHaveLength(1);
    expect(postRows[0]).toMatchObject({ post_variant_id: variantId, snapshot_date: today, views: 300, likes: 16 });
  });

  it("is idempotent: an immediate second run fetches nothing and adds nothing", async () => {
    const stats = await runSyncAnalytics(jobContext(), deps(firstRun, 999));

    expect(stats).toMatchObject({ accountsNotDue: 1, accountSnapshots: 0, postSnapshots: 0 });
    expect(await snapshots("account")).toHaveLength(1);
    expect((await snapshots("account"))[0]?.likes).toBe(16);
  });

  it("a later run on the same day updates the same rows instead of adding rows", async () => {
    const stats = await runSyncAnalytics(jobContext(), deps(secondRun, 36));

    expect(stats).toMatchObject({ accountsSynced: 1, accountSnapshots: 1, postSnapshots: 1 });

    const accountRows = await snapshots("account");
    expect(accountRows).toHaveLength(1);
    expect(accountRows[0]).toMatchObject({ snapshot_date: today, likes: 36, engagement_rate: 0.1 });
    expect(new Date(accountRows[0]!.captured_at).toISOString()).toBe(secondRun.toISOString());

    const postRows = await snapshots("post");
    expect(postRows).toHaveLength(1);
    expect(postRows[0]?.likes).toBe(36);
  });

  it("skips the account once it needs to be reconnected", async () => {
    await admin.from("social_accounts").update({ status: "needs_reauth" }).eq("id", accountId);
    try {
      const stats = await runSyncAnalytics(jobContext(), deps(new Date(secondRun.getTime() + 86_400_000), 77));
      expect(stats).toMatchObject({ accountsSeen: 1, accountsSkippedReauth: 1, accountSnapshots: 0 });
      expect(await snapshots("account")).toHaveLength(1);
    } finally {
      await admin.from("social_accounts").update({ status: "active" }).eq("id", accountId);
    }
  });
});

describe("analytics queries (member session, Row Level Security)", () => {
  const range = { from: today, to: today };

  it("sums the day in the database and keeps an unreported metric null", async () => {
    const overview = await getAnalyticsOverview("globex", range, [accountId]);

    expect(overview.points).toHaveLength(1);
    expect(overview.points[0]).toMatchObject({ date: today, accountsReporting: 1, engagementRate: 0.1 });
    expect(overview.points[0]?.metrics).toMatchObject({ impressions: null, reach: null, views: 400, likes: 36, followers: 1200 });
  });

  it("compares platforms from the same stored rows", async () => {
    const platforms = await getPlatformComparison("globex", range, [accountId]);

    expect(platforms).toHaveLength(1);
    expect(platforms[0]).toMatchObject({ platform: "linkedin", accountCount: 1, daysReporting: 1, interactions: 40 });
    expect(platforms[0]?.totals.impressions).toBeNull();
  });

  it("lists the post with its newest snapshot", async () => {
    const wide = { from: new Date(firstRun.getTime() - 5 * 86_400_000).toISOString().slice(0, 10), to: today };
    const top = await listTopPosts("globex", wide, [accountId]);

    expect(top.posts).toHaveLength(1);
    expect(top.posts[0]).toMatchObject({
      variantId,
      postId,
      platform: "linkedin",
      label: `Integration analytics post ${seed}`,
      snapshotDate: today,
      interactions: 39,
    });
    expect(top.posts[0]?.metrics).toMatchObject({ impressions: null, views: 300, likes: 36, comments_count: 3 });
    expect(top.unmeasuredCount).toBe(0);
  });

  it("shows nothing of this workspace to a member of another workspace", async () => {
    const outsider = await signedIn("owner@acme.test");
    const previous = state.ctx;
    // Even when the other workspace's id is asked for directly.
    state.ctx = { supabase: outsider, workspace: { id: GLOBEX_ID, slug: "globex", timezone: "UTC" }, role: "owner" };
    try {
      expect((await getAnalyticsOverview("globex", range, [accountId])).points).toEqual([]);
      const wide = { from: new Date(firstRun.getTime() - 5 * 86_400_000).toISOString().slice(0, 10), to: today };
      const top = await listTopPosts("globex", wide, [accountId]);
      expect(top.posts).toEqual([]);
      expect(top.unmeasuredCount).toBe(0);
    } finally {
      state.ctx = previous;
    }
  });
});
