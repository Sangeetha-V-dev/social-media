import type { UsageMetric } from "./usage";

export type PlanUsageDto = {
  metric: UsageMetric;
  /** Null when the usage could not be read. Shown as "could not be read", never as 0. */
  used: number | null;
  /** Null when the plan sets no limit (or the usage could not be read). */
  limit: number | null;
};

export type BillingOverviewDto = {
  /** Null when the plan could not be read. */
  plan: { name: string; description: string | null } | null;
  usage: PlanUsageDto[];
  /** True for the owner (`billing.manage`). */
  canManage: boolean;
};

export type JobRunStatus = "running" | "succeeded" | "failed";

/** Health of one background job. Times are ISO timestamps. */
export type JobHealthDto = {
  jobName: string;
  /** Null when the job has never run (no heartbeat in the last 14 days of history). */
  lastRun: { status: JobRunStatus; startedAt: string; finishedAt: string | null } | null;
  lastSucceededAt: string | null;
};
