import "server-only";

import { z } from "zod";

import { isPlatformId, PLATFORM_IDS, type PlatformId } from "@/config/platforms";
import { requireWorkspacePermission, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";

import { interactionsOf, timeseriesRowSchema, toMetricRecord, toPlatformComparison, toTimeseriesPoint } from "./mappers";
import { addDays } from "./schemas";
import type {
  AnalyticsAccountDto,
  AnalyticsOverviewDto,
  AnalyticsRange,
  PlatformComparisonDto,
  TimeseriesPointDto,
  TopPostDto,
  TopPostsDto,
} from "./types";

/**
 * Analytics reads. Every function checks membership and `analytics.read` through the data
 * access layer and uses the caller's session, so Row Level Security applies as well.
 *
 * Nothing here calls a platform: the page only reads what the sync job stored.
 */

const MAX_ACCOUNTS = 200;
/** How many of the newest posts of the range are looked at for the "top posts" table. */
export const TOP_POSTS_SCAN_LIMIT = 100;
export const TOP_POSTS_DEFAULT_LIMIT = 10;
const POST_LABEL_LENGTH = 80;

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

function postLabel(title: string | null | undefined, text: string | null | undefined): string {
  const source = (title?.trim() || text?.trim() || "").replace(/\s+/g, " ");
  if (source.length === 0) return "Untitled post";
  return source.length > POST_LABEL_LENGTH ? `${source.slice(0, POST_LABEL_LENGTH - 1)}…` : source;
}

function one<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/**
 * Posts published in the range, ranked by reported interactions (likes + comments + shares
 * + saves) of their newest snapshot. Only the newest `TOP_POSTS_SCAN_LIMIT` posts of the
 * range are looked at; `truncated` says when there were more.
 */
export async function listTopPosts(
  workspaceSlug: string,
  range: AnalyticsRange,
  accountIds: readonly string[] = [],
  limit: number = TOP_POSTS_DEFAULT_LIMIT,
): Promise<TopPostsDto> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "analytics.read");
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 1, 1), TOP_POSTS_SCAN_LIMIT);

  let query = ctx.supabase
    .from("post_variants")
    .select(
      `id, post_id, social_account_id, platform, published_at, external_post_url, content,
       posts ( title, content ),
       social_accounts ( display_name ),
       analytics_snapshots ( snapshot_date, impressions, views, reach, likes, comments_count, shares, saves, clicks, followers, engagement_rate )`,
    )
    .eq("workspace_id", ctx.workspace.id)
    .eq("status", "published")
    .gte("published_at", `${range.from}T00:00:00.000Z`)
    .lt("published_at", `${addDays(range.to, 1)}T00:00:00.000Z`)
    .order("published_at", { ascending: false })
    .order("id", { ascending: true })
    // Newest snapshot of each post only.
    .order("snapshot_date", { referencedTable: "analytics_snapshots", ascending: false })
    .limit(1, { referencedTable: "analytics_snapshots" })
    .limit(TOP_POSTS_SCAN_LIMIT + 1);
  if (accountIds.length > 0) query = query.in("social_account_id", [...accountIds]);

  const { data, error } = await query;
  if (error) {
    logger.error("Top posts query failed", { code: error.code, message: error.message });
    throw new Error("Top posts query failed");
  }

  const truncated = data.length > TOP_POSTS_SCAN_LIMIT;
  const scanned = data.slice(0, TOP_POSTS_SCAN_LIMIT);
  let unmeasuredCount = 0;
  const posts: TopPostDto[] = [];

  for (const row of scanned) {
    const snapshot = one(row.analytics_snapshots);
    if (!snapshot || !row.published_at || !isPlatformId(row.platform)) {
      if (!snapshot) unmeasuredCount += 1;
      continue;
    }
    const post = one(row.posts);
    const metrics = toMetricRecord(snapshot);
    posts.push({
      variantId: row.id,
      postId: row.post_id,
      socialAccountId: row.social_account_id,
      platform: row.platform,
      accountName: one(row.social_accounts)?.display_name ?? "",
      label: postLabel(post?.title, row.content ?? post?.content),
      publishedAt: row.published_at,
      externalPostUrl: row.external_post_url,
      snapshotDate: snapshot.snapshot_date,
      metrics,
      interactions: interactionsOf(metrics),
      engagementRate: snapshot.engagement_rate,
    });
  }

  // Ranking at most TOP_POSTS_SCAN_LIMIT already-fetched rows; posts without interactions go last.
  posts.sort(
    (a, b) =>
      (b.interactions ?? -1) - (a.interactions ?? -1) ||
      b.publishedAt.localeCompare(a.publishedAt) ||
      a.variantId.localeCompare(b.variantId),
  );

  return { posts: posts.slice(0, safeLimit), unmeasuredCount, truncated };
}
