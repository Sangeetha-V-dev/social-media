// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: vi.fn() },
  env: { PUBLISHING_PAUSED: false, PUBLISH_BATCH_SIZE: 10, PUBLISH_TIME_BUDGET_SECONDS: 240 },
}));

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/config/env", () => ({ env: mocks.env }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger, redact: (value: unknown) => value }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/cron/run-job", () => ({ runCronJob: vi.fn() }));
vi.mock("@/lib/audit/log", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/notifications/notify", () => ({ notify: vi.fn() }));
vi.mock("@/lib/social/oauth/tokens", () => ({ getAdapterContext: vi.fn() }));
vi.mock("@/lib/social/registry", () => ({ getAdapter: vi.fn() }));

import { SocialApiError } from "@/lib/social/errors";
import { Secret, type AdapterContext, type PublishState, type PublishStepResult, type SocialAdapter } from "@/lib/social/types";
import type { ErrorCategory } from "@/lib/utils/retry";

import {
  MAX_CONTINUE_STEPS,
  NEEDS_VERIFICATION_MESSAGE,
  readRateBudgetReset,
  runJobPool,
  runPublishDuePosts,
  type AttemptHistory,
  type AttemptOutcome,
  type JobDetails,
  type NewAttempt,
  type PostPublishEvent,
  type PublisherStore,
  type PublishJob,
  type PublishRunOptions,
} from "./worker";

/**
 * The publisher with fake adapters, a fake clock and an in-memory store that follows the
 * rules of the database functions (claim, complete, fail, continue, release, verification).
 */

const WORKSPACE = "aaaaaaaa-0000-4000-8000-000000000001";
const POST = "dddddddd-0000-4000-8000-000000000101";
const CREATOR = "a0000000-0000-4000-8000-000000000003";
const OWNER = "a0000000-0000-4000-8000-000000000001";
const START = Date.parse("2026-11-30T10:00:00.000Z");
const MINUTE = 60_000;
const FAKE_TOKEN = "FAKE-TOKEN-never-real-12345";

let nowMs = START;
let elapsedMs = 0;
const now = () => new Date(nowMs);

type AttemptRow = NewAttempt & {
  id: string;
  jobId: string;
  status: string;
  finished: boolean;
  startedAt: string;
  outcome: AttemptOutcome | null;
};

class MemoryStore implements PublisherStore {
  jobs: PublishJob[] = [];
  attempts: AttemptRow[] = [];
  variants = new Map<string, { externalPostId: string | null; externalPostUrl: string | null; status: string }>();
  accounts = new Map<string, { status: string; metadata: unknown }>();
  missed: PublishJob[] = [];
  postStatus: string | null = "published";
  failStartAttempt = false;
  failCompleteOnce = false;
  private sequence = 0;

  addJob(overrides: Partial<PublishJob> = {}): PublishJob {
    this.sequence += 1;
    const n = String(this.sequence).padStart(4, "0");
    const job: PublishJob = {
      id: `11111111-0000-4000-8000-00000000${n}`,
      workspace_id: WORKSPACE,
      post_id: POST,
      post_variant_id: `eeeeeeee-0000-4000-8000-00000000${n}`,
      social_account_id: `acacacac-0000-4000-8000-00000000${n}`,
      scheduled_at: new Date(START - MINUTE).toISOString(),
      timezone: "Europe/London",
      status: "pending",
      attempt_count: 0,
      max_attempts: 5,
      next_attempt_at: new Date(START - MINUTE).toISOString(),
      locked_by: null,
      locked_at: null,
      lock_expires_at: null,
      idempotency_key: `22222222-0000-4000-8000-00000000${n}`,
      platform_state: null,
      last_error_category: null,
      last_error_message: null,
      completed_at: null,
      created_by: CREATOR,
      created_at: new Date(START - 10 * MINUTE).toISOString(),
      updated_at: new Date(START - 10 * MINUTE).toISOString(),
      ...overrides,
    };
    this.jobs.push(job);
    if (!this.variants.has(job.post_variant_id)) {
      this.variants.set(job.post_variant_id, { externalPostId: null, externalPostUrl: null, status: "scheduled" });
    }
    if (!this.accounts.has(job.social_account_id)) this.accounts.set(job.social_account_id, { status: "active", metadata: {} });
    return job;
  }

  job(id: string): PublishJob {
    const job = this.jobs.find((item) => item.id === id);
    if (!job) throw new Error("job not found");
    return job;
  }

  attemptsOf(jobId: string): AttemptRow[] {
    return this.attempts.filter((attempt) => attempt.jobId === jobId);
  }

  async failMissedJobs() {
    const missed = this.missed;
    this.missed = [];
    for (const job of missed) Object.assign(this.job(job.id), { status: "failed", last_error_category: "missed_window" });
    return missed;
  }

  async claimDueJobs(batchSize: number, workerId: string, lockSeconds: number) {
    const due = this.jobs
      .filter((job) => {
        const account = this.accounts.get(job.social_account_id);
        if (account && ["needs_reauth", "disconnected"].includes(account.status)) return false;
        const waiting = ["pending", "retry_wait"].includes(job.status) && Date.parse(job.next_attempt_at) <= nowMs;
        const stuck = job.status === "processing" && job.lock_expires_at !== null && Date.parse(job.lock_expires_at) < nowMs;
        return waiting || stuck;
      })
      .sort((a, b) => a.next_attempt_at.localeCompare(b.next_attempt_at))
      .slice(0, batchSize);
    for (const job of due) {
      Object.assign(job, {
        status: "processing",
        locked_by: workerId,
        lock_expires_at: new Date(nowMs + lockSeconds * 1000).toISOString(),
        attempt_count: job.attempt_count + 1,
      });
    }
    return due.map((job) => ({ ...job }));
  }

  async releaseJobs(jobIds: readonly string[], workerId: string) {
    let released = 0;
    for (const id of jobIds) {
      const job = this.job(id);
      if (job.status !== "processing" || job.locked_by !== workerId) continue;
      Object.assign(job, {
        status: job.attempt_count > 1 ? "retry_wait" : "pending",
        attempt_count: Math.max(job.attempt_count - 1, 0),
        locked_by: null,
        lock_expires_at: null,
      });
      released += 1;
    }
    return released;
  }

  async loadJobDetails(job: PublishJob): Promise<JobDetails> {
    const variant = this.variants.get(job.post_variant_id);
    const account = this.accounts.get(job.social_account_id);
    return {
      workspaceSlug: "acme",
      post: { id: job.post_id, title: "Launch", content: "Hello world", linkUrl: null, status: "scheduled", authorId: CREATOR, deletedAt: null },
      variant: variant
        ? {
            id: job.post_variant_id,
            content: null,
            platformOptions: {},
            platform: "facebook",
            status: variant.status,
            externalPostId: variant.externalPostId,
            externalPostUrl: variant.externalPostUrl,
          }
        : null,
      account: account
        ? { id: job.social_account_id, platform: "facebook", displayName: "Acme Page", username: null, status: account.status, metadata: account.metadata }
        : null,
      media: [],
    };
  }

  async getAttemptHistory(job: PublishJob): Promise<AttemptHistory> {
    const rows = this.attemptsOf(job.id);
    const last = rows.at(-1);
    const succeeded = rows.find((row) => row.status === "succeeded" && row.outcome?.externalPostId);
    return {
      lastAttemptNumber: last?.attemptNumber ?? 0,
      unresolved: last !== undefined && (!last.finished || last.status === "unknown" || last.status === "started"),
      firstStartedAt: rows[0]?.startedAt ?? null,
      continuedCount: rows.filter((row) => row.status === "continued").length,
      recorded: succeeded?.outcome?.externalPostId ? { externalPostId: succeeded.outcome.externalPostId, externalPostUrl: null } : null,
    };
  }

  async startAttempt(job: PublishJob, attempt: NewAttempt) {
    if (this.failStartAttempt) return null;
    if (this.attemptsOf(job.id).some((row) => row.attemptNumber === attempt.attemptNumber)) return null;
    const id = `attempt-${this.attempts.length + 1}`;
    this.attempts.push({ ...attempt, id, jobId: job.id, status: "started", finished: false, startedAt: now().toISOString(), outcome: null });
    return id;
  }

  async finishAttempt(_job: PublishJob, attemptId: string, outcome: AttemptOutcome) {
    const row = this.attempts.find((attempt) => attempt.id === attemptId);
    if (!row || row.finished) throw new Error("attempt already finished");
    Object.assign(row, { status: outcome.status, finished: true, outcome });
  }

  async recordAttempt(job: PublishJob, attempt: NewAttempt, outcome: AttemptOutcome) {
    if (this.attemptsOf(job.id).some((row) => row.attemptNumber === attempt.attemptNumber)) throw new Error("duplicate attempt number");
    this.attempts.push({
      ...attempt,
      id: `attempt-${this.attempts.length + 1}`,
      jobId: job.id,
      status: outcome.status,
      finished: true,
      startedAt: now().toISOString(),
      outcome,
    });
  }

  async closeUnfinishedAttempts(job: PublishJob) {
    for (const row of this.attemptsOf(job.id)) if (!row.finished) Object.assign(row, { status: "unknown", finished: true });
  }

  private open(job: PublishJob, allowed: string[]): PublishJob {
    const row = this.job(job.id);
    if (!allowed.includes(row.status)) throw new Error(`CONFLICT job_not_open (${row.status})`);
    return row;
  }

  async completeJob(job: PublishJob, externalPostId: string, externalPostUrl: string | null) {
    if (this.failCompleteOnce) {
      this.failCompleteOnce = false;
      throw new Error("database unavailable");
    }
    const row = this.job(job.id);
    if (row.status === "completed") return;
    this.open(job, ["processing", "needs_verification"]);
    Object.assign(row, { status: "completed", locked_by: null, lock_expires_at: null });
    this.variants.set(row.post_variant_id, { externalPostId, externalPostUrl, status: "published" });
  }

  async failJob(job: PublishJob, category: ErrorCategory, message: string, retryAt: Date | null) {
    const row = this.open(job, ["processing", "needs_verification"]);
    const retry = retryAt !== null && !["auth", "validation"].includes(category) && row.attempt_count < row.max_attempts;
    Object.assign(row, {
      status: retry ? "retry_wait" : "failed",
      next_attempt_at: retry ? new Date(Math.max(retryAt.getTime(), nowMs)).toISOString() : row.next_attempt_at,
      locked_by: null,
      lock_expires_at: null,
      last_error_category: category,
      last_error_message: message,
    });
    if (category === "auth") {
      const account = this.accounts.get(row.social_account_id);
      if (account) account.status = "needs_reauth";
    }
    return retry ? ("retry_wait" as const) : ("failed" as const);
  }

  async continueJob(job: PublishJob, state: PublishState | null, nextAttemptAt: Date) {
    const row = this.open(job, ["processing"]);
    Object.assign(row, {
      status: "retry_wait",
      platform_state: state,
      next_attempt_at: new Date(Math.max(nextAttemptAt.getTime(), nowMs)).toISOString(),
      attempt_count: Math.max(row.attempt_count - 1, 0),
      locked_by: null,
      lock_expires_at: null,
    });
  }

  async markNeedsVerification(job: PublishJob, message: string) {
    const row = this.open(job, ["processing"]);
    Object.assign(row, { status: "needs_verification", locked_by: null, lock_expires_at: null, last_error_message: message });
  }

  async signMediaUrl() {
    return "https://storage.example/signed?token=secret";
  }

  async getPostStatus() {
    return this.postStatus;
  }

  async listManagers() {
    return [OWNER];
  }

  async getCredentialEpisode() {
    return "2026-11-01T00:00:00.000Z";
  }
}

let store: MemoryStore;
let events: PostPublishEvent[];
const notify = vi.fn();
const logActivity = vi.fn();
const getAdapterContext = vi.fn();
const publish = vi.fn<SocialAdapter["publish"]>();
const findRecentPost = vi.fn<NonNullable<SocialAdapter["findRecentPost"]>>();
let withFindRecentPost = true;

function adapter(): SocialAdapter {
  return {
    platform: "facebook",
    validatePost: () => [],
    publish,
    ...(withFindRecentPost ? { findRecentPost } : {}),
  } as unknown as SocialAdapter;
}

const done = (id = "fb_1"): PublishStepResult => ({ kind: "done", externalPostId: id, externalPostUrl: `https://facebook.example/${id}` });

function apiError(category: ErrorCategory, extra: Partial<ConstructorParameters<typeof SocialApiError>[0]> = {}) {
  return new SocialApiError({ category, platform: "facebook", message: `${category} problem`, ...extra });
}

async function run(options: PublishRunOptions = {}) {
  return runPublishDuePosts(
    { runId: "run-1", elapsedMs: () => elapsedMs },
    {
      ...options,
      deps: {
        store,
        getAdapter: () => adapter(),
        getAdapterContext,
        notify,
        logActivity,
        now,
        random: () => 0.5, // no jitter
        workerId: "worker-test",
        onPostEvent: (event) => {
          events.push(event);
        },
        ...options.deps,
        config: { paused: false, batchSize: 10, timeBudgetMs: 240_000, concurrency: 3, lockSeconds: 360, missedWindowHours: 24, ...options.deps?.config },
      },
    },
  );
}

const notificationTypes = () => notify.mock.calls.map((call) => (call[1] as { type: string }).type);
const notificationOf = (type: string) =>
  notify.mock.calls.map((call) => call[1] as { type: string; dedupeKey: string; email?: boolean; actionUrl?: string }).find((p) => p.type === type);

beforeEach(() => {
  vi.clearAllMocks();
  nowMs = START;
  elapsedMs = 0;
  store = new MemoryStore();
  events = [];
  withFindRecentPost = true;
  mocks.logger.child.mockReturnValue(mocks.logger);
  notify.mockResolvedValue({ ok: true, recipients: 1, emails: 0 });
  logActivity.mockResolvedValue(true);
  getAdapterContext.mockImplementation(
    async (ref: { socialAccountId: string; workspaceId: string }): Promise<AdapterContext> => ({
      ...ref,
      platform: "facebook",
      externalAccountId: "page-1",
      accessToken: new Secret(FAKE_TOKEN),
      grantedScopes: [],
      metadata: {},
      now,
    }),
  );
  publish.mockReset();
  findRecentPost.mockReset();
  publish.mockResolvedValue(done());
  findRecentPost.mockResolvedValue(null);
});

describe("runPublishDuePosts: outcomes", () => {
  it("done: closes the job, records the attempt, audits, notifies and emits post.published", async () => {
    const job = store.addJob();
    const stats = await run();

    expect(stats).toMatchObject({ claimed: 1, published: 1, failed: 0, paused: false });
    expect(store.job(job.id).status).toBe("completed");
    expect(store.variants.get(job.post_variant_id)).toMatchObject({ externalPostId: "fb_1", status: "published" });
    expect(store.attemptsOf(job.id)).toMatchObject([{ attemptNumber: 1, trigger: "cron", status: "succeeded", finished: true }]);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0]?.[1]).toMatchObject({ text: "Hello world", idempotencyKey: job.idempotency_key });
    expect(publish.mock.calls[0]?.[2]).toBeNull();
    expect(logActivity).toHaveBeenCalledWith(
      { workspaceId: WORKSPACE, actorId: null, actorType: "system" },
      "post.published",
      { type: "post", id: POST },
      expect.objectContaining({ job_id: job.id }),
    );
    expect(notificationOf("post.published")).toMatchObject({ dedupeKey: `post.published:${POST}`, actionUrl: `/w/acme/posts/${POST}` });
    expect(events).toEqual([
      expect.objectContaining({ type: "post.published", jobId: job.id, variantId: job.post_variant_id, externalPostId: "fb_1", postStatus: "published", errorCategory: null }),
    ]);
  });

  it("continue: saves the state, does not count an attempt, and the next run resumes with that state", async () => {
    const job = store.addJob();
    publish.mockResolvedValueOnce({ kind: "continue", state: { step: "container", id: "c1" }, retryAfterSeconds: 30 });

    expect(await run()).toMatchObject({ continued: 1, published: 0 });
    expect(store.job(job.id)).toMatchObject({
      status: "retry_wait",
      attempt_count: 0,
      platform_state: { step: "container", id: "c1" },
      next_attempt_at: new Date(START + 30_000).toISOString(),
    });
    expect(store.attemptsOf(job.id)[0]).toMatchObject({ status: "continued" });
    expect(events).toHaveLength(0);

    nowMs += 31_000;
    expect(await run()).toMatchObject({ published: 1 });
    expect(publish.mock.calls[1]?.[2]).toEqual({ step: "container", id: "c1" });
    expect(store.attemptsOf(job.id).map((row) => [row.attemptNumber, row.status])).toEqual([
      [1, "continued"],
      [2, "succeeded"],
    ]);
    expect(store.job(job.id).status).toBe("completed");
  });

  it("stops a multi-step publish that never finishes and asks a person instead of starting over", async () => {
    const job = store.addJob();
    for (let step = 1; step <= MAX_CONTINUE_STEPS; step += 1) {
      await store.recordAttempt(job, { attemptNumber: step, trigger: "cron", requestSummary: {} }, { status: "continued", durationMs: 1 });
    }
    expect(await run()).toMatchObject({ needsVerification: 1 });
    expect(publish).not.toHaveBeenCalled();
    expect(store.job(job.id).status).toBe("needs_verification");
  });

  it("permanent (validation): fails at once without a retry and tells people once", async () => {
    const job = store.addJob();
    publish.mockRejectedValue(apiError("validation", { code: "100", httpStatus: 400 }));

    expect(await run()).toMatchObject({ failed: 1, retried: 0 });
    expect(store.job(job.id)).toMatchObject({ status: "failed", last_error_category: "validation" });
    expect(store.attemptsOf(job.id)[0]).toMatchObject({
      status: "failed_permanent",
      outcome: { errorCategory: "validation", errorCode: "100", httpStatus: 400 },
    });
    expect(notificationOf("post.failed")).toMatchObject({ dedupeKey: `post.failed:${job.id}`, email: true });
    expect(events).toEqual([expect.objectContaining({ type: "post.failed", errorCategory: "validation" })]);

    nowMs += 24 * 60 * MINUTE;
    await run();
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("pre-publish validation errors of the adapter fail the job before anything is sent", async () => {
    const job = store.addJob();
    const failing = { ...adapter(), validatePost: () => [{ code: "text_too_long", field: "text", message: "Too long", severity: "error" as const }] };
    await run({ deps: { getAdapter: () => failing as SocialAdapter } });
    expect(publish).not.toHaveBeenCalled();
    expect(store.job(job.id)).toMatchObject({ status: "failed", last_error_category: "validation", last_error_message: "Too long" });
  });
});

describe("runPublishDuePosts: retries", () => {
  it("platform errors retry after 1, 5, 15 and 60 minutes, then fail with exactly one notification", async () => {
    const job = store.addJob();
    publish.mockRejectedValue(apiError("platform", { httpStatus: 500 }));

    const delays: number[] = [];
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      expect(await run()).toMatchObject({ retried: 1, failed: 0 });
      const next = Date.parse(store.job(job.id).next_attempt_at);
      delays.push((next - nowMs) / MINUTE);
      expect(store.job(job.id)).toMatchObject({ status: "retry_wait", attempt_count: attempt });
      nowMs = next + 1000;
    }
    expect(delays).toEqual([1, 5, 15, 60]);
    expect(notify).not.toHaveBeenCalled();

    expect(await run()).toMatchObject({ failed: 1 });
    expect(store.job(job.id)).toMatchObject({ status: "failed", attempt_count: 5 });
    expect(store.attemptsOf(job.id).map((row) => row.status)).toEqual([
      "failed_retryable",
      "failed_retryable",
      "failed_retryable",
      "failed_retryable",
      "failed_permanent",
    ]);
    expect(notificationTypes()).toEqual(["post.failed"]);
    expect(events).toEqual([expect.objectContaining({ type: "post.failed", errorCategory: "platform" })]);
    expect(publish).toHaveBeenCalledTimes(5);
  });

  it("rate limits wait until the reset time the platform reported", async () => {
    const job = store.addJob();
    const resetAt = new Date(START + 17 * MINUTE);
    publish.mockRejectedValue(apiError("rate_limit", { resetAt }));
    await run();
    expect(store.job(job.id)).toMatchObject({ status: "retry_wait", next_attempt_at: resetAt.toISOString() });
  });

  it("rate limits with a reset in the past still wait one minute", async () => {
    const job = store.addJob();
    publish.mockRejectedValue(apiError("quota", { resetAt: new Date(START - MINUTE) }));
    await run();
    expect(store.job(job.id).next_attempt_at).toBe(new Date(START + MINUTE).toISOString());
  });

  it("a longer wait asked by the platform wins over the schedule for transient errors", async () => {
    const job = store.addJob();
    publish.mockRejectedValue(apiError("network", { retryAfterSeconds: 600 }));
    await run();
    expect(store.job(job.id).next_attempt_at).toBe(new Date(START + 10 * MINUTE).toISOString());
  });

  it("media errors retry after 2, 10 and 30 minutes and then fail", async () => {
    const job = store.addJob();
    publish.mockRejectedValue(apiError("media"));
    const delays: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await run();
      const next = Date.parse(store.job(job.id).next_attempt_at);
      delays.push((next - nowMs) / MINUTE);
      nowMs = next + 1000;
    }
    expect(delays).toEqual([2, 10, 30]);
    await run();
    expect(store.job(job.id).status).toBe("failed");
  });

  it("unknown errors retry once after 5 minutes and then fail", async () => {
    const job = store.addJob();
    publish.mockRejectedValue(new Error("boom"));
    await run();
    expect(store.job(job.id)).toMatchObject({ status: "retry_wait", next_attempt_at: new Date(START + 5 * MINUTE).toISOString() });
    nowMs += 6 * MINUTE;
    await run();
    expect(store.job(job.id).status).toBe("failed");
  });

  it("auth stops without a retry, pauses the account and asks for a reconnect once", async () => {
    const job = store.addJob();
    const other = store.addJob({ social_account_id: job.social_account_id, next_attempt_at: new Date(START + MINUTE).toISOString() });
    getAdapterContext.mockRejectedValue(apiError("auth", { code: "token_expired" }));

    expect(await run()).toMatchObject({ failed: 1, retried: 0 });
    expect(publish).not.toHaveBeenCalled();
    expect(store.job(job.id)).toMatchObject({ status: "failed", last_error_category: "auth" });
    expect(store.accounts.get(job.social_account_id)?.status).toBe("needs_reauth");
    expect(store.attemptsOf(job.id)[0]).toMatchObject({ status: "failed_permanent", requestSummary: { step: "prepare" } });
    expect(notificationOf("account.needs_reauth")).toMatchObject({
      dedupeKey: `account.needs_reauth:${job.social_account_id}:2026-11-01T00:00:00.000Z`,
      actionUrl: "/w/acme/accounts",
    });
    expect(notificationOf("post.failed")).toBeDefined();

    // The other job of the paused account is not attempted while it needs a reconnect.
    nowMs += 5 * MINUTE;
    expect(await run()).toMatchObject({ claimed: 0 });
    expect(store.job(other.id).status).toBe("pending");
  });

  it("a token refresh in progress is retried, not treated as a failure of the account", async () => {
    const job = store.addJob();
    getAdapterContext.mockRejectedValue(apiError("network", { code: "refresh_in_progress", retryAfterSeconds: 60 }));
    await run();
    expect(store.job(job.id).status).toBe("retry_wait");
    expect(store.accounts.get(job.social_account_id)?.status).toBe("active");
  });
});

describe("runPublishDuePosts: never a duplicate", () => {
  it("a variant that already has an external post id is closed without calling the platform", async () => {
    const job = store.addJob();
    store.variants.set(job.post_variant_id, { externalPostId: "fb_existing", externalPostUrl: null, status: "publishing" });

    expect(await run()).toMatchObject({ alreadyPublished: 1, published: 0 });
    expect(publish).not.toHaveBeenCalled();
    expect(getAdapterContext).not.toHaveBeenCalled();
    expect(store.job(job.id).status).toBe("completed");
    expect(store.attemptsOf(job.id)).toHaveLength(0);
  });

  it("unknown outcome with the post found on the platform: recorded as published, sent once", async () => {
    const job = store.addJob();
    publish.mockRejectedValue(apiError("network", { outcomeUnknown: true }));
    findRecentPost.mockResolvedValue({ externalPostId: "fb_found", externalPostUrl: null, publishedAt: null });

    expect(await run()).toMatchObject({ published: 1, needsVerification: 0 });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(store.job(job.id).status).toBe("completed");
    expect(store.variants.get(job.post_variant_id)?.externalPostId).toBe("fb_found");
    expect(store.attemptsOf(job.id).map((row) => [row.attemptNumber, row.status])).toEqual([
      [1, "unknown"],
      [2, "succeeded"],
    ]);
    expect(findRecentPost.mock.calls[0]?.[1]).toMatchObject({ text: "Hello world", state: null });
    expect(findRecentPost.mock.calls[0]?.[1].notBefore.getTime()).toBeLessThan(START);
  });

  it("unknown outcome and nothing found: needs_verification, never a blind retry", async () => {
    const job = store.addJob();
    publish.mockRejectedValue(apiError("network", { outcomeUnknown: true }));

    expect(await run()).toMatchObject({ needsVerification: 1, retried: 0, failed: 0 });
    expect(store.job(job.id)).toMatchObject({ status: "needs_verification", last_error_message: NEEDS_VERIFICATION_MESSAGE });
    expect(notificationOf("post.needs_verification")).toMatchObject({ dedupeKey: `post.needs_verification:${job.id}`, email: true });
    expect(events).toHaveLength(0);

    nowMs += 24 * 60 * MINUTE;
    expect(await run()).toMatchObject({ claimed: 0 });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("unknown outcome on a platform that cannot be asked: needs_verification", async () => {
    withFindRecentPost = false;
    const job = store.addJob();
    publish.mockRejectedValue(apiError("network", { outcomeUnknown: true }));
    await run();
    expect(store.job(job.id).status).toBe("needs_verification");
    expect(store.attemptsOf(job.id).at(-1)).toMatchObject({ status: "unknown", outcome: { errorCode: "cannot_verify" } });
  });

  it("unknown outcome and the lookup itself fails: needs_verification", async () => {
    const job = store.addJob();
    publish.mockRejectedValue(apiError("network", { outcomeUnknown: true }));
    findRecentPost.mockRejectedValue(apiError("platform", { httpStatus: 500 }));
    await run();
    expect(store.job(job.id).status).toBe("needs_verification");
  });

  it("a reclaimed job whose attempt has no recorded outcome goes to verification, not to the platform", async () => {
    // A worker claimed the job, started the attempt and died.
    const job = store.addJob({ status: "processing", attempt_count: 1, locked_by: "dead-worker", lock_expires_at: new Date(START - 1000).toISOString() });
    await store.startAttempt(job, { attemptNumber: 1, trigger: "cron", requestSummary: { step: "publish" } });

    expect(await run()).toMatchObject({ claimed: 1, needsVerification: 1, published: 0 });
    expect(publish).not.toHaveBeenCalled();
    expect(findRecentPost).toHaveBeenCalledTimes(1);
    expect(store.job(job.id).status).toBe("needs_verification");
    expect(store.attemptsOf(job.id).map((row) => [row.attemptNumber, row.status, row.finished])).toEqual([
      [1, "unknown", true],
      [2, "unknown", true],
    ]);
  });

  it("a reclaimed job whose post is found on the platform is recorded as published without sending again", async () => {
    const job = store.addJob({ status: "processing", attempt_count: 1, locked_by: "dead-worker", lock_expires_at: new Date(START - 1000).toISOString() });
    await store.startAttempt(job, { attemptNumber: 1, trigger: "cron", requestSummary: { step: "publish" } });
    findRecentPost.mockResolvedValue({ externalPostId: "fb_found", externalPostUrl: "https://facebook.example/fb_found", publishedAt: null });

    expect(await run()).toMatchObject({ published: 1 });
    expect(publish).not.toHaveBeenCalled();
    expect(store.job(job.id).status).toBe("completed");
  });

  it("a reclaimed job that never started an attempt is simply published", async () => {
    const job = store.addJob({ status: "processing", attempt_count: 1, locked_by: "dead-worker", lock_expires_at: new Date(START - 1000).toISOString() });
    expect(await run()).toMatchObject({ published: 1 });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(store.job(job.id).status).toBe("completed");
  });

  it("a job that is still locked by a live worker is not taken", async () => {
    store.addJob({ status: "processing", attempt_count: 1, locked_by: "live-worker", lock_expires_at: new Date(START + 60_000).toISOString() });
    expect(await run()).toMatchObject({ claimed: 0 });
    expect(publish).not.toHaveBeenCalled();
  });

  it("published but the job row could not be closed: the next run closes it from the attempt row", async () => {
    const job = store.addJob();
    store.failCompleteOnce = true;

    expect(await run()).toMatchObject({ errors: 1, published: 0 });
    expect(store.job(job.id).status).toBe("processing");
    expect(store.attemptsOf(job.id)[0]).toMatchObject({ status: "succeeded", outcome: { externalPostId: "fb_1" } });

    nowMs += 7 * MINUTE; // the lock (360 s) has expired
    expect(await run()).toMatchObject({ alreadyPublished: 1 });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(store.job(job.id).status).toBe("completed");
    expect(store.variants.get(job.post_variant_id)?.externalPostId).toBe("fb_1");
  });

  it("does not call the platform when the attempt row cannot be written", async () => {
    const job = store.addJob();
    store.failStartAttempt = true;
    expect(await run()).toMatchObject({ deferred: 1 });
    expect(publish).not.toHaveBeenCalled();
    expect(store.job(job.id)).toMatchObject({ status: "retry_wait", attempt_count: 0 });
  });

  it("two overlapping runs publish a job once", async () => {
    store.addJob();
    const [first, second] = await Promise.all([run({ deps: { workerId: "a" } }), run({ deps: { workerId: "b" } })]);
    expect(Number(first.published) + Number(second.published)).toBe(1);
    expect(publish).toHaveBeenCalledTimes(1);
  });
});

describe("runPublishDuePosts: batch control", () => {
  it("does nothing while publishing is paused", async () => {
    const job = store.addJob();
    store.missed = [job];
    expect(await run({ deps: { config: { paused: true } } })).toMatchObject({ paused: true, claimed: 0, missed: 0 });
    expect(store.job(job.id).status).toBe("pending");
    expect(publish).not.toHaveBeenCalled();
  });

  it("never runs two jobs of the same account at once and at most three jobs together", async () => {
    const accountA = "acacacac-0000-4000-8000-0000000000aa";
    for (let index = 0; index < 3; index += 1) store.addJob({ social_account_id: accountA });
    for (let index = 0; index < 5; index += 1) store.addJob();

    let active = 0;
    let maxActive = 0;
    const activeByAccount = new Map<string, number>();
    let maxSameAccount = 0;
    publish.mockImplementation(async (ctx) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      const count = (activeByAccount.get(ctx.socialAccountId) ?? 0) + 1;
      activeByAccount.set(ctx.socialAccountId, count);
      maxSameAccount = Math.max(maxSameAccount, count);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      activeByAccount.set(ctx.socialAccountId, count - 1);
      return done(`fb_${Math.random()}`);
    });

    expect(await run()).toMatchObject({ claimed: 8, published: 8 });
    expect(maxSameAccount).toBe(1);
    expect(maxActive).toBe(3);
  });

  it("stops taking jobs when the time budget is used and releases the unstarted ones", async () => {
    const jobs = Array.from({ length: 5 }, () => store.addJob());
    publish.mockImplementation(async () => {
      elapsedMs = 241_000; // the first platform calls used up the budget
      return done(`fb_${Math.random()}`);
    });

    const stats = await run({ deps: { config: { concurrency: 2 } } });
    expect(stats).toMatchObject({ claimed: 5, published: 2, released: 3, stoppedEarly: true });
    const released = jobs.map((job) => store.job(job.id)).filter((job) => job.status === "pending");
    expect(released).toHaveLength(3);
    for (const job of released) expect(job).toMatchObject({ attempt_count: 0, locked_by: null });
  });

  it("claims nothing when the budget is already used", async () => {
    store.addJob();
    elapsedMs = 300_000;
    expect(await run()).toMatchObject({ claimed: 0, stoppedEarly: true });
  });

  it("one crashing job does not stop the others", async () => {
    const bad = store.addJob();
    const good = store.addJob();
    const original = store.loadJobDetails.bind(store);
    store.loadJobDetails = async (job) => {
      if (job.id === bad.id) throw new Error("database unavailable");
      return original(job);
    };
    expect(await run()).toMatchObject({ published: 1, errors: 1 });
    expect(store.job(good.id).status).toBe("completed");
    expect(store.job(bad.id).status).toBe("processing");
  });

  it("waits for the reset of the account's rate budget without calling the platform", async () => {
    const job = store.addJob();
    const resetAt = new Date(START + 20 * MINUTE).toISOString();
    store.accounts.set(job.social_account_id, { status: "active", metadata: { rate: { remaining: 0, resetAt } } });
    expect(await run()).toMatchObject({ deferred: 1 });
    expect(publish).not.toHaveBeenCalled();
    expect(store.job(job.id)).toMatchObject({ status: "retry_wait", next_attempt_at: resetAt, attempt_count: 0 });
  });

  it("labels attempts with the trigger of the run for the post or variant that was asked for", async () => {
    const mine = store.addJob();
    const other = store.addJob({ post_id: "dddddddd-0000-4000-8000-000000000999" });
    await run({ trigger: { kind: "publish_now", postId: POST } });
    expect(store.attemptsOf(mine.id)[0]?.trigger).toBe("publish_now");
    expect(store.attemptsOf(other.id)[0]?.trigger).toBe("cron");

    const retried = store.addJob();
    await run({ trigger: { kind: "manual_retry", variantIds: [retried.post_variant_id] } });
    expect(store.attemptsOf(retried.id)[0]?.trigger).toBe("manual_retry");
  });
});

describe("runPublishDuePosts: reconciliation and notifications", () => {
  it("reports jobs that missed their window once, with a dedupe key, and emits post.failed", async () => {
    const job = store.addJob({ next_attempt_at: new Date(START + 60 * MINUTE).toISOString() });
    store.missed = [job];
    store.postStatus = "failed";

    expect(await run()).toMatchObject({ missed: 1, claimed: 0 });
    expect(notificationOf("post.missed_window")).toMatchObject({ dedupeKey: `post.missed_window:${job.id}`, email: true });
    expect(logActivity).toHaveBeenCalledWith(expect.anything(), "post.publish_missed", { type: "post", id: POST }, expect.anything());
    expect(events).toEqual([expect.objectContaining({ type: "post.failed", errorCategory: "missed_window", postStatus: "failed" })]);
  });

  it("tells people once when a post reached only some accounts", async () => {
    const job = store.addJob();
    store.postStatus = "partially_published";
    publish.mockRejectedValue(apiError("validation"));
    await run();
    expect(notificationTypes()).toEqual(["post.partially_published"]);
    expect(notificationOf("post.partially_published")).toMatchObject({ dedupeKey: `post.partially_published:${POST}` });
    expect(store.job(job.id).status).toBe("failed");
  });

  it("sends failure notifications to the scheduler, the author and the managers", async () => {
    store.addJob();
    publish.mockRejectedValue(apiError("validation"));
    await run();
    expect(new Set(notify.mock.calls[0]?.[0] as string[])).toEqual(new Set([CREATOR, OWNER]));
  });

  it("never puts a token or a signed URL into attempt rows, notifications or audit entries", async () => {
    store.addJob();
    publish.mockRejectedValue(
      apiError("platform", { message: `Bad request to https://graph.example/feed?access_token=${FAKE_TOKEN} with Bearer ${FAKE_TOKEN}` }),
    );
    await run();
    const written = JSON.stringify([store.attempts, store.jobs, notify.mock.calls, logActivity.mock.calls, events]);
    expect(written).not.toContain(FAKE_TOKEN);
    expect(written).not.toContain("token=secret");
    expect(store.attempts[0]?.requestSummary).toMatchObject({ step: "publish", text_length: 11, media_count: 0 });
    expect(JSON.stringify(store.attempts[0]?.requestSummary)).not.toContain("Hello world");
  });
});

describe("helpers", () => {
  it("readRateBudgetReset reads only an exhausted budget with a reset in the future", () => {
    const at = new Date(START);
    const future = new Date(START + MINUTE).toISOString();
    expect(readRateBudgetReset({ rate: { remaining: 0, resetAt: future } }, at)?.toISOString()).toBe(future);
    expect(readRateBudgetReset({ rate: { remaining: 3, resetAt: future } }, at)).toBeNull();
    expect(readRateBudgetReset({ rate: { remaining: 0, resetAt: new Date(START - 1).toISOString() } }, at)).toBeNull();
    expect(readRateBudgetReset({ rate: { remaining: 0, resetAt: "soon" } }, at)).toBeNull();
    expect(readRateBudgetReset({}, at)).toBeNull();
    expect(readRateBudgetReset(null, at)).toBeNull();
  });

  it("runJobPool returns the jobs it never started", async () => {
    const jobs = [store.addJob(), store.addJob(), store.addJob()];
    let allowed = 1;
    const started: string[] = [];
    const unstarted = await runJobPool(jobs, {
      concurrency: 1,
      canStart: () => allowed-- > 0,
      work: async (job) => {
        started.push(job.id);
      },
    });
    expect(started).toHaveLength(1);
    expect(unstarted.map((job) => job.id)).toEqual(jobs.slice(1).map((job) => job.id));
  });
});
