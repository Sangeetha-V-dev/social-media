import "server-only";

import { cache } from "react";

import { isPlatformId } from "@/config/platforms";
import { requireWorkspace } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";

import { mapDashboardSummary, mapEngagementSummary, postLabel } from "./mappers";
import {
  ACCOUNT_HEALTH_STATUSES,
  type AccountHealthDto,
  type AccountHealthStatus,
  type DashboardSummaryDto,
  type EngagementSummaryDto,
  type FailedPostDto,
  type UpcomingPostDto,
} from "./types";

/*
 * Reads of the dashboard. Every query runs with the caller's session (Row Level Security
 * applies), resolves the workspace through the data access layer (not-found for
 * non-members) and still filters by `workspace_id`.
 *
 * The widgets read their own narrow slices here on purpose: the dashboard does not depend
 * on the posts, accounts or analytics features.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WIDGET_ROWS = 20;
/** Enough for every plan (the largest allows 50 accounts). */
const MAX_ACCOUNTS = 100;

function clampLimit(limit: number): number {
  return Math.min(Math.max(Math.trunc(limit) || 1, 1), MAX_WIDGET_ROWS);
}

function fail(event: string, workspaceId: string, error: { code?: string; message: string }): never {
  logger.error(event, { workspaceId, code: error.code ?? null, reason: error.message });
  throw new Error(event);
}

/**
 * Counts for the stat cards and the "needs attention" list, from `dashboard_summary`.
 * De-duplicated per request, so several widgets share one call.
 */
export const getDashboardSummary = cache(async (workspaceSlug: string): Promise<DashboardSummaryDto> => {
  const { workspace, supabase } = await requireWorkspace(workspaceSlug);

  const { data, error } = await supabase.rpc("dashboard_summary", { p_workspace_id: workspace.id });
  if (error) fail("Dashboard summary failed", workspace.id, error);

  const summary = mapDashboardSummary(data);
  if (!summary) {
    // The function returns null to non-members; membership was just verified, so this is a fault.
    fail("Dashboard summary failed", workspace.id, { message: "summary_not_an_object" });
  }
  return summary;
});

/**
 * Posts published in the last `days` days (default 7), counted from now.
 * `dashboard_summary` only has a 30-day count, so this card has its own query.
 */
export async function countPostsPublishedSince(workspaceSlug: string, days = 7): Promise<number> {
  const { workspace, supabase } = await requireWorkspace(workspaceSlug);
  const since = new Date(Date.now() - days * DAY_MS).toISOString();

  const { count, error } = await supabase
    .from("posts")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", workspace.id)
    .is("deleted_at", null)
    .in("status", ["published", "partially_published"])
    .gte("published_at", since);

  if (error) fail("Published post count failed", workspace.id, error);
  if (count === null) fail("Published post count failed", workspace.id, { message: "count_missing" });
  return count;
}

/** Average of the daily account engagement rates over the last `days` days (default 7). */
export async function getEngagementSummary(
  workspaceSlug: string,
  days = 7,
): Promise<EngagementSummaryDto> {
  const { workspace, supabase } = await requireWorkspace(workspaceSlug);
  const now = Date.now();
  // Snapshot dates are UTC days.
  const to = new Date(now).toISOString().slice(0, 10);
  const from = new Date(now - (days - 1) * DAY_MS).toISOString().slice(0, 10);

  const { data, error } = await supabase.rpc("analytics_timeseries", {
    p_workspace_id: workspace.id,
    p_from: from,
    p_to: to,
  });
  if (error) fail("Engagement summary failed", workspace.id, error);

  return mapEngagementSummary(data, days);
}

/** The next publishing jobs, soonest first. One row per post and account. */
export async function listUpcomingPosts(workspaceSlug: string, limit = 5): Promise<UpcomingPostDto[]> {
  const { workspace, supabase } = await requireWorkspace(workspaceSlug);

  const { data: jobs, error } = await supabase
    .from("scheduled_posts")
    .select("id, post_id, social_account_id, scheduled_at, status")
    .eq("workspace_id", workspace.id)
    .in("status", ["pending", "retry_wait"])
    .order("scheduled_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(clampLimit(limit));

  if (error) fail("Upcoming posts failed", workspace.id, error);
  if (jobs.length === 0) return [];

  const postIds = [...new Set(jobs.map((job) => job.post_id))];
  const accountIds = [...new Set(jobs.map((job) => job.social_account_id))];

  const [posts, accounts] = await Promise.all([
    supabase
      .from("posts")
      .select("id, title, content")
      .eq("workspace_id", workspace.id)
      .is("deleted_at", null)
      .in("id", postIds),
    supabase
      .from("social_accounts")
      .select("id, platform, display_name, username")
      .eq("workspace_id", workspace.id)
      .in("id", accountIds),
  ]);

  if (posts.error) fail("Upcoming posts failed", workspace.id, posts.error);
  if (accounts.error) fail("Upcoming posts failed", workspace.id, accounts.error);

  const postsById = new Map(posts.data.map((post) => [post.id, post]));
  const accountsById = new Map(accounts.data.map((account) => [account.id, account]));

  return jobs.map((job) => {
    const post = postsById.get(job.post_id);
    const account = accountsById.get(job.social_account_id);
    return {
      id: job.id,
      postId: job.post_id,
      label: post ? postLabel(post.title, post.content) : null,
      scheduledAt: job.scheduled_at,
      retrying: job.status === "retry_wait",
      account: account
        ? {
            platform: isPlatformId(account.platform) ? account.platform : null,
            name: account.username ? `@${account.username}` : account.display_name,
          }
        : null,
    };
  });
}

function toHealthStatus(value: string): AccountHealthStatus {
  return (ACCOUNT_HEALTH_STATUSES as readonly string[]).includes(value)
    ? (value as AccountHealthStatus)
    : "error";
}

const HEALTH_ORDER: Record<AccountHealthStatus, number> = {
  needs_reauth: 0,
  error: 1,
  expiring_soon: 2,
  active: 3,
};

/** Connected accounts with their connection status, the ones needing action first. */
export async function listAccountHealth(workspaceSlug: string): Promise<AccountHealthDto[]> {
  const { workspace, supabase } = await requireWorkspace(workspaceSlug);

  const { data, error } = await supabase
    .from("social_accounts")
    .select("id, platform, display_name, username, status, token_expires_at, last_synced_at")
    .eq("workspace_id", workspace.id)
    .neq("status", "disconnected")
    .order("display_name", { ascending: true })
    .limit(MAX_ACCOUNTS);

  if (error) fail("Account health failed", workspace.id, error);

  return data
    .map((row) => ({
      id: row.id,
      platform: isPlatformId(row.platform) ? row.platform : null,
      displayName: row.display_name,
      username: row.username,
      status: toHealthStatus(row.status),
      tokenExpiresAt: row.token_expires_at,
      lastSyncedAt: row.last_synced_at,
    }))
    .sort((a, b) => HEALTH_ORDER[a.status] - HEALTH_ORDER[b.status]);
}

/** Posts that failed on every account or on some of them, most recently changed first. */
export async function listFailedPosts(workspaceSlug: string, limit = 3): Promise<FailedPostDto[]> {
  const { workspace, supabase } = await requireWorkspace(workspaceSlug);

  const { data, error } = await supabase
    .from("posts")
    .select("id, title, content, status, updated_at")
    .eq("workspace_id", workspace.id)
    .is("deleted_at", null)
    .in("status", ["failed", "partially_published"])
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(clampLimit(limit));

  if (error) fail("Failed posts list failed", workspace.id, error);

  return data.map((row) => ({
    id: row.id,
    label: postLabel(row.title, row.content),
    status: row.status === "partially_published" ? "partially_published" : "failed",
    updatedAt: row.updated_at,
  }));
}
