import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PlatformId } from "@/config/platforms";
import { SocialApiError } from "@/lib/social/errors";
import type { AccountMetrics, AdapterContext, MetricValues, PostMetrics } from "@/lib/social/types";

import {
  postSyncIntervalMs,
  runSyncAnalytics,
  toSnapshotRow,
  type AnalyticsSyncStore,
  type SnapshotInsert,
  type SyncAccount,
  type SyncAnalyticsDeps,
  type SyncVariant,
} from "./worker";

const log = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock("@/lib/logger", () => ({ logger: { ...log, child: () => log } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    throw new Error("The admin client is not available in unit tests");
  },
}));
vi.mock("@/lib/social/registry", () => ({ getAdapter: vi.fn() }));
vi.mock("@/lib/social/oauth/tokens", () => ({ getAdapterContext: vi.fn() }));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WS_A = "aaaaaaaa-0000-4000-8000-000000000001";
const WS_B = "bbbbbbbb-0000-4000-8000-000000000001";

const EMPTY: MetricValues = {
  impressions: null,
  views: null,
  reach: null,
  likes: null,
  commentsCount: null,
  shares: null,
  saves: null,
  clicks: null,
  followers: null,
};

function account(id: string, overrides: Partial<SyncAccount> = {}): SyncAccount {
  return { id, workspaceId: WS_A, platform: "facebook", status: "active", ...overrides };
}

/** In-memory stand-in for the database, with the same "one row per account / post / day" rule. */
class MemoryStore implements AnalyticsSyncStore {
  accounts: SyncAccount[] = [];
  variants = new Map<string, SyncVariant[]>();
  rows = new Map<string, SnapshotInsert>();
  upserts = 0;
  failUpsertFor: string | null = null;

  async listAccounts({ afterId, limit, accountIds }: Parameters<AnalyticsSyncStore["listAccounts"]>[0]) {
    return this.accounts
      .filter((item) => item.status !== "disconnected")
      .filter((item) => (accountIds ? accountIds.includes(item.id) : true))
      .sort((a, b) => a.id.localeCompare(b.id))
      .filter((item) => (afterId ? item.id > afterId : true))
      .slice(0, limit);
  }

  async listRecentCaptures(item: SyncAccount, sinceDay: string) {
    return [...this.rows.values()]
      .filter((row) => row.social_account_id === item.id && row.snapshot_date >= sinceDay)
      .map((row) => ({
        scope: row.scope,
        postVariantId: row.post_variant_id ?? null,
        capturedAt: row.captured_at ?? "",
      }));
  }

  async getLatestAccountDay(item: SyncAccount) {
    const days = [...this.rows.values()]
      .filter((row) => row.social_account_id === item.id && row.scope === "account")
      .map((row) => row.snapshot_date)
      .sort();
    return days[days.length - 1] ?? null;
  }

  async listPublishedVariants(item: SyncAccount, publishedSince: string, limit: number) {
    return (this.variants.get(item.id) ?? [])
      .filter((variant) => variant.publishedAt >= publishedSince)
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
      .slice(0, limit);
  }

  async upsertSnapshots(rows: SnapshotInsert[]) {
    if (rows.some((row) => row.social_account_id === this.failUpsertFor)) throw new Error("database unavailable");
    this.upserts += 1;
    for (const row of rows) {
      this.rows.set(`${row.social_account_id}|${row.scope}|${row.post_variant_id ?? ""}|${row.snapshot_date}`, row);
    }
  }

  rowsOf(accountId: string, scope: "account" | "post") {
    return [...this.rows.values()]
      .filter((row) => row.social_account_id === accountId && row.scope === scope)
      .sort((a, b) => a.snapshot_date.localeCompare(b.snapshot_date));
  }
}

type FakeAdapter = {
  capabilities: { analytics: { account: boolean; post: boolean } };
  fetchAccountMetrics: ReturnType<typeof vi.fn<(ctx: AdapterContext, range: { since: Date; until: Date }) => Promise<AccountMetrics[]>>>;
  fetchPostMetrics: ReturnType<typeof vi.fn<(ctx: AdapterContext, ids: string[]) => Promise<PostMetrics[]>>>;
};

function fakeAdapter(): FakeAdapter {
  return {
    capabilities: { analytics: { account: true, post: true } },
    fetchAccountMetrics: vi.fn(async (_ctx, range) => {
      // One day of numbers for the last day of the requested range.
      const day = new Date(range.until.getTime() - 1).toISOString().slice(0, 10);
      return [{ ...EMPTY, date: day, views: 200, likes: 8, commentsCount: 2, raw: { page_media_view: 200 } }];
    }),
    fetchPostMetrics: vi.fn(async (_ctx, ids) =>
      ids.map((externalPostId) => ({
        ...EMPTY,
        externalPostId,
        capturedAt: new Date(),
        impressions: 1000,
        likes: 40,
        commentsCount: 10,
        raw: { impressions: 1000 },
      })),
    ),
  };
}

let now: Date;
let store: MemoryStore;
let adapters: Partial<Record<PlatformId, FakeAdapter>>;
let getContext: ReturnType<typeof vi.fn<NonNullable<SyncAnalyticsDeps["getContext"]>>>;

function deps(extra: Partial<SyncAnalyticsDeps> = {}): SyncAnalyticsDeps {
  return {
    store,
    now: () => now,
    getContext,
    getAdapter: (platform) => {
      const adapter = adapters[platform];
      if (!adapter) throw new Error(`no adapter for ${platform}`);
      return adapter as unknown as ReturnType<NonNullable<SyncAnalyticsDeps["getAdapter"]>>;
    },
    ...extra,
  };
}

const cronCtx = (elapsedMs = 0) => ({ runId: "run-1", elapsedMs: () => elapsedMs });

beforeEach(() => {
  now = new Date("2026-11-30T12:00:00.000Z");
  store = new MemoryStore();
  adapters = { facebook: fakeAdapter(), youtube: fakeAdapter(), linkedin: fakeAdapter() };
  getContext = vi.fn(async (ref) => ({ socialAccountId: ref.socialAccountId, workspaceId: ref.workspaceId }) as AdapterContext);
  log.warn.mockClear();
});

describe("toSnapshotRow", () => {
  it("keeps unreported metrics null and stores the formula with the rate", () => {
    const row = toSnapshotRow({
      account: account("acc-1"),
      postVariantId: null,
      day: "2026-11-30",
      capturedAt: now,
      values: { ...EMPTY, views: 200, likes: 8, commentsCount: 2 },
      raw: { page_media_view: 200 },
    });
    expect(row).toMatchObject({
      workspace_id: WS_A,
      social_account_id: "acc-1",
      scope: "account",
      post_variant_id: null,
      platform: "facebook",
      snapshot_date: "2026-11-30",
      impressions: null,
      reach: null,
      shares: null,
      saves: null,
      views: 200,
      likes: 8,
      comments_count: 2,
      engagement_rate: 0.05,
      raw_metrics: { page_media_view: 200, formula: "(likes + comments_count) / views" },
    });
  });

  it("stores no rate when it cannot be computed", () => {
    const row = toSnapshotRow({
      account: account("acc-1"),
      postVariantId: "variant-1",
      day: "2026-11-30",
      capturedAt: now,
      values: { ...EMPTY, likes: 5 },
      raw: {},
    });
    expect(row.scope).toBe("post");
    expect(row.engagement_rate).toBeNull();
    expect(row.raw_metrics).toEqual({ formula: null });
  });
});

describe("postSyncIntervalMs", () => {
  it("measures new posts hourly, then every six hours, then daily", () => {
    expect(postSyncIntervalMs(3 * HOUR)).toBe(HOUR);
    expect(postSyncIntervalMs(3 * DAY)).toBe(6 * HOUR);
    expect(postSyncIntervalMs(10 * DAY)).toBe(DAY);
  });
});

describe("runSyncAnalytics", () => {
  it("stores account and post snapshots with the workspace of the account row", async () => {
    store.accounts = [account("acc-1", { workspaceId: WS_B })];
    store.variants.set("acc-1", [{ id: "variant-1", externalPostId: "ext-1", publishedAt: "2026-11-29T12:00:00.000Z" }]);

    const stats = await runSyncAnalytics(cronCtx(), deps());

    expect(stats).toMatchObject({ accountsSeen: 1, accountsSynced: 1, accountsFailed: 0, accountSnapshots: 1, postSnapshots: 1 });
    expect(getContext).toHaveBeenCalledWith({ socialAccountId: "acc-1", workspaceId: WS_B });
    expect([...store.rows.values()].every((row) => row.workspace_id === WS_B)).toBe(true);
    expect(store.rowsOf("acc-1", "post")[0]).toMatchObject({
      post_variant_id: "variant-1",
      snapshot_date: "2026-11-30",
      impressions: 1000,
      views: null,
      engagement_rate: 0.05,
    });
  });

  it("asks for 14 days on the first sync and only the recent days afterwards", async () => {
    store.accounts = [account("acc-1")];
    await runSyncAnalytics(cronCtx(), deps());

    const first = adapters.facebook!.fetchAccountMetrics.mock.calls[0]![1];
    expect(first.since.toISOString()).toBe("2026-11-17T00:00:00.000Z");
    expect(first.until.toISOString()).toBe("2026-12-01T00:00:00.000Z");

    now = new Date("2026-12-01T12:00:00.000Z");
    await runSyncAnalytics(cronCtx(), deps());
    const second = adapters.facebook!.fetchAccountMetrics.mock.calls[1]![1];
    // Newest stored day is 30 Nov; two days before it are read again.
    expect(second.since.toISOString()).toBe("2026-11-28T00:00:00.000Z");
    expect(second.until.toISOString()).toBe("2026-12-02T00:00:00.000Z");
  });

  it("is idempotent: a second run fetches nothing, a later one updates the same rows", async () => {
    store.accounts = [account("acc-1")];
    store.variants.set("acc-1", [{ id: "variant-1", externalPostId: "ext-1", publishedAt: "2026-11-25T12:00:00.000Z" }]);

    await runSyncAnalytics(cronCtx(), deps());
    const rowsAfterFirst = store.rows.size;
    const second = await runSyncAnalytics(cronCtx(), deps());

    expect(second).toMatchObject({ accountsNotDue: 1, accountSnapshots: 0, postSnapshots: 0 });
    expect(adapters.facebook!.fetchAccountMetrics).toHaveBeenCalledTimes(1);
    expect(adapters.facebook!.fetchPostMetrics).toHaveBeenCalledTimes(1);

    now = new Date(now.getTime() + 7 * HOUR);
    const third = await runSyncAnalytics(cronCtx(), deps());
    expect(third).toMatchObject({ accountsSynced: 1, accountSnapshots: 1, postSnapshots: 1 });
    // Same UTC day: the rows were updated, not added.
    expect(store.rows.size).toBe(rowsAfterFirst);
    expect(store.rowsOf("acc-1", "account")[0]?.captured_at).toBe(now.toISOString());
  });

  it("skips an account that needs to be reconnected without touching its credentials", async () => {
    store.accounts = [account("acc-1", { status: "needs_reauth" }), account("acc-2")];

    const stats = await runSyncAnalytics(cronCtx(), deps());

    expect(stats).toMatchObject({ accountsSeen: 2, accountsSkippedReauth: 1, accountsSynced: 1 });
    expect(getContext).toHaveBeenCalledTimes(1);
    expect(getContext).toHaveBeenCalledWith({ socialAccountId: "acc-2", workspaceId: WS_A });
    expect(store.rowsOf("acc-1", "account")).toHaveLength(0);
  });

  it("records a failing account and goes on with the next one", async () => {
    store.accounts = [account("acc-1"), account("acc-2"), account("acc-3")];
    adapters.facebook!.fetchAccountMetrics.mockImplementationOnce(async () => {
      throw new SocialApiError({ category: "platform", platform: "facebook", message: "Service unavailable" });
    });
    getContext.mockImplementation(async (ref) => {
      if (ref.socialAccountId === "acc-2") {
        throw new SocialApiError({ category: "auth", platform: "facebook", message: "Reconnect the account" });
      }
      return { socialAccountId: ref.socialAccountId, workspaceId: ref.workspaceId } as AdapterContext;
    });

    const stats = await runSyncAnalytics(cronCtx(), deps());

    expect(stats).toMatchObject({ accountsSeen: 3, accountsFailed: 2, accountsSynced: 1, failed_platform: 1, failed_auth: 1 });
    expect(store.rowsOf("acc-3", "account")).toHaveLength(1);
    expect(log.warn).toHaveBeenCalledTimes(2);
  });

  it("still measures posts when the account metrics fail with a temporary error", async () => {
    store.accounts = [account("acc-1")];
    store.variants.set("acc-1", [{ id: "variant-1", externalPostId: "ext-1", publishedAt: "2026-11-29T12:00:00.000Z" }]);
    adapters.facebook!.fetchAccountMetrics.mockRejectedValueOnce(new Error("socket hang up"));

    const stats = await runSyncAnalytics(cronCtx(), deps());

    expect(stats).toMatchObject({ accountsFailed: 1, failed_unknown: 1, postSnapshots: 1, accountSnapshots: 0 });
  });

  it("isolates a database failure of one account", async () => {
    store.accounts = [account("acc-1"), account("acc-2")];
    store.failUpsertFor = "acc-1";

    const stats = await runSyncAnalytics(cronCtx(), deps());

    expect(stats).toMatchObject({ accountsFailed: 1, accountsSynced: 1 });
    expect(store.rowsOf("acc-2", "account")).toHaveLength(1);
  });

  it("leaves a platform alone for the rest of the run once its quota is used up", async () => {
    store.accounts = [
      account("acc-1", { platform: "youtube" }),
      account("acc-2", { platform: "youtube" }),
      account("acc-3", { platform: "facebook" }),
    ];
    adapters.youtube!.fetchAccountMetrics.mockRejectedValueOnce(
      new SocialApiError({ category: "quota", platform: "youtube", message: "Daily quota used up" }),
    );

    const stats = await runSyncAnalytics(cronCtx(), deps());

    expect(stats).toMatchObject({ accountsFailed: 1, failed_quota: 1, accountsSkippedQuota: 1, accountsSynced: 1 });
    expect(adapters.youtube!.fetchAccountMetrics).toHaveBeenCalledTimes(1);
    expect(adapters.youtube!.fetchPostMetrics).not.toHaveBeenCalled();
    expect(store.rowsOf("acc-3", "account")).toHaveLength(1);
  });

  it("stops starting accounts when the time budget is used up", async () => {
    store.accounts = [account("acc-1"), account("acc-2")];

    const stats = await runSyncAnalytics(cronCtx(300_000), deps());

    expect(stats).toMatchObject({ stoppedEarly: true, accountsSeen: 0 });
    expect(getContext).not.toHaveBeenCalled();
  });

  it("measures only posts that are due and caps the number per run", async () => {
    store.accounts = [account("acc-1")];
    const variants: SyncVariant[] = Array.from({ length: 5 }, (_, index) => ({
      id: `variant-${index}`,
      externalPostId: `ext-${index}`,
      publishedAt: new Date(now.getTime() - 3 * DAY - index * HOUR).toISOString(),
    }));
    store.variants.set("acc-1", [
      ...variants,
      // Older than 30 days: not measured any more.
      { id: "variant-old", externalPostId: "ext-old", publishedAt: new Date(now.getTime() - 40 * DAY).toISOString() },
    ]);
    // variant-0 was measured two hours ago (a 3-day-old post is due every six hours).
    await store.upsertSnapshots([
      toSnapshotRow({
        account: account("acc-1"),
        postVariantId: "variant-0",
        day: "2026-11-30",
        capturedAt: new Date(now.getTime() - 2 * HOUR),
        values: EMPTY,
        raw: {},
      }),
    ]);

    await runSyncAnalytics(cronCtx(), deps({ options: { maxPostsPerAccount: 3 } }));

    const asked = adapters.facebook!.fetchPostMetrics.mock.calls[0]![1];
    expect(asked).toHaveLength(3);
    expect(asked).not.toContain("ext-0");
    expect(asked).not.toContain("ext-old");
  });

  it("ignores a post the platform returned that was not asked for", async () => {
    store.accounts = [account("acc-1")];
    store.variants.set("acc-1", [{ id: "variant-1", externalPostId: "ext-1", publishedAt: "2026-11-29T12:00:00.000Z" }]);
    adapters.facebook!.fetchPostMetrics.mockResolvedValueOnce([
      { ...EMPTY, externalPostId: "someone-else", capturedAt: now, likes: 999, raw: {} },
    ]);

    const stats = await runSyncAnalytics(cronCtx(), deps());

    expect(stats.postSnapshots).toBe(0);
    expect(store.rowsOf("acc-1", "post")).toHaveLength(0);
  });

  it("does not store a day in the future or a malformed day", async () => {
    store.accounts = [account("acc-1")];
    adapters.facebook!.fetchAccountMetrics.mockResolvedValueOnce([
      { ...EMPTY, date: "2026-12-05", views: 1, raw: {} },
      { ...EMPTY, date: "yesterday", views: 1, raw: {} },
      { ...EMPTY, date: "2026-11-29", views: 7, raw: {} },
    ]);

    await runSyncAnalytics(cronCtx(), deps());

    expect(store.rowsOf("acc-1", "account").map((row) => row.snapshot_date)).toEqual(["2026-11-29"]);
  });

  it("skips platforms without an adapter or without analytics", async () => {
    store.accounts = [account("acc-1", { platform: "telegram" }), account("acc-2", { platform: "linkedin" })];
    adapters.linkedin!.capabilities.analytics = { account: false, post: false };

    const stats = await runSyncAnalytics(cronCtx(), deps());

    expect(stats).toMatchObject({ accountsSkippedUnsupported: 2, accountsSynced: 0 });
    expect(getContext).not.toHaveBeenCalled();
  });

  it("can be restricted to given accounts", async () => {
    store.accounts = [account("acc-1"), account("acc-2")];

    const stats = await runSyncAnalytics(cronCtx(), deps({ accountIds: ["acc-2"] }));

    expect(stats.accountsSeen).toBe(1);
    expect(store.rowsOf("acc-1", "account")).toHaveLength(0);
    expect(store.rowsOf("acc-2", "account")).toHaveLength(1);
  });
});
