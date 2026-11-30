import { randomInt, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createPublisherStore,
  runPublishDuePosts,
  type PublisherStore,
  type PublishJob,
  type PublishRunOptions,
} from "@/features/scheduler/worker";
import { getAdapterContext, storeCredentials } from "@/lib/social/oauth/tokens";
import { runPublishStep } from "@/lib/social/publish-outcome";
import { getAdapter } from "@/lib/social/registry";
import { Secret } from "@/lib/social/types";
import type { Database } from "@/types/database.types";

import { MOCK_PLATFORM_URL } from "../helpers/mock-platform/env.mjs";
import { ensureMockPlatform } from "../helpers/mock-platform/server.mjs";

/**
 * The publisher against the local Supabase stack (real claim / complete / fail functions) and
 * the mock platform server (real Facebook adapter). Nothing here can reach a real platform.
 *
 * Every test creates its own Facebook account with stored (encrypted) credentials whose fake
 * token carries the mock scenario, and its own post, variant and job in the seeded workspace
 * `acme`. Everything is removed afterwards.
 *
 * The database is shared with other suites, so the store used here hands back at once any
 * claimed job that does not belong to this file and never runs the missed-window sweep.
 */

const ACME_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const OWNER_ID = "a0000000-0000-4000-8000-000000000001";
const ADMIN_ID = "a0000000-0000-4000-8000-000000000002";
const MINUTE = 60_000;

const seed = String(randomInt(100_000, 999_999));

let admin: SupabaseClient<Database>;
let mock: { close: () => Promise<void> };
const accountIds: string[] = [];
const postIds: string[] = [];
let accountSequence = 0;

type Fixture = { accountId: string; externalAccountId: string; postId: string; variantId: string; jobId: string; text: string };

/** The real store, limited to the jobs of this file. */
function scopedStore(): PublisherStore {
  const real = createPublisherStore(admin);
  return {
    ...real,
    failMissedJobs: async () => [],
    async claimDueJobs(batchSize, workerId, lockSeconds) {
      const claimed = await real.claimDueJobs(batchSize, workerId, lockSeconds);
      const mine: PublishJob[] = claimed.filter((job) => accountIds.includes(job.social_account_id));
      const foreign = claimed.filter((job) => !accountIds.includes(job.social_account_id)).map((job) => job.id);
      if (foreign.length > 0) await real.releaseJobs(foreign, workerId);
      return mine;
    },
  };
}

function runWorker(options: PublishRunOptions = {}) {
  const startedAt = Date.now();
  return runPublishDuePosts(
    { runId: randomUUID(), elapsedMs: () => Date.now() - startedAt },
    { ...options, deps: { store: scopedStore(), ...options.deps } },
  );
}

async function createFixture(scenario: string, options: { tokenExpired?: boolean; schedule?: boolean } = {}): Promise<Fixture> {
  accountSequence += 1;
  const externalAccountId = `1000${seed}${String(accountSequence).padStart(2, "0")}`;
  const text = `Integration post ${seed}-${accountSequence} ${scenario}`;

  const account = await admin
    .from("social_accounts")
    .insert({
      workspace_id: ACME_ID,
      platform: "facebook",
      account_type: "page",
      external_account_id: externalAccountId,
      display_name: `Publisher test page ${seed}-${accountSequence}`,
      status: "active",
      granted_scopes: ["pages_manage_posts", "pages_read_engagement"],
    })
    .select("id")
    .single();
  if (account.error) throw new Error(`Could not create the test account: ${account.error.message}`);
  const accountId = account.data.id;
  accountIds.push(accountId);

  await storeCredentials({
    socialAccountId: accountId,
    workspaceId: ACME_ID,
    tokens: {
      accessToken: new Secret(`mock-facebook-page.${scenario}.${seed}.0`),
      refreshToken: null,
      tokenType: "page",
      accessTokenExpiresAt: options.tokenExpired ? new Date(Date.now() - MINUTE) : null,
      refreshTokenExpiresAt: null,
      scopes: ["pages_manage_posts", "pages_read_engagement"],
      obtainedAt: new Date(Date.now() - 60 * MINUTE),
    },
  });

  const now = new Date().toISOString();
  const post = await admin
    .from("posts")
    .insert({ workspace_id: ACME_ID, author_id: OWNER_ID, title: `Publisher test ${seed}-${accountSequence}`, content: text, status: "scheduled", scheduled_at: now, timezone: "UTC" })
    .select("id")
    .single();
  if (post.error) throw new Error(`Could not create the test post: ${post.error.message}`);
  postIds.push(post.data.id);

  const variant = await admin
    .from("post_variants")
    .insert({ workspace_id: ACME_ID, post_id: post.data.id, social_account_id: accountId, platform: "facebook", status: "scheduled" })
    .select("id")
    .single();
  if (variant.error) throw new Error(`Could not create the test variant: ${variant.error.message}`);

  let jobId = "";
  if (options.schedule !== false) {
    const job = await admin
      .from("scheduled_posts")
      .insert({
        workspace_id: ACME_ID,
        post_id: post.data.id,
        post_variant_id: variant.data.id,
        social_account_id: accountId,
        scheduled_at: now,
        next_attempt_at: now,
        timezone: "UTC",
      })
      .select("id")
      .single();
    if (job.error) throw new Error(`Could not create the test job: ${job.error.message}`);
    jobId = job.data.id;
  }

  return { accountId, externalAccountId, postId: post.data.id, variantId: variant.data.id, jobId, text };
}

async function readJob(jobId: string) {
  const { data, error } = await admin
    .from("scheduled_posts")
    .select("status, attempt_count, next_attempt_at, last_error_category, locked_by, platform_state")
    .eq("id", jobId)
    .single();
  if (error) throw new Error(error.message);
  return data;
}

async function readVariant(variantId: string) {
  const { data, error } = await admin
    .from("post_variants")
    .select("status, external_post_id, external_post_url, error_code")
    .eq("id", variantId)
    .single();
  if (error) throw new Error(error.message);
  return data;
}

async function readAttempts(jobId: string) {
  const { data, error } = await admin
    .from("publishing_attempts")
    .select("attempt_number, status, trigger, error_category, http_status, finished_at, duration_ms, request_summary, response_summary, error_message, external_post_id")
    .eq("scheduled_post_id", jobId)
    .order("attempt_number", { ascending: true });
  if (error) throw new Error(error.message);
  return data;
}

async function readNotifications(entityId: string, type: string) {
  const { data, error } = await admin.from("notifications").select("user_id, type, dedupe_key, action_url").eq("entity_id", entityId).eq("type", type);
  if (error) throw new Error(error.message);
  return data;
}

/** Posts the mock platform "created" for one fake account of this run. */
async function mockPosts(externalAccountId: string): Promise<Array<{ externalPostId: string; text: string }>> {
  const response = await fetch(`${MOCK_PLATFORM_URL}/__posts?seed=${seed}`);
  const body = (await response.json()) as { posts: Array<{ accountId: string; externalPostId: string; text: string }> };
  return body.posts.filter((post) => post.accountId === externalAccountId);
}

async function makeDue(jobId: string) {
  const { error } = await admin.from("scheduled_posts").update({ next_attempt_at: new Date(Date.now() - 1000).toISOString() }).eq("id", jobId);
  if (error) throw new Error(error.message);
}

beforeAll(async () => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secretKey) throw new Error("The local Supabase stack did not report its URL and secret key.");
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) {
    throw new Error("Integration tests run against the local Supabase stack only.");
  }
  admin = createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
  mock = await ensureMockPlatform();

  const health = (await (await fetch(`${MOCK_PLATFORM_URL}/__health`)).json()) as { publish?: boolean };
  if (!health.publish) throw new Error("A mock platform server without the publish routes is running on its port. Stop it and run again.");
});

afterAll(async () => {
  const entityIds = [...postIds, ...accountIds];
  if (entityIds.length > 0) {
    await admin.from("notifications").delete().in("entity_id", entityIds);
    await admin.from("activity_logs").delete().in("entity_id", entityIds);
  }
  // Variants, jobs and attempts go with the post; credentials go with the account.
  if (postIds.length > 0) await admin.from("posts").delete().in("id", postIds).eq("workspace_id", ACME_ID);
  if (accountIds.length > 0) await admin.from("social_accounts").delete().in("id", accountIds).eq("workspace_id", ACME_ID);
  await fetch(`${MOCK_PLATFORM_URL}/__reset?seed=${seed}`, { method: "POST" }).catch(() => undefined);
  await mock?.close();
});

describe("publisher (local Supabase + mock platform)", () => {
  it("publishes a due post exactly once when the worker is invoked 10 times at the same moment", async () => {
    const fixture = await createFixture("single");

    const runs = await Promise.all(Array.from({ length: 10 }, () => runWorker()));

    expect(runs.reduce((sum, stats) => sum + Number(stats.published), 0)).toBe(1);
    expect(runs.reduce((sum, stats) => sum + Number(stats.errors), 0)).toBe(0);
    const posts = await mockPosts(fixture.externalAccountId);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.text).toBe(fixture.text);

    expect(await readJob(fixture.jobId)).toMatchObject({ status: "completed", attempt_count: 1, locked_by: null });
    expect(await readVariant(fixture.variantId)).toMatchObject({ status: "published", external_post_id: posts[0]?.externalPostId });
    const attempts = await readAttempts(fixture.jobId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ attempt_number: 1, status: "succeeded", trigger: "cron", external_post_id: posts[0]?.externalPostId });
    expect(attempts[0]?.finished_at).not.toBeNull();

    const { data: post } = await admin.from("posts").select("status, published_at").eq("id", fixture.postId).single();
    expect(post?.status).toBe("published");
    expect(post?.published_at).not.toBeNull();

    // Ten more runs change nothing.
    await Promise.all(Array.from({ length: 10 }, () => runWorker()));
    expect(await mockPosts(fixture.externalAccountId)).toHaveLength(1);
    expect(await readAttempts(fixture.jobId)).toHaveLength(1);

    const { data: audit } = await admin.from("activity_logs").select("action, actor_type").eq("entity_id", fixture.postId).eq("action", "post.published");
    expect(audit).toHaveLength(1);
    expect(audit?.[0]?.actor_type).toBe("system");
  });

  it("retries a platform that answers 500 with growing delays, then fails with one notification per person", async () => {
    const fixture = await createFixture("publish_server_error");

    const delays: number[] = [];
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const before = Date.now();
      const stats = await runWorker();
      expect(stats).toMatchObject({ retried: 1, failed: 0 });
      const job = await readJob(fixture.jobId);
      expect(job).toMatchObject({ status: "retry_wait", attempt_count: attempt, last_error_category: "platform" });
      delays.push((Date.parse(job.next_attempt_at) - before) / MINUTE);
      expect(await readVariant(fixture.variantId)).toMatchObject({ status: "scheduled", error_code: "platform" });

      // Not due yet: a run in between does not touch the job.
      expect(await runWorker()).toMatchObject({ claimed: 0 });
      await makeDue(fixture.jobId);
    }
    // 1, 5, 15 and 60 minutes, each with up to 20% jitter.
    const expected = [1, 5, 15, 60];
    delays.forEach((delay, index) => {
      const base = expected[index] ?? 0;
      expect(delay).toBeGreaterThanOrEqual(base * 0.79);
      expect(delay).toBeLessThanOrEqual(base * 1.21 + 0.1);
    });
    expect([...delays].sort((a, b) => a - b)).toEqual(delays);
    expect(await readNotifications(fixture.postId, "post.failed")).toHaveLength(0);

    expect(await runWorker()).toMatchObject({ failed: 1, retried: 0 });
    expect(await readJob(fixture.jobId)).toMatchObject({ status: "failed", attempt_count: 5, last_error_category: "platform" });
    expect(await readVariant(fixture.variantId)).toMatchObject({ status: "failed", external_post_id: null });
    const attempts = await readAttempts(fixture.jobId);
    expect(attempts.map((row) => row.status)).toEqual(["failed_retryable", "failed_retryable", "failed_retryable", "failed_retryable", "failed_permanent"]);
    for (const row of attempts) {
      expect(row).toMatchObject({ error_category: "platform", http_status: 500 });
      expect(row.duration_ms).not.toBeNull();
    }
    // Nothing that was stored contains the token.
    expect(JSON.stringify(attempts)).not.toContain("mock-facebook-page");
    expect(await mockPosts(fixture.externalAccountId)).toHaveLength(0);

    // Failed is final: later runs neither retry nor notify again.
    await makeDue(fixture.jobId);
    expect(await runWorker()).toMatchObject({ claimed: 0 });
    const notifications = await readNotifications(fixture.postId, "post.failed");
    expect(new Set(notifications.map((row) => row.user_id))).toEqual(new Set([OWNER_ID, ADMIN_ID]));
    expect(notifications).toHaveLength(2);
    for (const row of notifications) {
      expect(row.dedupe_key).toBe(`post.failed:${fixture.jobId}`);
      expect(row.action_url).toBe(`/w/acme/posts/${fixture.postId}`);
    }
  });

  it("stops without a retry when the platform rejects the token, and the account needs a reconnect", async () => {
    const fixture = await createFixture("publish_auth");

    expect(await runWorker()).toMatchObject({ failed: 1, retried: 0 });
    expect(await readJob(fixture.jobId)).toMatchObject({ status: "failed", attempt_count: 1, last_error_category: "auth" });
    expect(await readVariant(fixture.variantId)).toMatchObject({ status: "failed", error_code: "auth" });
    const { data: account } = await admin.from("social_accounts").select("status").eq("id", fixture.accountId).single();
    expect(account?.status).toBe("needs_reauth");
    expect((await readAttempts(fixture.jobId)).map((row) => [row.status, row.error_category])).toEqual([["failed_permanent", "auth"]]);

    const reconnect = await readNotifications(fixture.accountId, "account.needs_reauth");
    expect(new Set(reconnect.map((row) => row.user_id))).toEqual(new Set([OWNER_ID, ADMIN_ID]));
    expect(reconnect[0]?.action_url).toBe("/w/acme/accounts");

    await makeDue(fixture.jobId);
    expect(await runWorker()).toMatchObject({ claimed: 0 });
    expect(await readAttempts(fixture.jobId)).toHaveLength(1);
    expect(await readNotifications(fixture.accountId, "account.needs_reauth")).toHaveLength(reconnect.length);
  });

  it("does not call the platform with an expired token that cannot be refreshed", async () => {
    const fixture = await createFixture("single", { tokenExpired: true });

    expect(await runWorker()).toMatchObject({ failed: 1, retried: 0, published: 0 });
    expect(await readJob(fixture.jobId)).toMatchObject({ status: "failed", last_error_category: "auth" });
    const { data: account } = await admin.from("social_accounts").select("status").eq("id", fixture.accountId).single();
    expect(account?.status).toBe("needs_reauth");
    expect(await mockPosts(fixture.externalAccountId)).toHaveLength(0);
    const attempts = await readAttempts(fixture.jobId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ status: "failed_permanent", error_category: "auth", request_summary: { step: "prepare" } });
  });

  it("a timeout after the request was sent ends in needs_verification, never in a second request", async () => {
    // The mock accepts the request, does not create the post and drops the connection.
    const fixture = await createFixture("publish_timeout_lost");

    expect(await runWorker()).toMatchObject({ needsVerification: 1, retried: 0, published: 0, failed: 0 });
    expect(await readJob(fixture.jobId)).toMatchObject({ status: "needs_verification", attempt_count: 1 });
    expect(await readVariant(fixture.variantId)).toMatchObject({ status: "needs_verification", external_post_id: null });
    expect((await readAttempts(fixture.jobId)).map((row) => row.status)).toEqual(["unknown", "unknown"]);
    const notifications = await readNotifications(fixture.postId, "post.needs_verification");
    expect(notifications.length).toBeGreaterThanOrEqual(1);
    expect(notifications[0]?.dedupe_key).toBe(`post.needs_verification:${fixture.jobId}`);

    await makeDue(fixture.jobId);
    expect(await runWorker()).toMatchObject({ claimed: 0 });
    expect(await readAttempts(fixture.jobId)).toHaveLength(2);
  });

  it("a timeout after the platform created the post is recognised: recorded as published, one post", async () => {
    // The mock creates the post, then drops the connection without answering.
    const fixture = await createFixture("publish_timeout");

    expect(await runWorker()).toMatchObject({ published: 1, needsVerification: 0 });
    const posts = await mockPosts(fixture.externalAccountId);
    expect(posts).toHaveLength(1);
    expect(await readJob(fixture.jobId)).toMatchObject({ status: "completed" });
    expect(await readVariant(fixture.variantId)).toMatchObject({ status: "published", external_post_id: posts[0]?.externalPostId });
    expect((await readAttempts(fixture.jobId)).map((row) => row.status)).toEqual(["unknown", "succeeded"]);
  });

  it("a worker killed after sending: the job is reclaimed when its lock expires and no duplicate is published", async () => {
    const fixture = await createFixture("single");

    // A worker claims the job, starts the attempt, the platform creates the post — and the
    // worker dies before saving anything.
    const claimed = await admin.rpc("claim_due_publish_jobs", { p_batch_size: 50, p_worker_id: `dead-${seed}`, p_lock_seconds: 360 });
    expect(claimed.error).toBeNull();
    const mine = (claimed.data ?? []).filter((job) => job.id === fixture.jobId);
    const foreign = (claimed.data ?? []).filter((job) => job.id !== fixture.jobId).map((job) => job.id);
    if (foreign.length > 0) await admin.rpc("release_publish_jobs", { p_job_ids: foreign, p_worker_id: `dead-${seed}` });
    expect(mine).toHaveLength(1);
    const started = await admin.from("publishing_attempts").insert({
      workspace_id: ACME_ID,
      scheduled_post_id: fixture.jobId,
      post_variant_id: fixture.variantId,
      social_account_id: fixture.accountId,
      attempt_number: 1,
      trigger: "cron",
      status: "started",
    });
    expect(started.error).toBeNull();
    const context = await getAdapterContext({ socialAccountId: fixture.accountId, workspaceId: ACME_ID });
    const sent = await runPublishStep(
      getAdapter("facebook"),
      context,
      { text: fixture.text, linkUrl: null, media: [], options: {}, idempotencyKey: mine[0]?.idempotency_key ?? "" },
      null,
    );
    expect(sent.kind).toBe("done");
    expect(await mockPosts(fixture.externalAccountId)).toHaveLength(1);

    // While the lock is alive nobody else takes the job.
    expect(await runWorker()).toMatchObject({ claimed: 0 });
    expect(await readJob(fixture.jobId)).toMatchObject({ status: "processing", locked_by: `dead-${seed}` });

    // The lock expires: the next run reclaims the job, finds the post and records it.
    await admin.from("scheduled_posts").update({ lock_expires_at: new Date(Date.now() - 1000).toISOString() }).eq("id", fixture.jobId);
    expect(await runWorker()).toMatchObject({ claimed: 1, published: 1 });

    const posts = await mockPosts(fixture.externalAccountId);
    expect(posts).toHaveLength(1);
    expect(await readJob(fixture.jobId)).toMatchObject({ status: "completed", attempt_count: 2 });
    expect(await readVariant(fixture.variantId)).toMatchObject({ status: "published", external_post_id: posts[0]?.externalPostId });
    expect((await readAttempts(fixture.jobId)).map((row) => [row.attempt_number, row.status])).toEqual([
      [1, "unknown"],
      [2, "succeeded"],
    ]);
  });

  it("a worker killed mid-attempt whose post cannot be found waits for a person instead of sending again", async () => {
    const fixture = await createFixture("single");
    const claimed = await admin.rpc("claim_due_publish_jobs", { p_batch_size: 50, p_worker_id: `dead-${seed}`, p_lock_seconds: 360 });
    const foreign = (claimed.data ?? []).filter((job) => job.id !== fixture.jobId).map((job) => job.id);
    if (foreign.length > 0) await admin.rpc("release_publish_jobs", { p_job_ids: foreign, p_worker_id: `dead-${seed}` });
    await admin.from("publishing_attempts").insert({
      workspace_id: ACME_ID,
      scheduled_post_id: fixture.jobId,
      post_variant_id: fixture.variantId,
      social_account_id: fixture.accountId,
      attempt_number: 1,
      trigger: "cron",
      status: "started",
    });
    await admin.from("scheduled_posts").update({ lock_expires_at: new Date(Date.now() - 1000).toISOString() }).eq("id", fixture.jobId);

    expect(await runWorker()).toMatchObject({ claimed: 1, needsVerification: 1, published: 0 });
    expect(await mockPosts(fixture.externalAccountId)).toHaveLength(0);
    expect(await readJob(fixture.jobId)).toMatchObject({ status: "needs_verification" });
  });

  it("closes a job whose variant already has an external post id without calling the platform", async () => {
    const fixture = await createFixture("publish_server_error");
    await admin.from("post_variants").update({ external_post_id: `existing_${seed}`, external_post_url: "https://facebook.example/existing" }).eq("id", fixture.variantId);

    expect(await runWorker()).toMatchObject({ alreadyPublished: 1, published: 0 });
    expect(await readJob(fixture.jobId)).toMatchObject({ status: "completed" });
    expect(await readVariant(fixture.variantId)).toMatchObject({ status: "published", external_post_id: `existing_${seed}` });
    expect(await readAttempts(fixture.jobId)).toHaveLength(0);
  });

  it("honours the reset time of a rate limit", async () => {
    const fixture = await createFixture("publish_rate_limit");
    const before = Date.now();
    expect(await runWorker()).toMatchObject({ retried: 1 });
    const job = await readJob(fixture.jobId);
    expect(job).toMatchObject({ status: "retry_wait", last_error_category: "rate_limit" });
    // The mock reports "access back in 2 minutes".
    const waitMinutes = (Date.parse(job.next_attempt_at) - before) / MINUTE;
    expect(waitMinutes).toBeGreaterThan(1.9);
    expect(waitMinutes).toBeLessThan(2.2);
  });

  it("does nothing while publishing is paused", async () => {
    const fixture = await createFixture("single");
    expect(await runWorker({ deps: { config: { paused: true } } })).toMatchObject({ paused: true, claimed: 0 });
    expect(await readJob(fixture.jobId)).toMatchObject({ status: "pending", attempt_count: 0 });
    expect(await mockPosts(fixture.externalAccountId)).toHaveLength(0);

    expect(await runWorker()).toMatchObject({ published: 1 });
  });
});
