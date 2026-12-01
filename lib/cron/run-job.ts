import "server-only";

import { randomUUID } from "node:crypto";

import { after } from "next/server";

import { logger } from "@/lib/logger";
import { verifyCronRequest } from "@/lib/security/cron-auth";
import { createAdminClient } from "@/lib/supabase/admin";

export const CRON_JOB_NAMES = [
  "publish-due-posts",
  "run-automations",
  "sync-engagement",
  "refresh-tokens",
  "sync-analytics",
  "train-predictions",
  "cleanup",
] as const;
export type CronJobName = (typeof CRON_JOB_NAMES)[number];

/** Plain counters a job reports; stored in `private.job_heartbeats.stats`. */
export type CronJobStats = Record<string, number | string | boolean | null>;

export type CronJobContext = {
  runId: string;
  /** Milliseconds since the job started — use it to stop before the time budget. */
  elapsedMs: () => number;
};

export type CronJob = (ctx: CronJobContext) => Promise<CronJobStats>;

/**
 * Shared entry point for every /api/cron/* Route Handler:
 * verify the secret → answer 202 at once → run the job in after() → record a heartbeat.
 *
 * The job must be idempotent: triggers can be duplicated or overlap.
 *
 * @example
 * export const maxDuration = 300;
 * export const POST = (request: Request) => handleCronRequest(request, "refresh-tokens", runRefreshTokens);
 * export const GET = POST; // Vercel Cron safety net uses GET
 */
export function handleCronRequest(request: Request, jobName: CronJobName, job: CronJob): Response {
  if (!verifyCronRequest(request)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const runId = randomUUID();
  after(() => runCronJob(jobName, runId, job));

  return Response.json({ accepted: true, runId }, { status: 202 });
}

/** Runs one job with heartbeat rows and logging. Exported for integration tests. */
export async function runCronJob(jobName: CronJobName, runId: string, job: CronJob): Promise<void> {
  const startedAt = Date.now();
  const admin = createAdminClient();
  const log = logger.child({ job: jobName, runId });

  const started = await admin.rpc("start_job_run", { p_job_name: jobName, p_run_id: runId });
  if (started.error) {
    log.warn("Could not record job start", { code: started.error.code });
  }

  try {
    const stats = await job({ runId, elapsedMs: () => Date.now() - startedAt });
    const durationMs = Date.now() - startedAt;
    log.info("Cron job finished", { ...stats, durationMs });
    const finished = await admin.rpc("finish_job_run", {
      p_run_id: runId,
      p_status: "succeeded",
      p_stats: { ...stats, durationMs },
    });
    if (finished.error) log.warn("Could not record job finish", { code: finished.error.code });
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    log.error("Cron job failed", { error, durationMs });
    const finished = await admin.rpc("finish_job_run", {
      p_run_id: runId,
      p_status: "failed",
      p_stats: { durationMs },
      // A short, generic reason: details stay in the server log.
      p_error_message: error instanceof Error ? error.name : "UnknownError",
    });
    if (finished.error) log.warn("Could not record job failure", { code: finished.error.code });
  }
}
