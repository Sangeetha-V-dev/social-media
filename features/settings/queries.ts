import "server-only";

import { z } from "zod";

import { getLimitUsage } from "@/features/billing/limits";
import { CRON_JOB_NAMES } from "@/lib/cron/run-job";
import { can } from "@/lib/dal/permissions";
import { requireSession } from "@/lib/dal/session";
import { requireWorkspace, requireWorkspacePermission } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";

import { parseNotificationSettings, type NotificationSettings } from "./schemas";
import type { BillingOverviewDto, JobHealthDto, JobRunStatus, PlanUsageDto } from "./types";
import { USAGE_METRICS } from "./usage";

/**
 * Notification preferences of the signed-in user (own profile row; Row Level Security
 * allows nothing else). Redirects to /login when signed out.
 */
export async function getNotificationSettings(): Promise<NotificationSettings> {
  const user = await requireSession();
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("profiles")
    .select("notification_settings")
    .eq("id", user.id)
    .maybeSingle();

  if (error || !data) {
    logger.error("Notification settings lookup failed", {
      code: error?.code ?? null,
      reason: error?.message ?? "profile_row_missing",
    });
    throw new Error("Notification settings lookup failed");
  }

  return parseNotificationSettings(data.notification_settings);
}

/**
 * The plan of the workspace and how much of each limit is used. Every member may read it.
 * A part that cannot be read is returned as null, so the page can say so.
 */
export async function getBillingOverview(workspaceSlug: string): Promise<BillingOverviewDto> {
  const ctx = await requireWorkspace(workspaceSlug);

  const [plan, ...usages] = await Promise.all([
    ctx.supabase
      .from("subscription_plans")
      .select("name, description")
      .eq("id", ctx.workspace.planId)
      .maybeSingle(),
    ...USAGE_METRICS.map((metric) => getLimitUsage(ctx, metric)),
  ]);

  if (plan.error) {
    logger.error("Plan lookup failed", {
      workspaceId: ctx.workspace.id,
      code: plan.error.code,
      reason: plan.error.message,
    });
  }

  const usage: PlanUsageDto[] = USAGE_METRICS.map((metric, index) => {
    const result = usages[index];
    return { metric, used: result?.used ?? null, limit: result?.limit ?? null };
  });

  return {
    plan: plan.data ? { name: plan.data.name, description: plan.data.description } : null,
    usage,
    canManage: can(ctx.role, "billing.manage"),
  };
}

const jobHealthRowSchema = z.object({
  job_name: z.string().min(1),
  status: z.string(),
  started_at: z.string(),
  finished_at: z.string().nullable(),
  last_succeeded_at: z.string().nullable(),
});

function toRunStatus(value: string): JobRunStatus {
  return value === "succeeded" || value === "failed" ? value : "running";
}

/**
 * Latest run of every background job, for owners and admins (not-found for other roles;
 * the database function checks the role again).
 *
 * Only the status and the times are returned. A job works on every workspace, so its
 * counters and error text are not shown inside one of them.
 */
export async function getJobHealth(workspaceSlug: string): Promise<JobHealthDto[]> {
  const { workspace, supabase } = await requireWorkspacePermission(workspaceSlug, "workspace.update");

  const { data, error } = await supabase.rpc("get_job_health", { p_workspace_id: workspace.id });
  if (error) {
    logger.error("Job health lookup failed", {
      workspaceId: workspace.id,
      code: error.code,
      reason: error.message,
    });
    throw new Error("Job health lookup failed");
  }

  const rows = z.array(jobHealthRowSchema).safeParse(data ?? []);
  if (!rows.success) {
    logger.error("Job health has an unexpected shape", { workspaceId: workspace.id });
    throw new Error("Job health lookup failed");
  }

  const byName = new Map(rows.data.map((row) => [row.job_name, row]));
  // Every job the application schedules is listed, also the ones without a heartbeat yet.
  const names = [...new Set<string>([...CRON_JOB_NAMES, ...byName.keys()])];

  return names.map((jobName) => {
    const row = byName.get(jobName);
    return {
      jobName,
      lastRun: row
        ? { status: toRunStatus(row.status), startedAt: row.started_at, finishedAt: row.finished_at }
        : null,
      lastSucceededAt: row?.last_succeeded_at ?? null,
    };
  });
}
