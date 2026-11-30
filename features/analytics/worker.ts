import "server-only";

import { isPlatformId, type PlatformId } from "@/config/platforms";
import type { CronJobContext, CronJobStats } from "@/lib/cron/run-job";
import { logger } from "@/lib/logger";
import { isSocialApiError } from "@/lib/social/errors";
import { getAdapterContext } from "@/lib/social/oauth/tokens";
import { getAdapter } from "@/lib/social/registry";
import type { AccountMetrics, AdapterContext, MetricValues, PostMetrics, SocialAdapter } from "@/lib/social/types";
import { createAdminClient, type AdminSupabaseClient } from "@/lib/supabase/admin";
import type { Database, Json } from "@/types/database.types";

import { computeEngagementRate } from "./engagement-rate";

/**
 * `/api/cron/sync-analytics` (hourly): copies the platforms' own numbers into
 * `analytics_snapshots`. docs/API_DOCUMENTATION.md 3.4, docs/DEVELOPMENT_ROADMAP.md phase 11.
 *
 * - Due selection: account metrics a few times a day, post metrics more often while a post
 *   is new. Nothing is fetched for an account or post that is not due.
 * - One row per account (or post) per UTC day; a later capture on the same day updates it,
 *   so running the job twice is harmless.
 * - A failure of one account is logged and counted, never thrown: the other accounts go on.
 * - Quota: a platform that answers "quota used up" is left alone for the rest of the run,
 *   and the number of posts read per account and run is capped.
 * - The workspace id of every row comes from the account row, never from input.
 * - A metric the platform does not report stays NULL. Nothing is estimated here.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export const SYNC_ANALYTICS_DEFAULTS = {
  /** Stop starting new accounts after this long (the route's `maxDuration` is 300 s). */
  timeBudgetMs: 240_000,
  /** Accounts read from the database per page. */
  accountPageSize: 200,
  /** Account metrics are refreshed this often. */
  accountIntervalMs: 6 * HOUR_MS,
  /** Days fetched the first time an account is synced. */
  firstSyncDays: 14,
  /** Days before the newest stored day that are fetched again: platform numbers settle late. */
  overlapDays: 2,
  /** Longest range asked for in one run (Instagram reads one request per day, 30 at most). */
  maxRangeDays: 14,
  /** Posts are measured until they are this old. */
  postMaxAgeDays: 30,
  /** Posts looked at per account. */
  postScanLimit: 200,
  /** Posts read from the platform per account and run. */
  maxPostsPerAccount: 50,
} as const;

/** Slower refresh where the platform's own data is daily and calls cost quota. */
const ACCOUNT_INTERVAL_MS: Partial<Record<PlatformId, number>> = {
  youtube: 24 * HOUR_MS,
};

/** How often a post is measured, by its age: hourly for 2 days, every 6 hours for a week, then daily. */
export function postSyncIntervalMs(ageMs: number): number {
  if (ageMs < 2 * DAY_MS) return HOUR_MS;
  if (ageMs < 7 * DAY_MS) return 6 * HOUR_MS;
  return DAY_MS;
}

const ELIGIBLE_STATUSES = new Set(["active", "expiring_soon", "error"]);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export type SyncAccount = {
  id: string;
  /** Trusted: read from the account row. */
  workspaceId: string;
  platform: string;
  status: string;
};

export type SyncVariant = {
  id: string;
  externalPostId: string;
  publishedAt: string;
};

export type SyncCapture = {
  scope: string;
  postVariantId: string | null;
  capturedAt: string;
};

export type SnapshotInsert = Database["public"]["Tables"]["analytics_snapshots"]["Insert"];

/** Everything the job reads and writes. The Supabase implementation is below; tests pass a fake. */
export type AnalyticsSyncStore = {
  /** Accounts that are not disconnected, by id, after `afterId`. */
  listAccounts(options: { afterId: string | null; limit: number; accountIds?: readonly string[] }): Promise<SyncAccount[]>;
  /** Snapshots of the account with `snapshot_date >= sinceDay` (account and post rows). */
  listRecentCaptures(account: SyncAccount, sinceDay: string): Promise<SyncCapture[]>;
  /** Day of the newest account-level snapshot, or null when the account was never synced. */
  getLatestAccountDay(account: SyncAccount): Promise<string | null>;
  /** Published posts of the account with a platform id, newest first. */
  listPublishedVariants(account: SyncAccount, publishedSince: string, limit: number): Promise<SyncVariant[]>;
  /** Insert, or update the row of the same account / post / day. */
  upsertSnapshots(rows: SnapshotInsert[]): Promise<void>;
};

type MetricsAdapter = Pick<SocialAdapter, "capabilities" | "fetchAccountMetrics" | "fetchPostMetrics">;

export type SyncAnalyticsDeps = {
  store?: AnalyticsSyncStore;
  getContext?: (ref: { socialAccountId: string; workspaceId: string }) => Promise<AdapterContext>;
  getAdapter?: (platform: PlatformId) => MetricsAdapter;
  now?: () => Date;
  /** Restrict the run to these accounts (manual re-sync, tests). */
  accountIds?: readonly string[];
  options?: Partial<Record<keyof typeof SYNC_ANALYTICS_DEFAULTS, number>>;
};

function utcDay(instant: Date): string {
  return instant.toISOString().slice(0, 10);
}

function startOfUtcDay(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

function count(value: number | null): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

/** Builds one `analytics_snapshots` row. Pure. Missing metrics stay null; the rate uses the documented formula. */
export function toSnapshotRow(input: {
  account: SyncAccount;
  postVariantId: string | null;
  day: string;
  capturedAt: Date;
  values: MetricValues;
  raw: Record<string, number | null>;
}): SnapshotInsert {
  const { account, values } = input;
  const engagement = computeEngagementRate({
    likes: values.likes,
    comments: values.commentsCount,
    shares: values.shares,
    saves: values.saves,
    impressions: values.impressions,
    views: values.views,
  });
  // Original platform metric names, plus the formula the stored rate was computed with.
  const rawMetrics: Record<string, Json> = { ...input.raw, formula: engagement.formula };

  return {
    workspace_id: account.workspaceId,
    social_account_id: account.id,
    post_variant_id: input.postVariantId,
    scope: input.postVariantId === null ? "account" : "post",
    platform: account.platform,
    snapshot_date: input.day,
    captured_at: input.capturedAt.toISOString(),
    impressions: count(values.impressions),
    views: count(values.views),
    reach: count(values.reach),
    likes: count(values.likes),
    comments_count: count(values.commentsCount),
    shares: count(values.shares),
    saves: count(values.saves),
    clicks: count(values.clicks),
    followers: count(values.followers),
    engagement_rate: engagement.rate,
    raw_metrics: rawMetrics,
  };
}

/** One statement must not touch the same account / post / day twice: the last row wins. */
function dedupe(rows: SnapshotInsert[]): SnapshotInsert[] {
  const byKey = new Map<string, SnapshotInsert>();
  for (const row of rows) byKey.set(`${row.post_variant_id ?? ""}|${row.snapshot_date}`, row);
  return [...byKey.values()];
}

function accountRows(account: SyncAccount, metrics: AccountMetrics[], now: Date): SnapshotInsert[] {
  const today = utcDay(now);
  return dedupe(
    metrics
      // A day in the future, or a malformed day, is not stored.
      .filter((day) => ISO_DAY.test(day.date) && day.date <= today)
      .map((day) =>
        toSnapshotRow({ account, postVariantId: null, day: day.date, capturedAt: now, values: day, raw: day.raw }),
      ),
  );
}

function postRows(account: SyncAccount, variants: SyncVariant[], metrics: PostMetrics[], now: Date): SnapshotInsert[] {
  const byExternalId = new Map(variants.map((variant) => [variant.externalPostId, variant]));
  return dedupe(
    metrics.flatMap((item) => {
      // A post the platform returned that was not asked for is ignored.
      const variant = byExternalId.get(item.externalPostId);
      if (!variant) return [];
      return [toSnapshotRow({ account, postVariantId: variant.id, day: utcDay(now), capturedAt: now, values: item, raw: item.raw })];
    }),
  );
}

type FailureCategory = string;

function categoryOf(error: unknown): FailureCategory {
  return isSocialApiError(error) ? error.category : "unknown";
}

/** After these the account is left alone for the rest of the run. */
const STOP_ACCOUNT = new Set(["auth", "quota", "rate_limit"]);

export async function runSyncAnalytics(ctx: CronJobContext, deps: SyncAnalyticsDeps = {}): Promise<CronJobStats> {
  const options = { ...SYNC_ANALYTICS_DEFAULTS, ...deps.options };
  const store = deps.store ?? createSupabaseSyncStore(createAdminClient());
  const loadContext = deps.getContext ?? ((ref) => getAdapterContext(ref));
  const adapterFor = deps.getAdapter ?? ((platform: PlatformId) => getAdapter(platform));
  const clock = deps.now ?? (() => new Date());
  const log = logger.child({ job: "sync-analytics", runId: ctx.runId });

  const stats = {
    accountsSeen: 0,
    accountsSynced: 0,
    accountsNotDue: 0,
    accountsSkippedReauth: 0,
    accountsSkippedUnsupported: 0,
    accountsSkippedQuota: 0,
    accountsFailed: 0,
    accountSnapshots: 0,
    postSnapshots: 0,
    stoppedEarly: false,
  };
  const failures: Record<string, number> = {};
  const quotaExhausted = new Set<string>();

  const recordFailure = (account: SyncAccount, step: string, error: unknown): FailureCategory => {
    const category = categoryOf(error);
    failures[category] = (failures[category] ?? 0) + 1;
    // The error object is a sanitised SocialApiError or is reduced by the logger; no tokens.
    log.warn("Analytics sync failed for an account", {
      socialAccountId: account.id,
      workspaceId: account.workspaceId,
      platform: account.platform,
      step,
      category,
      error,
    });
    if (category === "quota") quotaExhausted.add(account.platform);
    return category;
  };

  const syncAccount = async (account: SyncAccount): Promise<void> => {
    stats.accountsSeen += 1;
    if (account.status === "needs_reauth") {
      stats.accountsSkippedReauth += 1;
      return;
    }
    if (!ELIGIBLE_STATUSES.has(account.status) || !isPlatformId(account.platform)) {
      stats.accountsSkippedUnsupported += 1;
      return;
    }
    if (quotaExhausted.has(account.platform)) {
      stats.accountsSkippedQuota += 1;
      return;
    }

    let adapter: MetricsAdapter;
    try {
      adapter = adapterFor(account.platform);
    } catch {
      // No adapter, or the platform is switched off in this environment.
      stats.accountsSkippedUnsupported += 1;
      return;
    }
    const canAccount = adapter.capabilities.analytics.account && adapter.fetchAccountMetrics !== undefined;
    const canPost = adapter.capabilities.analytics.post && adapter.fetchPostMetrics !== undefined;
    if (!canAccount && !canPost) {
      stats.accountsSkippedUnsupported += 1;
      return;
    }

    const now = clock();
    const today = utcDay(now);
    const captures = await store.listRecentCaptures(account, utcDay(new Date(now.getTime() - DAY_MS)));
    const lastCapture = new Map<string, number>();
    for (const capture of captures) {
      const key = capture.scope === "account" ? "account" : (capture.postVariantId ?? "");
      const time = Date.parse(capture.capturedAt);
      if (Number.isFinite(time)) lastCapture.set(key, Math.max(lastCapture.get(key) ?? 0, time));
    }

    const accountInterval = ACCOUNT_INTERVAL_MS[account.platform] ?? options.accountIntervalMs;
    const lastAccountCapture = lastCapture.get("account");
    const accountDue =
      canAccount && (lastAccountCapture === undefined || now.getTime() - lastAccountCapture >= accountInterval);

    let duePosts: SyncVariant[] = [];
    if (canPost) {
      const since = new Date(now.getTime() - options.postMaxAgeDays * DAY_MS).toISOString();
      const variants = await store.listPublishedVariants(account, since, options.postScanLimit);
      duePosts = variants
        .map((variant) => ({ variant, last: lastCapture.get(variant.id) ?? 0, age: now.getTime() - Date.parse(variant.publishedAt) }))
        .filter(({ last, age }) => Number.isFinite(age) && age >= 0 && now.getTime() - last >= postSyncIntervalMs(age))
        // Never measured first, then the longest wait.
        .sort((a, b) => a.last - b.last)
        .slice(0, options.maxPostsPerAccount)
        .map(({ variant }) => variant);
    }

    if (!accountDue && duePosts.length === 0) {
      stats.accountsNotDue += 1;
      return;
    }

    let adapterContext: AdapterContext;
    try {
      adapterContext = await loadContext({ socialAccountId: account.id, workspaceId: account.workspaceId });
    } catch (error) {
      stats.accountsFailed += 1;
      recordFailure(account, "credentials", error);
      return;
    }

    let failed = false;
    let wrote = false;

    if (accountDue && adapter.fetchAccountMetrics) {
      try {
        const latestDay = await store.getLatestAccountDay(account);
        const earliest = new Date(startOfUtcDay(today).getTime() - (options.maxRangeDays - 1) * DAY_MS);
        const wanted = latestDay
          ? new Date(startOfUtcDay(latestDay).getTime() - options.overlapDays * DAY_MS)
          : new Date(startOfUtcDay(today).getTime() - (options.firstSyncDays - 1) * DAY_MS);
        const since = wanted.getTime() < earliest.getTime() ? earliest : wanted;
        // `until` is exclusive: the start of tomorrow, so today is included.
        const until = new Date(startOfUtcDay(today).getTime() + DAY_MS);

        const metrics = await adapter.fetchAccountMetrics(adapterContext, { since, until });
        const rows = accountRows(account, metrics, now);
        if (rows.length > 0) {
          await store.upsertSnapshots(rows);
          stats.accountSnapshots += rows.length;
          wrote = true;
        }
      } catch (error) {
        failed = true;
        if (STOP_ACCOUNT.has(recordFailure(account, "account_metrics", error))) {
          stats.accountsFailed += 1;
          return;
        }
      }
    }

    if (duePosts.length > 0 && adapter.fetchPostMetrics) {
      try {
        const metrics = await adapter.fetchPostMetrics(
          adapterContext,
          duePosts.map((variant) => variant.externalPostId),
        );
        const rows = postRows(account, duePosts, metrics, now);
        if (rows.length > 0) {
          await store.upsertSnapshots(rows);
          stats.postSnapshots += rows.length;
          wrote = true;
        }
      } catch (error) {
        failed = true;
        recordFailure(account, "post_metrics", error);
      }
    }

    if (failed) stats.accountsFailed += 1;
    else if (wrote) stats.accountsSynced += 1;
    else stats.accountsNotDue += 1;
  };

  let afterId: string | null = null;
  pages: for (;;) {
    const accounts = await store.listAccounts({
      afterId,
      limit: options.accountPageSize,
      ...(deps.accountIds ? { accountIds: deps.accountIds } : {}),
    });
    for (const account of accounts) {
      if (ctx.elapsedMs() >= options.timeBudgetMs) {
        stats.stoppedEarly = true;
        break pages;
      }
      try {
        await syncAccount(account);
      } catch (error) {
        // A database problem while reading or writing this account's rows.
        stats.accountsFailed += 1;
        recordFailure(account, "store", error);
      }
    }
    const last = accounts[accounts.length - 1];
    if (!last || accounts.length < options.accountPageSize) break;
    afterId = last.id;
  }

  return {
    ...stats,
    ...Object.fromEntries(Object.entries(failures).map(([category, total]) => [`failed_${category}`, total])),
  };
}

// ---------------------------------------------------------------------------
// Supabase store (admin client: every statement filters by the account's workspace)
// ---------------------------------------------------------------------------

class StoreError extends Error {
  constructor(operation: string, code: string | null | undefined) {
    super(`Analytics store: ${operation} failed${code ? ` (${code})` : ""}`);
    this.name = "AnalyticsStoreError";
  }
}

const UPSERT_CHUNK = 200;

export function createSupabaseSyncStore(admin: AdminSupabaseClient): AnalyticsSyncStore {
  return {
    async listAccounts({ afterId, limit, accountIds }) {
      let query = admin
        .from("social_accounts")
        .select("id, workspace_id, platform, status, workspaces!inner ( deleted_at )")
        .neq("status", "disconnected")
        .is("workspaces.deleted_at", null)
        .order("id", { ascending: true })
        .limit(limit);
      if (afterId) query = query.gt("id", afterId);
      if (accountIds) query = query.in("id", [...accountIds]);
      const { data, error } = await query;
      if (error) throw new StoreError("list accounts", error.code);
      return data.map((row) => ({
        id: row.id,
        workspaceId: row.workspace_id,
        platform: row.platform,
        status: row.status,
      }));
    },

    async listRecentCaptures(account, sinceDay) {
      const { data, error } = await admin
        .from("analytics_snapshots")
        .select("scope, post_variant_id, captured_at")
        .eq("workspace_id", account.workspaceId)
        .eq("social_account_id", account.id)
        .gte("snapshot_date", sinceDay)
        .limit(1000);
      if (error) throw new StoreError("list captures", error.code);
      return data.map((row) => ({
        scope: row.scope,
        postVariantId: row.post_variant_id,
        capturedAt: row.captured_at,
      }));
    },

    async getLatestAccountDay(account) {
      const { data, error } = await admin
        .from("analytics_snapshots")
        .select("snapshot_date")
        .eq("workspace_id", account.workspaceId)
        .eq("social_account_id", account.id)
        .eq("scope", "account")
        .order("snapshot_date", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new StoreError("latest account day", error.code);
      return data?.snapshot_date ?? null;
    },

    async listPublishedVariants(account, publishedSince, limit) {
      const { data, error } = await admin
        .from("post_variants")
        .select("id, external_post_id, published_at")
        .eq("workspace_id", account.workspaceId)
        .eq("social_account_id", account.id)
        .eq("status", "published")
        .not("external_post_id", "is", null)
        .gte("published_at", publishedSince)
        .order("published_at", { ascending: false })
        .limit(limit);
      if (error) throw new StoreError("list posts", error.code);
      return data.flatMap((row) =>
        row.external_post_id && row.published_at
          ? [{ id: row.id, externalPostId: row.external_post_id, publishedAt: row.published_at }]
          : [],
      );
    },

    async upsertSnapshots(rows) {
      for (let index = 0; index < rows.length; index += UPSERT_CHUNK) {
        const { error } = await admin
          .from("analytics_snapshots")
          .upsert(rows.slice(index, index + UPSERT_CHUNK), {
            onConflict: "social_account_id,scope,post_variant_id,snapshot_date",
          });
        if (error) throw new StoreError("upsert snapshots", error.code);
      }
    },
  };
}
