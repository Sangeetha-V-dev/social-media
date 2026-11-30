import "server-only";

import { z } from "zod";

import { purgeDeletedMedia, reapStuckUploads } from "@/features/media/worker";
import type { CronJobContext, CronJobStats } from "@/lib/cron/run-job";
import { logger } from "@/lib/logger";
import { createAdminClient, type AdminSupabaseClient } from "@/lib/supabase/admin";

/**
 * The daily cleanup job (/api/cron/cleanup, 04:00 UTC). docs/DATABASE_SCHEMA.md section 10.
 *
 * Three steps. Each one starts only while the time budget lasts, runs on its own (a step
 * that fails is reported and the others still run) and reports its counters:
 *
 * 1. `retention`: the `run_retention_cleanup` database function. It expires invitations and
 *    AI suggestions and deletes old `oauth_states`, rate-limit counters, webhook events,
 *    publishing attempts, automation runs, job heartbeats, activity logs and extension logs.
 *    `oauth_states` rows are deleted only a day after their `expires_at`, never before it:
 *    a pending account selection keeps its tokens on that row and moves `expires_at`
 *    forward. Nothing in this file touches that table.
 * 2. `media`: files and rows of assets soft-deleted more than 30 days ago, and their storage
 *    quota (see `purgeDeletedMedia` for how the quota is given back exactly once).
 * 3. `uploads`: uploads abandoned for more than 24 hours, with their partial files.
 *
 * Idempotent: every step can run twice, or overlap with itself, without doing anything twice.
 *
 * Not done here: hard-deleting workspaces 30 days after they were deleted.
 */

/** Stop starting new work after this long; the route allows 300 seconds. */
const TIME_BUDGET_MS = 240_000;

export type CleanupDeps = {
  admin?: AdminSupabaseClient;
  now?: () => Date;
};

/** `run_retention_cleanup` answers `{ "<what>_deleted": <count or null>, ... }`. */
const retentionResultSchema = z.record(z.string(), z.number().nullable());

const STEP_NAMES = ["retention", "media", "uploads"] as const;
type StepName = (typeof STEP_NAMES)[number];

export async function runCleanup(ctx: CronJobContext, deps: CleanupDeps = {}): Promise<CronJobStats> {
  const admin = deps.admin ?? createAdminClient();
  const now = deps.now?.() ?? new Date();
  const shouldStop = () => ctx.elapsedMs() > TIME_BUDGET_MS;

  const stats: CronJobStats = {};
  const failedSteps: StepName[] = [];
  const skippedSteps: StepName[] = [];
  let stoppedEarly = false;

  async function step(name: StepName, work: () => Promise<CronJobStats & { stoppedEarly?: boolean }>): Promise<void> {
    if (shouldStop()) {
      skippedSteps.push(name);
      stoppedEarly = true;
      return;
    }
    try {
      const { stoppedEarly: stepStopped, ...counters } = await work();
      if (stepStopped) stoppedEarly = true;
      Object.assign(stats, counters);
    } catch (error) {
      failedSteps.push(name);
      logger.error("cleanup.step_failed", { step: name, runId: ctx.runId, error });
    }
  }

  await step("retention", async () => {
    const { data, error } = await admin.rpc("run_retention_cleanup");
    if (error) throw new Error(`run_retention_cleanup failed (${error.code})`);
    const parsed = retentionResultSchema.safeParse(data);
    if (!parsed.success) throw new Error("run_retention_cleanup returned an unexpected value");
    return parsed.data;
  });

  await step("media", async () => {
    const result = await purgeDeletedMedia({ admin, now, shouldStop });
    return {
      media_purged: result.purged,
      media_bytes_released: result.bytesReleased,
      media_still_referenced: result.stillReferenced,
      media_failed: result.failed,
      media_quota_release_failed: result.releaseFailed,
      stoppedEarly: result.stoppedEarly,
    };
  });

  await step("uploads", async () => {
    const result = await reapStuckUploads({ admin, now, shouldStop });
    return {
      uploads_reaped: result.reaped,
      uploads_failed: result.failed,
      stoppedEarly: result.stoppedEarly,
    };
  });

  // Every step failed: the run is reported as failed, not as a success with empty counters.
  if (failedSteps.length === STEP_NAMES.length) {
    throw new Error("Every cleanup step failed.");
  }

  return {
    ...stats,
    steps_failed: failedSteps.length,
    failed_steps: failedSteps.length > 0 ? failedSteps.join(",") : null,
    skipped_steps: skippedSteps.length > 0 ? skippedSteps.join(",") : null,
    stopped_early: stoppedEarly,
  };
}
