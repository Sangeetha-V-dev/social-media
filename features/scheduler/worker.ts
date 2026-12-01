import "server-only";

import { randomUUID } from "node:crypto";

import { after } from "next/server";

import { env } from "@/config/env";
import { PUBLISH_DEFAULTS, SCHEDULING_LIMITS } from "@/config/limits";
import { getPlatform, isPlatformId, type PlatformId } from "@/config/platforms";
import { logActivity } from "@/lib/audit/log";
import { routes } from "@/lib/constants/routes";
import { enqueueAutomationEvent } from "@/lib/automations/events";
import { runCronJob, type CronJobContext, type CronJobStats } from "@/lib/cron/run-job";
import { logger, redact } from "@/lib/logger";
import { notify } from "@/lib/notifications/notify";
import { sanitizeErrorText, SocialApiError, toSocialApiError } from "@/lib/social/errors";
import { getAdapterContext } from "@/lib/social/oauth/tokens";
import { classifyPublishError, runPublishStep, type PublishOutcome } from "@/lib/social/publish-outcome";
import { getAdapter } from "@/lib/social/registry";
import type { AdapterContext, PublishInput, PublishState, SocialAdapter } from "@/lib/social/types";
import { createAdminClient, type AdminSupabaseClient } from "@/lib/supabase/admin";
import { getRetryDecision, isErrorCategory, type ErrorCategory } from "@/lib/utils/retry";
import type { Database, Json } from "@/types/database.types";

import {
  buildPublishInput,
  PublishInputError,
  summarizePublishInput,
  type PublishMediaRow,
} from "./publish-input";
import type { AttemptStatus, AttemptTrigger } from "./types";

/**
 * The publisher. docs/PROJECT_ARCHITECTURE.md section 6.
 *
 * ONE publishing code path: the cron route, "Publish now" and "Retry" all end in
 * `runPublishDuePosts`. A run:
 *   1. does nothing while `PUBLISHING_PAUSED` is set;
 *   2. fails jobs that missed their window (reconciliation);
 *   3. claims a batch atomically (`for update skip locked`: overlapping runs never share a job);
 *   4. works through it with a small concurrency, never two jobs of one account at a time,
 *      and stops taking jobs when the time budget is used (unstarted jobs go back to the queue).
 *
 * Duplicate prevention, in the order it is checked for every job:
 *   a. the variant already has an external post id          -> closed as completed, no platform call;
 *   b. an earlier attempt recorded an external post id       -> same;
 *   c. an earlier attempt has no recorded outcome (the worker died after it may have sent)
 *                                                            -> verification, never a blind retry;
 *   d. `unknown_outcome` from the adapter (sent, no answer)  -> verification, never a blind retry.
 * Verification asks the platform (`findRecentPost`). Found: recorded as published. Not found
 * or not answerable: the job stops in `needs_verification` and a person decides.
 *
 * Crash safety relies on one ordering rule: the attempt row is inserted (`started`) directly
 * before the platform call, the job state is written first after it and the attempt row is
 * finished last. An attempt without an outcome therefore always means "may have been sent".
 *
 * The secret-key client is used here; every statement is filtered by the `workspace_id` of
 * the job row. Tokens never leave `Secret`, and nothing that is logged or stored contains one.
 */

export type PublishJob = Database["public"]["Tables"]["scheduled_posts"]["Row"];

export type PublishRunTrigger =
  | { kind: "cron" }
  /** "Publish now": the jobs of this post are logged with the `publish_now` trigger. */
  | { kind: "publish_now"; postId: string }
  /** "Retry" / "Retry" after verification: the jobs of these variants are logged as `manual_retry`. */
  | { kind: "manual_retry"; variantIds: readonly string[] };

export type JobDetails = {
  workspaceSlug: string | null;
  post: {
    id: string;
    title: string | null;
    content: string;
    linkUrl: string | null;
    status: string;
    authorId: string | null;
    deletedAt: string | null;
  } | null;
  variant: {
    id: string;
    content: string | null;
    platformOptions: unknown;
    platform: string;
    status: string;
    externalPostId: string | null;
    externalPostUrl: string | null;
  } | null;
  account: {
    id: string;
    platform: string;
    displayName: string;
    username: string | null;
    status: string;
    metadata: unknown;
  } | null;
  media: PublishMediaRow[];
};

export type AttemptHistory = {
  /** Highest attempt number used so far; 0 when the job was never tried. */
  lastAttemptNumber: number;
  /** True when the newest attempt has no recorded outcome (unfinished, or finished as `unknown`). */
  unresolved: boolean;
  /** Start of the first attempt: no post created before it can be ours. */
  firstStartedAt: string | null;
  /** How many steps of a multi-step publish have run. */
  continuedCount: number;
  /** Set when an attempt succeeded but the job row could not be closed. */
  recorded: { externalPostId: string; externalPostUrl: string | null } | null;
};

export type AttemptOutcome = {
  status: Exclude<AttemptStatus, "started">;
  durationMs: number;
  httpStatus?: number | null;
  errorCategory?: ErrorCategory | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  responseSummary?: Record<string, unknown> | null;
  externalPostId?: string | null;
};

export type NewAttempt = {
  attemptNumber: number;
  trigger: AttemptTrigger;
  requestSummary: Record<string, unknown>;
};

/**
 * Everything the publisher reads and writes. The production implementation is
 * `createPublisherStore` (secret-key client); unit tests use an in-memory one.
 */
export interface PublisherStore {
  failMissedJobs(defaultHours: number): Promise<PublishJob[]>;
  claimDueJobs(batchSize: number, workerId: string, lockSeconds: number): Promise<PublishJob[]>;
  releaseJobs(jobIds: readonly string[], workerId: string): Promise<number>;
  loadJobDetails(job: PublishJob): Promise<JobDetails>;
  getAttemptHistory(job: PublishJob): Promise<AttemptHistory>;
  /** Inserts a `started` attempt. Null when the row could not be written. */
  startAttempt(job: PublishJob, attempt: NewAttempt): Promise<string | null>;
  finishAttempt(job: PublishJob, attemptId: string, outcome: AttemptOutcome): Promise<void>;
  /** Inserts an attempt that is already finished (failures before anything was sent, verification). */
  recordAttempt(job: PublishJob, attempt: NewAttempt, outcome: AttemptOutcome): Promise<void>;
  /** Closes attempts a dead worker left open, as `unknown`. */
  closeUnfinishedAttempts(job: PublishJob, message: string): Promise<void>;
  completeJob(job: PublishJob, externalPostId: string, externalPostUrl: string | null): Promise<void>;
  failJob(job: PublishJob, category: ErrorCategory, message: string, retryAt: Date | null): Promise<"retry_wait" | "failed">;
  continueJob(job: PublishJob, state: PublishState | null, nextAttemptAt: Date): Promise<void>;
  markNeedsVerification(job: PublishJob, message: string): Promise<void>;
  signMediaUrl(workspaceId: string, bucket: string, storagePath: string, expiresInSeconds: number): Promise<string | null>;
  getPostStatus(workspaceId: string, postId: string): Promise<string | null>;
  /** Active owners and admins of the workspace. */
  listManagers(workspaceId: string): Promise<string[]>;
  /** Changes when the account is reconnected; part of the "needs reconnect" dedupe key. */
  getCredentialEpisode(workspaceId: string, socialAccountId: string): Promise<string | null>;
}

/** What the automation engine is told. One event per variant outcome. */
export type PostPublishEvent = {
  type: "post.published" | "post.failed";
  workspaceId: string;
  postId: string;
  variantId: string;
  socialAccountId: string;
  platform: string | null;
  jobId: string;
  /** `posts.status` after this outcome (`published`, `partially_published`, `failed`, `publishing`, …). */
  postStatus: string | null;
  externalPostId: string | null;
  externalPostUrl: string | null;
  /** An `ErrorCategory`, or `missed_window`. Null for `post.published`. */
  errorCategory: string | null;
  /** ISO time the worker recorded the outcome. */
  occurredAt: string;
};

export type PublisherConfig = {
  paused: boolean;
  batchSize: number;
  timeBudgetMs: number;
  concurrency: number;
  lockSeconds: number;
  missedWindowHours: number;
};

export type PublisherDeps = {
  store: PublisherStore;
  getAdapter: (platform: PlatformId) => SocialAdapter;
  getAdapterContext: (ref: { socialAccountId: string; workspaceId: string }) => Promise<AdapterContext>;
  notify: typeof notify;
  logActivity: typeof logActivity;
  now: () => Date;
  /** Jitter source for retry delays, in [0, 1). */
  random: () => number;
  workerId: string;
  config: PublisherConfig;
  /** Test hook: sees every event `emitPostEvent` receives. */
  onPostEvent?: (event: PostPublishEvent) => void | Promise<void>;
};

export type PublishRunOptions = {
  trigger?: PublishRunTrigger;
  deps?: Partial<Omit<PublisherDeps, "config">> & { config?: Partial<PublisherConfig> };
};

/** A multi-step publish that never finishes is stopped after this many steps. */
export const MAX_CONTINUE_STEPS = 120;
/** "Publish now" and "Retry" run inside a user's request lifetime: they take new jobs only this long. */
export const INTERACTIVE_TIME_BUDGET_MS = 45_000;
/** `findRecentPost` looks a little before the first attempt, for clock differences. */
const FINGERPRINT_SKEW_MS = 2 * 60 * 1000;

export const NEEDS_VERIFICATION_MESSAGE =
  "The platform did not confirm whether this post was published. Check the account, then choose “Mark as published” or “Retry”.";
const WORKER_STOPPED_MESSAGE = "The publisher stopped before the result of this attempt was saved.";
const MISSING_MESSAGE = "The post or its account no longer exists, so it was not published.";
const STUCK_PROCESSING_MESSAGE =
  "The platform is still processing this post after a long time. Check the account before trying again.";

// ---------------------------------------------------------------------------
// AUTOMATION HOOK POINT
// ---------------------------------------------------------------------------

/**
 * The ONLY place "post published" and "post failed" leave the publisher.
 *
 * AUTOMATION HOOK: `enqueueAutomationEvent(event)` from `lib/automations/events.ts` is called
 * here (triggers "post published" / "post failed"). This runs once per variant outcome, after
 * the job row, the attempt row, the audit entry and the notifications were written. It must
 * not throw into the publisher: keep the try/catch.
 */
async function emitPostEvent(event: PostPublishEvent, deps: Pick<PublisherDeps, "onPostEvent">): Promise<void> {
  try {
    await deps.onPostEvent?.(event);
    // Triggers "post published" / "post failed" workflows. The entity is the
    // variant; the workspace id comes from the job row. Never throws.
    await enqueueAutomationEvent({
      type: event.type === "post.published" ? "post_published" : "post_failed",
      workspaceId: event.workspaceId,
      socialAccountId: event.socialAccountId,
      entityId: event.variantId,
      occurredAt: new Date(event.occurredAt),
      origin: "publisher",
      ...(event.errorCategory ? { payload: { errorCode: event.errorCategory } } : {}),
    });
  } catch (error) {
    logger.warn("publisher.post_event_failed", { type: event.type, jobId: event.jobId, error });
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function toJson(value: unknown): Json {
  // `redact` masks anything that looks like a credential; the round trip drops non-JSON values.
  return JSON.parse(JSON.stringify(redact(value) ?? null)) as Json;
}

/** PostgREST needs every argument by name; the generated types do not mark the nullable ones. */
function nullableArg<T>(value: T | null): T {
  return value as T;
}

function platformLabel(platform: string | null | undefined): string {
  if (!platform) return "the platform";
  return isPlatformId(platform) ? getPlatform(platform).displayName : platform;
}

function postLabel(details: JobDetails): string {
  return details.post?.title ? `“${details.post.title.slice(0, 80)}”` : "A post";
}

function accountLabel(details: JobDetails): string {
  const name = details.account?.displayName ?? "an account";
  return `${platformLabel(details.account?.platform ?? details.variant?.platform)} (${name})`;
}

/**
 * Per-account budget kept in `social_accounts.metadata.rate` (`{ remaining, resetAt }`).
 * Returns the reset time when the budget is used up and the reset is still ahead.
 */
export function readRateBudgetReset(metadata: unknown, now: Date): Date | null {
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) return null;
  const rate = (metadata as Record<string, unknown>).rate;
  if (typeof rate !== "object" || rate === null || Array.isArray(rate)) return null;
  const { remaining, resetAt } = rate as Record<string, unknown>;
  if (typeof remaining !== "number" || remaining > 0 || typeof resetAt !== "string") return null;
  const reset = new Date(resetAt);
  return Number.isNaN(reset.getTime()) || reset.getTime() <= now.getTime() ? null : reset;
}

function triggerFor(job: PublishJob, trigger: PublishRunTrigger): AttemptTrigger {
  if (trigger.kind === "publish_now" && trigger.postId === job.post_id) return "publish_now";
  if (trigger.kind === "manual_retry" && trigger.variantIds.includes(job.post_variant_id)) return "manual_retry";
  return "cron";
}

function errorFields(error: SocialApiError): Pick<AttemptOutcome, "httpStatus" | "errorCategory" | "errorCode" | "errorMessage" | "responseSummary"> {
  return {
    httpStatus: error.httpStatus,
    errorCategory: error.category,
    errorCode: error.code,
    errorMessage: error.message,
    responseSummary: error.toJSON(),
  };
}

function asPublishState(value: Json | null): PublishState | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as PublishState) : null;
}

/**
 * Runs `work` over `jobs` with at most `concurrency` at a time and never two jobs of the same
 * social account together. Stops starting jobs when `canStart()` turns false and resolves
 * with the jobs that were never started, after the running ones have finished.
 */
export async function runJobPool(
  jobs: readonly PublishJob[],
  options: { concurrency: number; canStart: () => boolean; work: (job: PublishJob) => Promise<void> },
): Promise<PublishJob[]> {
  const pending = [...jobs];
  const unstarted: PublishJob[] = [];
  const busyAccounts = new Set<string>();
  let active = 0;

  return new Promise((resolve) => {
    const pump = () => {
      if (pending.length > 0 && !options.canStart()) unstarted.push(...pending.splice(0));
      while (active < options.concurrency && pending.length > 0) {
        const index = pending.findIndex((job) => !busyAccounts.has(job.social_account_id));
        if (index === -1) break;
        const [job] = pending.splice(index, 1);
        if (!job) break;
        busyAccounts.add(job.social_account_id);
        active += 1;
        void options
          .work(job)
          .catch(() => undefined)
          .finally(() => {
            busyAccounts.delete(job.social_account_id);
            active -= 1;
            pump();
          });
      }
      if (active === 0 && pending.length === 0) resolve(unstarted);
    };
    pump();
  });
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

type RunStats = {
  missed: number;
  claimed: number;
  published: number;
  alreadyPublished: number;
  continued: number;
  retried: number;
  failed: number;
  needsVerification: number;
  deferred: number;
  released: number;
  errors: number;
};

type RunState = {
  deps: PublisherDeps;
  trigger: PublishRunTrigger;
  stats: RunStats;
  managers: Map<string, Promise<string[]>>;
};

function resolveDeps(options: PublishRunOptions): PublisherDeps {
  const overrides = options.deps ?? {};
  const interactive = options.trigger !== undefined && options.trigger.kind !== "cron";
  const budgetMs = env.PUBLISH_TIME_BUDGET_SECONDS * 1000;
  return {
    store: overrides.store ?? createPublisherStore(createAdminClient()),
    getAdapter: overrides.getAdapter ?? ((platform) => getAdapter(platform)),
    getAdapterContext: overrides.getAdapterContext ?? ((ref) => getAdapterContext(ref)),
    notify: overrides.notify ?? notify,
    logActivity: overrides.logActivity ?? logActivity,
    now: overrides.now ?? (() => new Date()),
    random: overrides.random ?? Math.random,
    workerId: overrides.workerId ?? `publisher-${randomUUID()}`,
    onPostEvent: overrides.onPostEvent,
    config: {
      paused: env.PUBLISHING_PAUSED,
      batchSize: env.PUBLISH_BATCH_SIZE,
      timeBudgetMs: interactive ? Math.min(budgetMs, INTERACTIVE_TIME_BUDGET_MS) : budgetMs,
      concurrency: PUBLISH_DEFAULTS.concurrency,
      lockSeconds: PUBLISH_DEFAULTS.lockSeconds,
      missedWindowHours: Math.round(SCHEDULING_LIMITS.missedWindowSeconds / 3600),
      ...overrides.config,
    },
  };
}

/**
 * The `publish-due-posts` job. Safe to run twice at the same time and safe to be killed at
 * any point. Problems of one job never stop the others; only a failure to reach the database
 * at all (reconciliation or claim) throws, so the heartbeat shows the run as failed.
 */
export async function runPublishDuePosts(ctx: CronJobContext, options: PublishRunOptions = {}): Promise<CronJobStats> {
  const deps = resolveDeps(options);
  const run: RunState = {
    deps,
    trigger: options.trigger ?? { kind: "cron" },
    managers: new Map(),
    stats: {
      missed: 0,
      claimed: 0,
      published: 0,
      alreadyPublished: 0,
      continued: 0,
      retried: 0,
      failed: 0,
      needsVerification: 0,
      deferred: 0,
      released: 0,
      errors: 0,
    },
  };
  const { store, config } = deps;

  if (config.paused) {
    logger.warn("publisher.paused", { runId: ctx.runId });
    return { paused: true, ...run.stats, stoppedEarly: false };
  }

  // Reconciliation: jobs that waited past their window are failed instead of published late.
  const missed = await store.failMissedJobs(config.missedWindowHours);
  for (const job of missed) {
    run.stats.missed += 1;
    try {
      await reportMissed(run, job);
    } catch (error) {
      run.stats.errors += 1;
      logger.error("publisher.missed_report_failed", { jobId: job.id, error });
    }
  }

  let stoppedEarly = false;
  if (ctx.elapsedMs() < config.timeBudgetMs) {
    const jobs = await store.claimDueJobs(config.batchSize, deps.workerId, config.lockSeconds);
    run.stats.claimed = jobs.length;

    const unstarted = await runJobPool(jobs, {
      concurrency: config.concurrency,
      canStart: () => ctx.elapsedMs() < config.timeBudgetMs,
      work: async (job) => {
        try {
          await publishJob(run, job);
        } catch (error) {
          // The job stays `processing`; it is reclaimed when its lock expires and then
          // handled by the rules at the top of this file.
          run.stats.errors += 1;
          logger.error("publisher.job_crashed", { jobId: job.id, workspaceId: job.workspace_id, error });
        }
      },
    });

    if (unstarted.length > 0) {
      stoppedEarly = true;
      try {
        run.stats.released = await store.releaseJobs(
          unstarted.map((job) => job.id),
          deps.workerId,
        );
      } catch (error) {
        run.stats.errors += 1;
        logger.error("publisher.release_failed", { count: unstarted.length, error });
      }
    }
  } else {
    stoppedEarly = true;
  }

  return { paused: false, ...run.stats, stoppedEarly };
}

/**
 * Runs the publisher once after the current response was sent ("Publish now", "Retry").
 * Same code path as the cron route, with a heartbeat row. Call it from a Server Action.
 */
export function schedulePublishRun(trigger: PublishRunTrigger): void {
  after(() => runCronJob("publish-due-posts", randomUUID(), (ctx) => runPublishDuePosts(ctx, { trigger })));
}

// ---------------------------------------------------------------------------
// One job
// ---------------------------------------------------------------------------

async function publishJob(run: RunState, job: PublishJob): Promise<void> {
  const { deps } = run;
  const { store } = deps;
  const trigger = triggerFor(job, run.trigger);
  const details = await store.loadJobDetails(job);
  const { post, variant, account } = details;

  // (a) Already published: close the job without calling the platform.
  if (variant?.externalPostId) {
    await store.completeJob(job, variant.externalPostId, variant.externalPostUrl);
    run.stats.alreadyPublished += 1;
    await afterPublished(run, job, details, variant.externalPostId, variant.externalPostUrl);
    return;
  }

  const history = await store.getAttemptHistory(job);
  const nextAttempt = (requestSummary: Record<string, unknown>): NewAttempt => ({
    attemptNumber: history.lastAttemptNumber + 1,
    trigger,
    requestSummary,
  });

  // (b) An earlier attempt got an id from the platform but the job row was not closed.
  if (history.recorded) {
    await store.completeJob(job, history.recorded.externalPostId, history.recorded.externalPostUrl);
    run.stats.alreadyPublished += 1;
    await afterPublished(run, job, details, history.recorded.externalPostId, history.recorded.externalPostUrl);
    return;
  }

  // (c) An earlier attempt has no recorded outcome: it may have been sent. Never retry blindly.
  if (history.unresolved) {
    await store.closeUnfinishedAttempts(job, WORKER_STOPPED_MESSAGE);
    await verifyOutcome(run, job, details, history, nextAttempt({ step: "verify", reason: "reclaimed" }));
    return;
  }

  if (!post || !variant || !account || post.deletedAt !== null || !isPlatformId(account.platform)) {
    const error = new SocialApiError({ category: "validation", code: "post_unavailable", message: MISSING_MESSAGE });
    const record = (outcome: AttemptOutcome) => store.recordAttempt(job, nextAttempt({ step: "prepare" }), outcome);
    await settleFailure(run, job, details, { kind: "permanent", error, issues: [] }, record, 0);
    return;
  }

  if (history.continuedCount >= MAX_CONTINUE_STEPS) {
    const error = new SocialApiError({
      category: "platform",
      platform: account.platform,
      code: "processing_timeout",
      message: STUCK_PROCESSING_MESSAGE,
    });
    // The platform holds something half-made: a person has to look, a retry could duplicate it.
    await store.recordAttempt(job, nextAttempt({ step: "prepare" }), { status: "unknown", durationMs: 0, ...errorFields(error) });
    await stopForVerification(run, job, details, STUCK_PROCESSING_MESSAGE);
    return;
  }

  // Rate budget of the account: wait for the reset without calling the platform.
  const rateReset = readRateBudgetReset(account.metadata, deps.now());
  if (rateReset) {
    await store.continueJob(job, asPublishState(job.platform_state), rateReset);
    run.stats.deferred += 1;
    return;
  }

  // Prepare: adapter, a usable token, the input with fresh media URLs. Nothing is sent yet.
  const preparedAt = deps.now().getTime();
  let adapter: SocialAdapter;
  let adapterContext: AdapterContext;
  let input: PublishInput;
  try {
    adapter = deps.getAdapter(account.platform);
    adapterContext = await deps.getAdapterContext({ socialAccountId: job.social_account_id, workspaceId: job.workspace_id });
    input = await buildPublishInput({
      variant,
      post,
      media: details.media,
      idempotencyKey: job.idempotency_key,
      signUrl: (bucket, path, ttl) => store.signMediaUrl(job.workspace_id, bucket, path, ttl),
    });
  } catch (error) {
    const socialError =
      error instanceof PublishInputError
        ? new SocialApiError({ category: error.category, platform: account.platform, code: error.code, message: error.message })
        : toSocialApiError(error, account.platform);
    // Nothing was sent, so "no answer" cannot mean "maybe published" here.
    const classified = classifyPublishError(socialError, deps.now());
    const outcome: FailureOutcome =
      classified.kind === "retryable" || classified.kind === "permanent"
        ? classified
        : { kind: "retryable", error: socialError, retryAt: null };
    const record = (result: AttemptOutcome) => store.recordAttempt(job, nextAttempt({ step: "prepare" }), result);
    await settleFailure(run, job, details, outcome, record, deps.now().getTime() - preparedAt);
    return;
  }

  const state = asPublishState(job.platform_state);
  const attemptId = await store.startAttempt(
    job,
    nextAttempt({ step: "publish", resumed: state !== null, ...summarizePublishInput(input) }),
  );
  if (attemptId === null) {
    // Without the attempt row a crash could not be told from "never sent". Do not publish now.
    await store.continueJob(job, state, new Date(deps.now().getTime() + 60_000));
    run.stats.deferred += 1;
    return;
  }

  const startedAt = deps.now().getTime();
  const outcome = await runPublishStep(adapter, adapterContext, input, state);
  const durationMs = deps.now().getTime() - startedAt;
  const finish = (result: AttemptOutcome) => store.finishAttempt(job, attemptId, result);

  switch (outcome.kind) {
    case "done": {
      let stateError: unknown = null;
      try {
        await store.completeJob(job, outcome.externalPostId, outcome.externalPostUrl);
      } catch (error) {
        stateError = error;
      }
      // Written even when the job row could not be closed: the next run then closes it from
      // this row (rule b) instead of publishing again.
      await finish({
        status: "succeeded",
        durationMs,
        externalPostId: outcome.externalPostId,
        responseSummary: { external_post_id: outcome.externalPostId, external_post_url: outcome.externalPostUrl },
      });
      if (stateError) throw stateError;
      run.stats.published += 1;
      await afterPublished(run, job, details, outcome.externalPostId, outcome.externalPostUrl);
      return;
    }
    case "continue": {
      const next = new Date(deps.now().getTime() + Math.max(outcome.retryAfterSeconds, 0) * 1000);
      await store.continueJob(job, outcome.state, next);
      await finish({
        status: "continued",
        durationMs,
        responseSummary: { retry_after_seconds: outcome.retryAfterSeconds, state_keys: Object.keys(outcome.state).sort() },
      });
      run.stats.continued += 1;
      return;
    }
    case "unknown_outcome": {
      // (d) Sent, no answer. The post may be public.
      await finish({ status: "unknown", durationMs, ...errorFields(outcome.error), errorCategory: "unknown" });
      await verifyOutcome(
        run,
        job,
        details,
        { ...history, firstStartedAt: history.firstStartedAt ?? new Date(startedAt).toISOString() },
        { attemptNumber: history.lastAttemptNumber + 2, trigger, requestSummary: { step: "verify", reason: "no_answer" } },
      );
      return;
    }
    default:
      await settleFailure(run, job, details, outcome, finish, durationMs);
  }
}

type FailureOutcome = Extract<PublishOutcome, { kind: "retryable" | "permanent" }>;

/** `retryable` and `permanent` outcomes: retry later or fail for good, then record and tell. */
async function settleFailure(
  run: RunState,
  job: PublishJob,
  details: JobDetails,
  outcome: FailureOutcome,
  writeAttempt: (result: AttemptOutcome) => Promise<void>,
  durationMs: number,
): Promise<void> {
  const { deps } = run;
  const now = deps.now();
  const category = outcome.error.category;

  let retryAt: Date | null = null;
  if (outcome.kind === "retryable") {
    const decision = getRetryDecision({
      category,
      attempt: job.attempt_count,
      resetAt: outcome.retryAt,
      maxAttempts: job.max_attempts,
      now,
      random: deps.random,
    });
    if (decision.retry) {
      // The platform's own wait (Retry-After, reset time) is honoured when it is longer.
      retryAt = outcome.retryAt && outcome.retryAt.getTime() > decision.retryAt.getTime() ? outcome.retryAt : decision.retryAt;
    }
  }

  let status: "retry_wait" | "failed" = "failed";
  let stateError: unknown = null;
  try {
    status = await deps.store.failJob(job, category, outcome.error.message, retryAt);
  } catch (error) {
    stateError = error;
  }
  // The outcome is known (nothing was published), so the attempt is closed either way: a
  // reclaimed job then simply tries again.
  await writeAttempt({
    status: (stateError ? retryAt !== null : status === "retry_wait") ? "failed_retryable" : "failed_permanent",
    durationMs,
    ...errorFields(outcome.error),
    responseSummary: { ...outcome.error.toJSON(), retry_at: retryAt?.toISOString() ?? null },
  });
  if (stateError) throw stateError;

  if (status === "retry_wait") {
    run.stats.retried += 1;
    return;
  }
  run.stats.failed += 1;
  await afterFailed(run, job, details, category, outcome.error.message);
}

/**
 * The outcome of an attempt is unknown. Ask the platform; when it cannot say, stop and ask a
 * person. Records one attempt row for the check.
 */
async function verifyOutcome(
  run: RunState,
  job: PublishJob,
  details: JobDetails,
  history: AttemptHistory,
  attempt: NewAttempt,
): Promise<void> {
  const { deps } = run;
  const startedAt = deps.now().getTime();
  const { variant, post, account } = details;

  let found: { externalPostId: string; externalPostUrl: string | null } | null = null;
  let lookupError: SocialApiError | null = null;
  let lookedUp = false;
  if (variant && post && account && isPlatformId(account.platform)) {
    try {
      const adapter = deps.getAdapter(account.platform);
      if (adapter.findRecentPost) {
        const adapterContext = await deps.getAdapterContext({
          socialAccountId: job.social_account_id,
          workspaceId: job.workspace_id,
        });
        const options =
          typeof variant.platformOptions === "object" && variant.platformOptions !== null
            ? (variant.platformOptions as Record<string, unknown>)
            : {};
        const notBefore = new Date(
          (history.firstStartedAt ? new Date(history.firstStartedAt).getTime() : startedAt) - FINGERPRINT_SKEW_MS,
        );
        const match = await adapter.findRecentPost(adapterContext, {
          text: variant.content ?? post.content,
          title: typeof options.title === "string" ? options.title : null,
          notBefore,
          state: asPublishState(job.platform_state),
        });
        lookedUp = true;
        if (match) found = { externalPostId: match.externalPostId, externalPostUrl: match.externalPostUrl };
      }
    } catch (error) {
      lookupError = toSocialApiError(error, account.platform);
    }
  }
  const durationMs = deps.now().getTime() - startedAt;

  if (found) {
    let stateError: unknown = null;
    try {
      await deps.store.completeJob(job, found.externalPostId, found.externalPostUrl);
    } catch (error) {
      stateError = error;
    }
    await deps.store.recordAttempt(job, attempt, {
      status: "succeeded",
      durationMs,
      externalPostId: found.externalPostId,
      responseSummary: { verified: true, external_post_id: found.externalPostId, external_post_url: found.externalPostUrl },
    });
    if (stateError) throw stateError;
    run.stats.published += 1;
    await afterPublished(run, job, details, found.externalPostId, found.externalPostUrl);
    return;
  }

  await deps.store.recordAttempt(job, attempt, {
    status: "unknown",
    durationMs,
    errorCategory: "unknown",
    errorCode: lookupError?.code ?? (lookedUp ? "not_found_on_platform" : "cannot_verify"),
    errorMessage: NEEDS_VERIFICATION_MESSAGE,
    httpStatus: lookupError?.httpStatus ?? null,
    responseSummary: { verified: false, looked_up: lookedUp, lookup_error: lookupError?.toJSON() ?? null },
  });
  await stopForVerification(run, job, details, NEEDS_VERIFICATION_MESSAGE);
}

async function stopForVerification(run: RunState, job: PublishJob, details: JobDetails, message: string): Promise<void> {
  const { deps } = run;
  await deps.store.markNeedsVerification(job, message);
  run.stats.needsVerification += 1;

  await deps.logActivity(
    { workspaceId: job.workspace_id, actorId: null, actorType: "system" },
    "post.needs_verification",
    { type: "post", id: job.post_id },
    { job_id: job.id, variant_id: job.post_variant_id, platform: details.account?.platform ?? null },
  );
  await deps.notify(await audience(run, job, details, true), {
    workspaceId: job.workspace_id,
    type: "post.needs_verification",
    severity: "warning",
    title: `${postLabel(details)} may or may not be on ${accountLabel(details)}`,
    body: message,
    entityType: "post",
    entityId: job.post_id,
    actionUrl: details.workspaceSlug ? routes.workspace(details.workspaceSlug).post(job.post_id) : null,
    dedupeKey: `post.needs_verification:${job.id}`,
    email: true,
  });
}

// ---------------------------------------------------------------------------
// After an outcome: audit, notifications, automation event
// ---------------------------------------------------------------------------

async function audience(run: RunState, job: PublishJob, details: JobDetails, withManagers: boolean): Promise<string[]> {
  const ids = new Set<string>();
  if (job.created_by) ids.add(job.created_by);
  if (details.post?.authorId) ids.add(details.post.authorId);
  if (withManagers) {
    let managers = run.managers.get(job.workspace_id);
    if (!managers) {
      managers = run.deps.store.listManagers(job.workspace_id).catch(() => []);
      run.managers.set(job.workspace_id, managers);
    }
    for (const id of await managers) ids.add(id);
  }
  return [...ids];
}

async function readPostStatus(run: RunState, job: PublishJob): Promise<string | null> {
  try {
    return await run.deps.store.getPostStatus(job.workspace_id, job.post_id);
  } catch {
    return null;
  }
}

async function afterPublished(
  run: RunState,
  job: PublishJob,
  details: JobDetails,
  externalPostId: string,
  externalPostUrl: string | null,
): Promise<void> {
  const { deps } = run;
  const postStatus = await readPostStatus(run, job);
  const actionUrl = details.workspaceSlug ? routes.workspace(details.workspaceSlug).post(job.post_id) : null;

  await deps.logActivity(
    { workspaceId: job.workspace_id, actorId: null, actorType: "system" },
    "post.published",
    { type: "post", id: job.post_id },
    { job_id: job.id, variant_id: job.post_variant_id, platform: details.account?.platform ?? null, post_status: postStatus },
  );

  if (postStatus === "published") {
    // Optional: follows each user's "Publishing" notification switches.
    await deps.notify(await audience(run, job, details, false), {
      workspaceId: job.workspace_id,
      type: "post.published",
      severity: "success",
      title: `${postLabel(details)} was published`,
      entityType: "post",
      entityId: job.post_id,
      actionUrl,
      dedupeKey: `post.published:${job.post_id}`,
    });
  } else if (postStatus === "partially_published") {
    await notifyPartial(run, job, details, actionUrl);
  }

  await emitPostEvent(
    {
      type: "post.published",
      workspaceId: job.workspace_id,
      postId: job.post_id,
      variantId: job.post_variant_id,
      socialAccountId: job.social_account_id,
      platform: details.account?.platform ?? details.variant?.platform ?? null,
      jobId: job.id,
      postStatus,
      externalPostId,
      externalPostUrl,
      errorCategory: null,
      occurredAt: deps.now().toISOString(),
    },
    deps,
  );
}

async function notifyPartial(run: RunState, job: PublishJob, details: JobDetails, actionUrl: string | null): Promise<void> {
  await run.deps.notify(await audience(run, job, details, true), {
    workspaceId: job.workspace_id,
    type: "post.partially_published",
    severity: "warning",
    title: `${postLabel(details)} was published to some accounts only`,
    body: "At least one account could not be published to. Open the post to see the reason and retry.",
    entityType: "post",
    entityId: job.post_id,
    actionUrl,
    dedupeKey: `post.partially_published:${job.post_id}`,
    email: true,
  });
}

async function afterFailed(
  run: RunState,
  job: PublishJob,
  details: JobDetails,
  category: ErrorCategory | "missed_window",
  message: string,
): Promise<void> {
  const { deps } = run;
  const postStatus = await readPostStatus(run, job);
  const actionUrl = details.workspaceSlug ? routes.workspace(details.workspaceSlug).post(job.post_id) : null;
  const missed = category === "missed_window";

  await deps.logActivity(
    { workspaceId: job.workspace_id, actorId: null, actorType: "system" },
    missed ? "post.publish_missed" : "post.publish_failed",
    { type: "post", id: job.post_id },
    {
      job_id: job.id,
      variant_id: job.post_variant_id,
      platform: details.account?.platform ?? null,
      category,
      attempts: job.attempt_count,
      post_status: postStatus,
    },
  );

  if (missed) {
    await deps.notify(await audience(run, job, details, true), {
      workspaceId: job.workspace_id,
      type: "post.missed_window",
      severity: "error",
      title: `${postLabel(details)} was not published to ${accountLabel(details)}: its time has passed`,
      body: "The scheduled time passed before the post could be published, so it was stopped instead of going out late. Open the post to retry or reschedule.",
      entityType: "post",
      entityId: job.post_id,
      actionUrl,
      dedupeKey: `post.missed_window:${job.id}`,
      email: true,
    });
  } else if (postStatus === "partially_published") {
    await notifyPartial(run, job, details, actionUrl);
  } else {
    await deps.notify(await audience(run, job, details, true), {
      workspaceId: job.workspace_id,
      type: "post.failed",
      severity: "error",
      title: `${postLabel(details)} could not be published to ${accountLabel(details)}`,
      body: sanitizeErrorText(message),
      entityType: "post",
      entityId: job.post_id,
      actionUrl,
      dedupeKey: `post.failed:${job.id}`,
      email: true,
    });
  }

  if (category === "auth" && details.account) {
    // Same key as the refresh-tokens job, so one reconnect episode gives one notification.
    const episode = await deps.store.getCredentialEpisode(job.workspace_id, job.social_account_id).catch(() => null);
    let managers = run.managers.get(job.workspace_id);
    if (!managers) {
      managers = deps.store.listManagers(job.workspace_id).catch(() => []);
      run.managers.set(job.workspace_id, managers);
    }
    await deps.notify(await managers, {
      workspaceId: job.workspace_id,
      type: "account.needs_reauth",
      severity: "error",
      title: `${platformLabel(details.account.platform)} ${details.account.displayName} needs to be reconnected`,
      body: "The platform no longer accepts the saved login. Posts for this account are paused until an owner or admin reconnects it.",
      entityType: "social_account",
      entityId: details.account.id,
      actionUrl: details.workspaceSlug ? routes.workspace(details.workspaceSlug).accounts() : null,
      dedupeKey: `account.needs_reauth:${details.account.id}:${episode ?? "unknown"}`,
      email: true,
    });
  }

  await emitPostEvent(
    {
      type: "post.failed",
      workspaceId: job.workspace_id,
      postId: job.post_id,
      variantId: job.post_variant_id,
      socialAccountId: job.social_account_id,
      platform: details.account?.platform ?? details.variant?.platform ?? null,
      jobId: job.id,
      postStatus,
      externalPostId: null,
      externalPostUrl: null,
      errorCategory: category,
      occurredAt: deps.now().toISOString(),
    },
    deps,
  );
}

async function reportMissed(run: RunState, job: PublishJob): Promise<void> {
  const details = await run.deps.store.loadJobDetails(job);
  await afterFailed(
    run,
    job,
    details,
    "missed_window",
    job.last_error_message ?? "The scheduled time passed before the post could be published.",
  );
}

// ---------------------------------------------------------------------------
// Supabase store (secret key). Every statement is filtered by the job's workspace id.
// ---------------------------------------------------------------------------

function rpcFailure(name: string, error: { code?: string; message?: string; details?: string | null }): Error {
  logger.error("publisher.rpc_failed", { rpc: name, code: error.code ?? null, reason: error.message ?? null, details: error.details ?? null });
  return new Error(`Database function ${name} failed.`);
}

function finishedColumns(outcome: AttemptOutcome, finishedAt: string) {
  return {
    status: outcome.status,
    finished_at: finishedAt,
    duration_ms: Math.max(0, Math.round(outcome.durationMs)),
    http_status: outcome.httpStatus ?? null,
    error_category: outcome.errorCategory ?? null,
    error_code: outcome.errorCode ? outcome.errorCode.slice(0, 200) : null,
    error_message: outcome.errorMessage ? sanitizeErrorText(outcome.errorMessage) : null,
    response_summary: outcome.responseSummary ? toJson(outcome.responseSummary) : null,
    external_post_id: outcome.externalPostId ?? null,
  };
}

export function createPublisherStore(admin: AdminSupabaseClient): PublisherStore {
  return {
    async failMissedJobs(defaultHours) {
      const { data, error } = await admin.rpc("fail_missed_publish_jobs", { p_default_hours: defaultHours });
      if (error) throw rpcFailure("fail_missed_publish_jobs", error);
      return data ?? [];
    },

    async claimDueJobs(batchSize, workerId, lockSeconds) {
      const { data, error } = await admin.rpc("claim_due_publish_jobs", {
        p_batch_size: batchSize,
        p_worker_id: workerId,
        p_lock_seconds: lockSeconds,
      });
      if (error) throw rpcFailure("claim_due_publish_jobs", error);
      return data ?? [];
    },

    async releaseJobs(jobIds, workerId) {
      if (jobIds.length === 0) return 0;
      const { data, error } = await admin.rpc("release_publish_jobs", { p_job_ids: [...jobIds], p_worker_id: workerId });
      if (error) throw rpcFailure("release_publish_jobs", error);
      return typeof data === "number" ? data : 0;
    },

    async loadJobDetails(job) {
      const workspaceId = job.workspace_id;
      const [workspace, post, variant, account, media] = await Promise.all([
        admin.from("workspaces").select("slug").eq("id", workspaceId).maybeSingle(),
        admin
          .from("posts")
          .select("id, title, content, link_url, status, author_id, deleted_at")
          .eq("workspace_id", workspaceId)
          .eq("id", job.post_id)
          .maybeSingle(),
        admin
          .from("post_variants")
          .select("id, content, platform_options, platform, status, external_post_id, external_post_url")
          .eq("workspace_id", workspaceId)
          .eq("id", job.post_variant_id)
          .maybeSingle(),
        admin
          .from("social_accounts")
          .select("id, platform, display_name, username, status, metadata")
          .eq("workspace_id", workspaceId)
          .eq("id", job.social_account_id)
          .maybeSingle(),
        admin
          .from("post_media")
          .select("post_variant_id, position, alt_text, media_asset_id")
          .eq("workspace_id", workspaceId)
          .eq("post_id", job.post_id)
          .order("position", { ascending: true }),
      ]);
      const failed = workspace.error ?? post.error ?? variant.error ?? account.error ?? media.error;
      if (failed) throw rpcFailure("load_job_details", failed);

      const assetIds = [...new Set((media.data ?? []).map((item) => item.media_asset_id))];
      const assets =
        assetIds.length === 0
          ? { data: [], error: null }
          : await admin
              .from("media_assets")
              .select("id, bucket, storage_path, mime_type, kind, size_bytes, width, height, duration_ms, alt_text, status, deleted_at")
              .eq("workspace_id", workspaceId)
              .in("id", assetIds);
      if (assets.error) throw rpcFailure("load_job_media", assets.error);
      const assetsById = new Map((assets.data ?? []).map((asset) => [asset.id, asset]));

      return {
        workspaceSlug: workspace.data?.slug ?? null,
        post: post.data
          ? {
              id: post.data.id,
              title: post.data.title,
              content: post.data.content,
              linkUrl: post.data.link_url,
              status: post.data.status,
              authorId: post.data.author_id,
              deletedAt: post.data.deleted_at,
            }
          : null,
        variant: variant.data
          ? {
              id: variant.data.id,
              content: variant.data.content,
              platformOptions: variant.data.platform_options,
              platform: variant.data.platform,
              status: variant.data.status,
              externalPostId: variant.data.external_post_id,
              externalPostUrl: variant.data.external_post_url,
            }
          : null,
        account: account.data
          ? {
              id: account.data.id,
              platform: account.data.platform,
              displayName: account.data.display_name,
              username: account.data.username,
              status: account.data.status,
              metadata: account.data.metadata,
            }
          : null,
        media: (media.data ?? []).map((item) => {
          const asset = assetsById.get(item.media_asset_id);
          return {
            postVariantId: item.post_variant_id,
            position: item.position,
            altText: item.alt_text,
            asset: asset
              ? {
                  bucket: asset.bucket,
                  storagePath: asset.storage_path,
                  mimeType: asset.mime_type,
                  kind: asset.kind,
                  sizeBytes: asset.size_bytes,
                  width: asset.width,
                  height: asset.height,
                  durationMs: asset.duration_ms,
                  altText: asset.alt_text,
                  status: asset.status,
                  deletedAt: asset.deleted_at,
                }
              : null,
          };
        }),
      };
    },

    async getAttemptHistory(job) {
      const { data, error } = await admin
        .from("publishing_attempts")
        .select("attempt_number, status, started_at, finished_at, external_post_id, response_summary")
        .eq("workspace_id", job.workspace_id)
        .eq("scheduled_post_id", job.id)
        .order("attempt_number", { ascending: true })
        .limit(1000);
      if (error) throw rpcFailure("read_attempt_history", error);
      const rows = data ?? [];
      const last = rows.at(-1);
      const succeeded = rows.find((row) => row.status === "succeeded" && row.external_post_id);
      const summary = succeeded?.response_summary;
      const url =
        typeof summary === "object" && summary !== null && !Array.isArray(summary) && typeof summary.external_post_url === "string"
          ? summary.external_post_url
          : null;
      return {
        lastAttemptNumber: last?.attempt_number ?? 0,
        unresolved:
          last !== undefined && (last.finished_at === null || last.status === "started" || last.status === "unknown"),
        firstStartedAt: rows[0]?.started_at ?? null,
        continuedCount: rows.filter((row) => row.status === "continued").length,
        recorded: succeeded?.external_post_id ? { externalPostId: succeeded.external_post_id, externalPostUrl: url } : null,
      };
    },

    async startAttempt(job, attempt) {
      const { data, error } = await admin
        .from("publishing_attempts")
        .insert({
          workspace_id: job.workspace_id,
          scheduled_post_id: job.id,
          post_variant_id: job.post_variant_id,
          social_account_id: job.social_account_id,
          attempt_number: attempt.attemptNumber,
          trigger: attempt.trigger,
          status: "started",
          request_summary: toJson(attempt.requestSummary),
        })
        .select("id")
        .single();
      if (error) {
        logger.error("publisher.attempt_start_failed", { jobId: job.id, code: error.code, reason: error.message });
        return null;
      }
      return data.id;
    },

    async finishAttempt(job, attemptId, outcome) {
      const { error } = await admin
        .from("publishing_attempts")
        .update(finishedColumns(outcome, new Date().toISOString()))
        .eq("workspace_id", job.workspace_id)
        .eq("id", attemptId);
      if (error) logger.error("publisher.attempt_finish_failed", { jobId: job.id, code: error.code, reason: error.message });
    },

    async recordAttempt(job, attempt, outcome) {
      const finishedAt = new Date();
      const { error } = await admin.from("publishing_attempts").insert({
        workspace_id: job.workspace_id,
        scheduled_post_id: job.id,
        post_variant_id: job.post_variant_id,
        social_account_id: job.social_account_id,
        attempt_number: attempt.attemptNumber,
        trigger: attempt.trigger,
        started_at: new Date(finishedAt.getTime() - Math.max(0, outcome.durationMs)).toISOString(),
        request_summary: toJson(attempt.requestSummary),
        ...finishedColumns(outcome, finishedAt.toISOString()),
      });
      if (error) logger.error("publisher.attempt_record_failed", { jobId: job.id, code: error.code, reason: error.message });
    },

    async closeUnfinishedAttempts(job, message) {
      const { error } = await admin
        .from("publishing_attempts")
        .update({ status: "unknown", finished_at: new Date().toISOString(), error_category: "unknown", error_message: message })
        .eq("workspace_id", job.workspace_id)
        .eq("scheduled_post_id", job.id)
        .is("finished_at", null);
      if (error) logger.error("publisher.attempt_close_failed", { jobId: job.id, code: error.code, reason: error.message });
    },

    async completeJob(job, externalPostId, externalPostUrl) {
      const { error } = await admin.rpc("complete_publish_job", {
        p_job_id: job.id,
        p_external_post_id: externalPostId,
        p_external_post_url: nullableArg(externalPostUrl),
      });
      if (error) throw rpcFailure("complete_publish_job", error);
    },

    async failJob(job, category, message, retryAt) {
      const { data, error } = await admin.rpc("fail_publish_job", {
        p_job_id: job.id,
        p_category: category,
        p_message: sanitizeErrorText(message),
        p_retry_at: nullableArg(retryAt ? retryAt.toISOString() : null),
      });
      if (error) throw rpcFailure("fail_publish_job", error);
      return data === "retry_wait" ? "retry_wait" : "failed";
    },

    async continueJob(job, state, nextAttemptAt) {
      const { error } = await admin.rpc("continue_publish_job", {
        p_job_id: job.id,
        p_platform_state: state === null ? null : toJson(state),
        p_next_attempt_at: nextAttemptAt.toISOString(),
      });
      if (error) throw rpcFailure("continue_publish_job", error);
    },

    async markNeedsVerification(job, message) {
      const { error } = await admin.rpc("mark_publish_job_needs_verification", { p_job_id: job.id, p_message: message });
      if (error) throw rpcFailure("mark_publish_job_needs_verification", error);
    },

    async signMediaUrl(workspaceId, bucket, storagePath, expiresInSeconds) {
      // Files live under "<workspace id>/…": never sign a path of another workspace.
      if (!storagePath.startsWith(`${workspaceId}/`)) return null;
      const { data, error } = await admin.storage.from(bucket).createSignedUrl(storagePath, expiresInSeconds);
      if (error || !data?.signedUrl) {
        logger.warn("publisher.media_sign_failed", { workspaceId, bucket });
        return null;
      }
      return data.signedUrl;
    },

    async getPostStatus(workspaceId, postId) {
      const { data, error } = await admin.from("posts").select("status").eq("workspace_id", workspaceId).eq("id", postId).maybeSingle();
      if (error) throw rpcFailure("read_post_status", error);
      return data?.status ?? null;
    },

    async listManagers(workspaceId) {
      const { data, error } = await admin
        .from("workspace_members")
        .select("user_id")
        .eq("workspace_id", workspaceId)
        .eq("status", "active")
        .in("role", ["owner", "admin"]);
      if (error) throw rpcFailure("list_managers", error);
      return (data ?? []).map((member) => member.user_id);
    },

    async getCredentialEpisode(workspaceId, socialAccountId) {
      const { data, error } = await admin
        .from("social_account_credentials")
        .select("last_refreshed_at, created_at")
        .eq("workspace_id", workspaceId)
        .eq("social_account_id", socialAccountId)
        .maybeSingle();
      if (error) return null;
      return data?.last_refreshed_at ?? data?.created_at ?? null;
    },
  };
}

/** Narrowing helper for rows read back from the database. */
export function asErrorCategory(value: string | null): ErrorCategory | null {
  return isErrorCategory(value) ? value : null;
}
