import "server-only";

import { z } from "zod";

import { isPlatformId, PLATFORM_IDS, type PlatformId } from "@/config/platforms";
import { requireWorkspacePermission, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";

import { timeseriesRowSchema, toPlatformComparison, toTimeseriesPoint, topPostsResultSchema, toTopPosts } from "./mappers";
import type {
  AnalyticsAccountDto,
  AnalyticsOverviewDto,
  AnalyticsRange,
  PlatformComparisonDto,
  TimeseriesPointDto,
  TopPostsDto,
} from "./types";

/**
 * Analytics reads. Every function checks membership and `analytics.read` through the data
 * access layer and uses the caller's session, so Row Level Security applies as well.
 *
 * Nothing here calls a platform: the page only reads what the sync job stored.
 */

const MAX_ACCOUNTS = 200;
/** The most rows the "top posts" table can ask for (the database function caps at the same number). */
export const TOP_POSTS_MAX_LIMIT = 100;
export const TOP_POSTS_DEFAULT_LIMIT = 10;

type Ctx = WorkspaceContext;

async function loadTimeseries(
  ctx: Ctx,
  range: AnalyticsRange,
  accountIds: readonly string[],
): Promise<TimeseriesPointDto[]> {
  const { data, error } = await ctx.supabase.rpc("analytics_timeseries", {
    p_workspace_id: ctx.workspace.id,
    p_from: range.from,
    p_to: range.to,
    // Omitted = every account of the workspace. A filter is never widened to "all".
    ...(accountIds.length > 0 ? { p_account_ids: [...accountIds] } : {}),
  });
  if (error) {
    logger.error("Analytics time series failed", { code: error.code, message: error.message });
    throw new Error("Analytics time series failed");
  }

  const rows = z.array(timeseriesRowSchema).safeParse(data ?? []);
  if (!rows.success) {
    logger.error("Analytics time series has an unexpected shape", { issues: rows.error.issues.length });
    throw new Error("Analytics time series failed");
  }
  return rows.data.map(toTimeseriesPoint);
}

async function loadAccounts(ctx: Ctx): Promise<AnalyticsAccountDto[]> {
  const { data, error } = await ctx.supabase
    .from("social_accounts")
    .select("id, platform, display_name, username, status")
    .eq("workspace_id", ctx.workspace.id)
    .order("display_name", { ascending: true })
    .order("id", { ascending: true })
    .limit(MAX_ACCOUNTS);
  if (error) {
    logger.error("Analytics account list failed", { code: error.code, message: error.message });
    throw new Error("Analytics account list failed");
  }
  return data.flatMap((row) =>
    isPlatformId(row.platform)
      ? [{ id: row.id, platform: row.platform, displayName: row.display_name, username: row.username, status: row.status }]
      : [],
  );
}

/** Accounts of the workspace for the filter, including disconnected ones (their history stays). */
export async function listAnalyticsAccounts(workspaceSlug: string): Promise<AnalyticsAccountDto[]> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "analytics.read");
  return loadAccounts(ctx);
}

/**
 * Daily account metrics, summed in the database over the chosen accounts.
 * `accountIds` empty = every account. Ids of another workspace match nothing.
 */
export async function getAnalyticsOverview(
  workspaceSlug: string,
  range: AnalyticsRange,
  accountIds: readonly string[] = [],
): Promise<AnalyticsOverviewDto> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "analytics.read");
  const points = await loadTimeseries(ctx, range, accountIds);
  return { range, accountIds: [...accountIds], points };
}

/** One row per platform that has an account in the selection, in registry order. */
export async function getPlatformComparison(
  workspaceSlug: string,
  range: AnalyticsRange,
  accountIds: readonly string[] = [],
): Promise<PlatformComparisonDto[]> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "analytics.read");
  const accounts = await loadAccounts(ctx);
  const selected = accountIds.length > 0 ? accounts.filter((account) => accountIds.includes(account.id)) : accounts;

  const byPlatform = new Map<PlatformId, string[]>();
  for (const account of selected) {
    byPlatform.set(account.platform, [...(byPlatform.get(account.platform) ?? []), account.id]);
  }

  // One aggregate call per platform: the sums are done in SQL, not over raw rows here.
  const platforms = PLATFORM_IDS.filter((platform) => byPlatform.has(platform));
  return Promise.all(
    platforms.map(async (platform) => {
      const ids = byPlatform.get(platform) ?? [];
      const points = await loadTimeseries(ctx, range, ids);
      return toPlatformComparison(platform, ids.length, points);
    }),
  );
}

/**
 * Posts published in the range, ranked by reported interactions (likes + comments + shares
 * + saves) of their newest snapshot. Every published post of the range takes part: the
 * ranking is done in the database (`analytics_top_posts`), under Row Level Security.
 * `accountIds` empty = every account. Ids of another workspace match nothing.
 */
export async function listTopPosts(
  workspaceSlug: string,
  range: AnalyticsRange,
  accountIds: readonly string[] = [],
  limit: number = TOP_POSTS_DEFAULT_LIMIT,
): Promise<TopPostsDto> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "analytics.read");
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 1, 1), TOP_POSTS_MAX_LIMIT);

  const { data, error } = await ctx.supabase.rpc("analytics_top_posts", {
    p_workspace_id: ctx.workspace.id,
    p_from: range.from,
    p_to: range.to,
    p_limit: safeLimit,
    // Omitted = every account of the workspace. A filter is never widened to "all".
    ...(accountIds.length > 0 ? { p_account_ids: [...accountIds] } : {}),
  });
  if (error) {
    logger.error("Top posts query failed", { code: error.code, message: error.message });
    throw new Error("Top posts query failed");
  }

  // The function answers null to a caller the database does not see as a member (the
  // membership was already checked above): nothing of the workspace is shown, like the
  // time series, which is empty in that case.
  if (data === null) return { posts: [], unmeasuredCount: 0 };

  const parsed = topPostsResultSchema.safeParse(data);
  if (!parsed.success) {
    logger.error("Top posts have an unexpected shape", { issues: parsed.error.issues.length });
    throw new Error("Top posts query failed");
  }
  return toTopPosts(parsed.data);
}
