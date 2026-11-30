import "server-only";

import { z } from "zod";

import type { WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { fail, type ActionResult } from "@/lib/utils/result";

/**
 * Plan limits. docs/PROJECT_ARCHITECTURE.md section 12.
 *
 * `assertWithinLimit(ctx, metric)` is called before creating a member, a social account, an
 * automation, a scheduled post or an AI generation. It reads the plan of the workspace
 * (`subscription_plans.limits`) and the current usage with the caller's session, so Row Level
 * Security applies and nothing is trusted from the browser.
 *
 * A limit that is missing or null in the plan means "no limit".
 */

export type LimitMetric =
  | "members"
  | "social_accounts"
  | "automations"
  | "scheduled_posts"
  | "ai_credits"
  | "storage_bytes";

export type LimitUsage = {
  metric: LimitMetric;
  /** Null when the plan sets no limit. */
  limit: number | null;
  used: number;
  planName: string;
};

export type LimitCheck = ({ ok: true } & LimitUsage) | Extract<ActionResult<never>, { ok: false }>;

type LimitContext = Pick<WorkspaceContext, "workspace" | "supabase">;

const planLimitsSchema = z
  .object({
    max_members: z.number().nonnegative().nullable(),
    max_social_accounts: z.number().nonnegative().nullable(),
    max_automations: z.number().nonnegative().nullable(),
    max_scheduled_posts_per_month: z.number().nonnegative().nullable(),
    ai_credits_per_month: z.number().nonnegative().nullable(),
    storage_mb: z.number().nonnegative().nullable(),
  })
  .partial();

type PlanLimits = z.infer<typeof planLimitsSchema>;

const BYTES_PER_MB = 1024 * 1024;

/** `storage_bytes` is a running total kept under this fixed period (see migration 06). */
const STORAGE_PERIOD = "1970-01-01";

const LABELS: Record<LimitMetric, (limit: number) => string> = {
  members: (limit) => `${limit} members (pending invitations count too)`,
  social_accounts: (limit) => `${limit} connected accounts`,
  automations: (limit) => `${limit} automations`,
  scheduled_posts: (limit) => `${limit} scheduled posts this month`,
  ai_credits: (limit) => `${limit} AI credits this month`,
  storage_bytes: (limit) => `${Math.round(limit / BYTES_PER_MB)} MB of storage`,
};

/** The limit for `metric` in the unit of its counter, or null for "no limit". */
export function planLimitFor(limits: PlanLimits, metric: LimitMetric): number | null {
  switch (metric) {
    case "members":
      return limits.max_members ?? null;
    case "social_accounts":
      return limits.max_social_accounts ?? null;
    case "automations":
      return limits.max_automations ?? null;
    case "scheduled_posts":
      return limits.max_scheduled_posts_per_month ?? null;
    case "ai_credits":
      return limits.ai_credits_per_month ?? null;
    case "storage_bytes":
      return limits.storage_mb === null || limits.storage_mb === undefined
        ? null
        : limits.storage_mb * BYTES_PER_MB;
  }
}

/** First day of the current UTC month as `YYYY-MM-DD`, the period key of monthly counters. */
export function currentUsagePeriod(now: Date = new Date()): string {
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${now.getUTCFullYear()}-${month}-01`;
}

class LimitReadError extends Error {}

async function readUsage(ctx: LimitContext, metric: LimitMetric): Promise<number> {
  const workspaceId = ctx.workspace.id;

  if (metric === "members") {
    // A pending invitation holds a seat, otherwise invitations could overbook the plan.
    const [members, invitations] = await Promise.all([
      ctx.supabase
        .from("workspace_members")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId),
      ctx.supabase
        .from("workspace_invitations")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId)
        .eq("status", "pending")
        .gt("expires_at", new Date().toISOString()),
    ]);
    if (members.error || invitations.error) throw new LimitReadError("members");
    return (members.count ?? 0) + (invitations.count ?? 0);
  }

  if (metric === "social_accounts") {
    const { count, error } = await ctx.supabase
      .from("social_accounts")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId)
      .neq("status", "disconnected");
    if (error) throw new LimitReadError(metric);
    return count ?? 0;
  }

  if (metric === "automations") {
    const { count, error } = await ctx.supabase
      .from("automation_workflows")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId);
    if (error) throw new LimitReadError(metric);
    return count ?? 0;
  }

  const { data, error } = await ctx.supabase
    .from("usage_counters")
    .select("value")
    .eq("workspace_id", workspaceId)
    .eq("metric", metric)
    .eq("period_start", metric === "storage_bytes" ? STORAGE_PERIOD : currentUsagePeriod())
    .maybeSingle();
  if (error) throw new LimitReadError(metric);
  return data?.value ?? 0;
}

/**
 * The plan limit and the current usage of one metric, for usage displays.
 * Returns null when the plan or the usage cannot be read (the reason is logged).
 */
export async function getLimitUsage(
  ctx: LimitContext,
  metric: LimitMetric,
): Promise<LimitUsage | null> {
  const { data: plan, error } = await ctx.supabase
    .from("subscription_plans")
    .select("name, limits")
    .eq("id", ctx.workspace.planId)
    .maybeSingle();

  if (error || !plan) {
    logger.error("Plan could not be read for a limit check", {
      workspaceId: ctx.workspace.id,
      metric,
      code: error?.code ?? null,
      reason: error?.message ?? "plan_not_visible",
    });
    return null;
  }

  const limits = planLimitsSchema.safeParse(plan.limits);
  if (!limits.success) {
    logger.error("Plan limits have an unexpected shape", { workspaceId: ctx.workspace.id, metric });
    return null;
  }

  try {
    const used = await readUsage(ctx, metric);
    return { metric, limit: planLimitFor(limits.data, metric), used, planName: plan.name };
  } catch {
    logger.error("Usage could not be read for a limit check", {
      workspaceId: ctx.workspace.id,
      metric,
    });
    return null;
  }
}

/**
 * Says whether the workspace may use `amount` more of `metric`.
 *
 * Fails closed: when the plan or the usage cannot be read the answer is an `INTERNAL`
 * failure, not "allowed". A plan limit is a billing rule, so an unknown state must not let
 * the action through.
 *
 * @example
 * const limit = await assertWithinLimit(ctx, "members");
 * if (!limit.ok) return limit;
 */
export async function assertWithinLimit(
  ctx: LimitContext,
  metric: LimitMetric,
  amount = 1,
): Promise<LimitCheck> {
  const usage = await getLimitUsage(ctx, metric);
  if (!usage) {
    return fail("INTERNAL", "The plan limit could not be checked. Try again in a moment.") as Extract<
      ActionResult<never>,
      { ok: false }
    >;
  }

  if (usage.limit !== null && usage.used + amount > usage.limit) {
    return fail(
      "LIMIT_REACHED",
      `The ${usage.planName} plan allows ${LABELS[metric](usage.limit)}, and this workspace has reached that limit. Upgrade the plan to add more.`,
    ) as Extract<ActionResult<never>, { ok: false }>;
  }

  return { ok: true, ...usage };
}
