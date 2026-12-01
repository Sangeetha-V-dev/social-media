// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    throw new Error("The test must pass an admin client.");
  },
}));

import type { AdminSupabaseClient } from "@/lib/supabase/admin";

import { runCleanup } from "./worker";

// ---------------------------------------------------------------------------
// In-memory admin client: tables, the storage bucket and the two RPCs the job uses.
// Each statement is applied atomically when awaited, like one SQL statement.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;
type DbError = { code: string; message: string };
type Result = { data: unknown; error: DbError | null };
type Operation = "select" | "update" | "delete";

class FakeQuery implements PromiseLike<Result> {
  private readonly filters: ((row: Row) => boolean)[] = [];
  private max = Number.POSITIVE_INFINITY;
  private sortBy: string | null = null;
  private returning: boolean;

  constructor(
    private readonly db: FakeDb,
    private readonly table: string,
    private readonly operation: Operation,
    private readonly payload: Row | null,
  ) {
    this.returning = operation === "select";
  }

  select(): this {
    this.returning = true;
    return this;
  }
  eq(column: string, value: unknown): this {
    this.filters.push((row) => row[column] === value);
    return this;
  }
  in(column: string, values: unknown[]): this {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }
  not(column: string, operator: string, value: unknown): this {
    if (operator !== "is" || value !== null) throw new Error("The fake only knows not(column, 'is', null).");
    this.filters.push((row) => (row[column] ?? null) !== null);
    return this;
  }
  lt(column: string, value: string): this {
    this.filters.push((row) => typeof row[column] === "string" && (row[column] as string) < value);
    return this;
  }
  gt(column: string, value: string): this {
    this.filters.push((row) => typeof row[column] === "string" && (row[column] as string) > value);
    return this;
  }
  order(column: string): this {
    this.sortBy = column;
    return this;
  }
  limit(count: number): this {
    this.max = count;
    return this;
  }

  private run(): Result {
    this.db.beforeStatement?.(this.table, this.operation);
    this.db.statements.push({ table: this.table, operation: this.operation });
    const failure = this.db.fail.get(`${this.table}:${this.operation}`);
    if (failure) return { data: null, error: failure };

    const rows = this.db.rows(this.table);
    let matched = rows.filter((row) => this.filters.every((filter) => filter(row)));
    const key = this.sortBy;
    if (key) matched = [...matched].sort((a, b) => String(a[key]).localeCompare(String(b[key])));
    matched = matched.slice(0, this.max);

    if (this.operation === "update") for (const row of matched) Object.assign(row, this.payload);
    if (this.operation === "delete") {
      this.db.tables.set(
        this.table,
        rows.filter((row) => !matched.includes(row)),
      );
    }
    return { data: this.returning ? matched.map((row) => ({ ...row })) : null, error: null };
  }

  then<A = Result, B = never>(
    onfulfilled?: ((value: Result) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve()
      .then(() => this.run())
      .then(onfulfilled, onrejected);
  }
}

class FakeDb {
  readonly tables = new Map<string, Row[]>();
  readonly statements: { table: string; operation: Operation }[] = [];
  /** `"<table>:<operation>"` → the error every such statement returns. */
  readonly fail = new Map<string, DbError>();
  beforeStatement: ((table: string, operation: Operation) => void) | null = null;

  /** Objects in the `media` bucket. */
  readonly objects = new Set<string>();
  readonly removeCalls: string[] = [];
  /** Paths the storage API refuses to remove. */
  readonly unremovable = new Set<string>();

  /** `usage_counters.storage_bytes` per workspace. */
  readonly storageBytes = new Map<string, number>();
  readonly usageCalls: { workspaceId: string; amount: number }[] = [];
  usageError: DbError | null = null;

  retention: Result = { data: { oauth_states_deleted: 3, webhook_events_deleted: 12, net_http_responses_deleted: null }, error: null };
  retentionCalls = 0;

  rows(table: string): Row[] {
    let rows = this.tables.get(table);
    if (!rows) {
      rows = [];
      this.tables.set(table, rows);
    }
    return rows;
  }

  from(table: string) {
    return {
      select: () => new FakeQuery(this, table, "select", null),
      update: (payload: Row) => new FakeQuery(this, table, "update", payload),
      delete: () => new FakeQuery(this, table, "delete", null),
    };
  }

  async rpc(name: string, args?: { p_workspace_id: string; p_metric: string; p_amount: number }): Promise<Result> {
    if (name === "run_retention_cleanup") {
      this.retentionCalls += 1;
      return this.retention;
    }
    if (name === "increment_usage" && args) {
      if (this.usageError) return { data: null, error: this.usageError };
      this.usageCalls.push({ workspaceId: args.p_workspace_id, amount: args.p_amount });
      const value = Math.max((this.storageBytes.get(args.p_workspace_id) ?? 0) + args.p_amount, 0);
      this.storageBytes.set(args.p_workspace_id, value);
      return { data: value, error: null };
    }
    throw new Error(`The fake has no RPC ${name}.`);
  }

  readonly storage = {
    from: (bucket: string) => ({
      remove: async (paths: string[]) => {
        if (bucket !== "media") throw new Error("Only the media bucket exists in the fake.");
        for (const path of paths) {
          this.removeCalls.push(path);
          if (this.unremovable.has(path)) return { data: null, error: { message: "storage is down" } };
          this.objects.delete(path);
        }
        return { data: [], error: null };
      },
    }),
  };

  asAdmin(): AdminSupabaseClient {
    return this as unknown as AdminSupabaseClient;
  }
}

// ---------------------------------------------------------------------------

const NOW = new Date("2026-11-30T04:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const WS_A = "aaaaaaaa-0000-4000-8000-000000000001";
const WS_B = "bbbbbbbb-0000-4000-8000-000000000002";
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

let db: FakeDb;
let nextAsset = 0;

function seedAsset(overrides: Row = {}): { id: string; path: string } {
  nextAsset += 1;
  const id = `00000000-0000-4000-8000-${String(nextAsset).padStart(12, "0")}`;
  const workspaceId = (overrides.workspace_id as string | undefined) ?? WS_A;
  const path = (overrides.storage_path as string | undefined) ?? `${workspaceId}/${id}/file.png`;
  db.rows("media_assets").push({
    id,
    workspace_id: workspaceId,
    bucket: "media",
    storage_path: path,
    size_bytes: 1000,
    status: "ready",
    deleted_at: null,
    created_at: ago(90 * DAY),
    ...overrides,
  });
  if (overrides.withObject !== false) db.objects.add(path);
  return { id, path };
}

const assetIds = () => db.rows("media_assets").map((row) => row.id);
const run = (elapsedMs: () => number = () => 0) =>
  runCleanup({ runId: "run-1", elapsedMs }, { admin: db.asAdmin(), now: () => NOW });

beforeEach(() => {
  vi.resetAllMocks();
  db = new FakeDb();
  nextAsset = 0;
  db.storageBytes.set(WS_A, 10_000);
  db.storageBytes.set(WS_B, 5_000);
});

describe("runCleanup: retention", () => {
  it("runs the database retention function once and reports its counters", async () => {
    const stats = await run();
    expect(db.retentionCalls).toBe(1);
    expect(stats).toMatchObject({
      oauth_states_deleted: 3,
      webhook_events_deleted: 12,
      // A table the function could not clean stays "unknown", not zero.
      net_http_responses_deleted: null,
      steps_failed: 0,
      failed_steps: null,
      stopped_early: false,
    });
  });

  it("leaves oauth_states to the database function, which waits for expires_at", async () => {
    db.rows("oauth_states").push({ id: "pending-selection", expires_at: ago(-5 * 60 * 1000) });
    await run();
    expect(db.statements.some((statement) => statement.table === "oauth_states")).toBe(false);
    expect(db.rows("oauth_states")).toHaveLength(1);
  });
});

describe("runCleanup: soft-deleted media", () => {
  it("removes file and row after 30 days and gives the bytes back to the asset's own workspace", async () => {
    const old = seedAsset({ deleted_at: ago(31 * DAY), size_bytes: 4000 });
    const other = seedAsset({ workspace_id: WS_B, deleted_at: ago(45 * DAY), size_bytes: 500 });
    const recent = seedAsset({ deleted_at: ago(29 * DAY) });
    const live = seedAsset();

    const stats = await run();

    expect(assetIds()).toEqual([recent.id, live.id]);
    expect(db.objects.has(old.path)).toBe(false);
    expect(db.objects.has(other.path)).toBe(false);
    expect(db.objects.has(recent.path)).toBe(true);
    expect(db.objects.has(live.path)).toBe(true);
    expect(db.usageCalls).toEqual([
      { workspaceId: WS_A, amount: -4000 },
      { workspaceId: WS_B, amount: -500 },
    ]);
    expect(db.storageBytes.get(WS_A)).toBe(6000);
    expect(db.storageBytes.get(WS_B)).toBe(4500);
    expect(stats).toMatchObject({ media_purged: 2, media_bytes_released: 4500, media_failed: 0, media_still_referenced: 0 });
  });

  it("gives the quota back exactly once, however often the job runs", async () => {
    seedAsset({ deleted_at: ago(40 * DAY), size_bytes: 4000 });

    const first = await run();
    const second = await run();

    expect(first).toMatchObject({ media_purged: 1, media_bytes_released: 4000 });
    expect(second).toMatchObject({ media_purged: 0, media_bytes_released: 0 });
    expect(db.usageCalls).toHaveLength(1);
    expect(db.storageBytes.get(WS_A)).toBe(6000);
  });

  it("gives the quota back exactly once when two runs overlap", async () => {
    seedAsset({ deleted_at: ago(40 * DAY), size_bytes: 4000 });
    seedAsset({ deleted_at: ago(41 * DAY), size_bytes: 1000 });

    const [a, b] = await Promise.all([run(), run()]);

    expect(Number(a.media_purged) + Number(b.media_purged)).toBe(2);
    expect(db.usageCalls.map((call) => call.amount).sort()).toEqual([-1000, -4000]);
    expect(db.storageBytes.get(WS_A)).toBe(5000);
    expect(assetIds()).toEqual([]);
  });

  it("releases nothing for an asset that was never counted (not ready)", async () => {
    seedAsset({ deleted_at: ago(40 * DAY), status: "failed", withObject: false });
    const stats = await run();
    expect(stats).toMatchObject({ media_purged: 1, media_bytes_released: 0 });
    expect(db.usageCalls).toEqual([]);
  });

  it("leaves an asset alone while a post still points at it", async () => {
    const used = seedAsset({ deleted_at: ago(40 * DAY) });
    db.rows("post_media").push({ id: "pm-1", workspace_id: WS_A, media_asset_id: used.id });

    const stats = await run();

    expect(assetIds()).toEqual([used.id]);
    expect(db.objects.has(used.path)).toBe(true);
    expect(db.usageCalls).toEqual([]);
    expect(stats).toMatchObject({ media_purged: 0, media_still_referenced: 1 });
  });

  it("keeps the row and the quota when the file cannot be removed, and finishes on a later run", async () => {
    const asset = seedAsset({ deleted_at: ago(40 * DAY), size_bytes: 4000 });
    db.unremovable.add(asset.path);

    const first = await run();
    expect(first).toMatchObject({ media_purged: 0, media_failed: 1, media_bytes_released: 0 });
    expect(assetIds()).toEqual([asset.id]);
    expect(db.usageCalls).toEqual([]);

    db.unremovable.clear();
    const second = await run();
    expect(second).toMatchObject({ media_purged: 1, media_bytes_released: 4000 });
    expect(db.usageCalls).toHaveLength(1);
  });

  it("refuses a storage path outside the asset's workspace folder", async () => {
    const foreign = seedAsset({ deleted_at: ago(40 * DAY), storage_path: `${WS_B}/stolen/file.png` });
    const stats = await run();
    expect(db.removeCalls).toEqual([]);
    expect(db.objects.has(foreign.path)).toBe(true);
    expect(assetIds()).toEqual([foreign.id]);
    expect(stats).toMatchObject({ media_purged: 0, media_failed: 1 });
  });

  it("reports a quota that could not be given back instead of hiding it", async () => {
    const asset = seedAsset({ deleted_at: ago(40 * DAY), size_bytes: 4000 });
    db.usageError = { code: "XX000", message: "down" };

    const stats = await run();

    expect(stats).toMatchObject({ media_purged: 1, media_bytes_released: 0, media_quota_release_failed: 1 });
    expect(mocks.logger.error).toHaveBeenCalledWith(
      "media.quota_release_failed",
      expect.objectContaining({ workspaceId: WS_A, assetId: asset.id, bytes: 4000 }),
    );
  });
});

describe("runCleanup: abandoned uploads", () => {
  it("removes uploads stuck for more than 24 hours with their partial file, and no quota", async () => {
    const stuck = seedAsset({ status: "uploading", created_at: ago(25 * HOUR) });
    const noFile = seedAsset({ status: "uploading", created_at: ago(3 * DAY), withObject: false });
    const fresh = seedAsset({ status: "uploading", created_at: ago(23 * HOUR) });
    const ready = seedAsset({ created_at: ago(3 * DAY) });

    const stats = await run();

    expect(assetIds()).toEqual([fresh.id, ready.id]);
    expect(db.objects.has(stuck.path)).toBe(false);
    expect(db.removeCalls).toEqual(expect.arrayContaining([stuck.path, noFile.path]));
    expect(db.objects.has(fresh.path)).toBe(true);
    expect(db.objects.has(ready.path)).toBe(true);
    expect(db.usageCalls).toEqual([]);
    expect(stats).toMatchObject({ uploads_reaped: 2, uploads_failed: 0 });
  });

  it("also removes the rows of uploads that were refused more than 24 hours ago", async () => {
    seedAsset({ status: "failed", created_at: ago(2 * DAY), withObject: false });
    const recent = seedAsset({ status: "failed", created_at: ago(HOUR), withObject: false });
    const stats = await run();
    expect(assetIds()).toEqual([recent.id]);
    expect(stats).toMatchObject({ uploads_reaped: 1 });
  });

  it("keeps an upload, and its file, that finishes while the job is looking at it", async () => {
    const racing = seedAsset({ status: "uploading", created_at: ago(25 * HOUR) });
    db.beforeStatement = (table, operation) => {
      // The browser's completeUploadAction wins just before the job claims the row.
      if (table === "media_assets" && operation === "update") {
        const row = db.rows("media_assets").find((item) => item.id === racing.id);
        if (row) row.status = "ready";
      }
    };

    const stats = await run();

    expect(assetIds()).toEqual([racing.id]);
    expect(db.objects.has(racing.path)).toBe(true);
    expect(stats).toMatchObject({ uploads_reaped: 0, uploads_failed: 0 });
  });

  it("leaves the row for the next run when the partial file cannot be removed", async () => {
    const stuck = seedAsset({ status: "uploading", created_at: ago(25 * HOUR) });
    db.unremovable.add(stuck.path);

    expect(await run()).toMatchObject({ uploads_reaped: 0, uploads_failed: 1 });
    // Claimed: the browser can no longer finish it, and the next run picks it up as `failed`.
    expect(db.rows("media_assets")[0]).toMatchObject({ id: stuck.id, status: "failed" });

    db.unremovable.clear();
    expect(await run()).toMatchObject({ uploads_reaped: 1 });
    expect(assetIds()).toEqual([]);
  });
});

describe("runCleanup: isolation and time budget", () => {
  it("still cleans media and uploads when the retention function fails", async () => {
    db.retention = { data: null, error: { code: "57014", message: "statement timeout" } };
    seedAsset({ deleted_at: ago(40 * DAY) });
    seedAsset({ status: "uploading", created_at: ago(2 * DAY) });

    const stats = await run();

    expect(stats).toMatchObject({ media_purged: 1, uploads_reaped: 1, steps_failed: 1, failed_steps: "retention" });
    expect(stats).not.toHaveProperty("oauth_states_deleted");
    expect(mocks.logger.error).toHaveBeenCalledWith("cleanup.step_failed", expect.objectContaining({ step: "retention" }));
  });

  it("treats an unexpected answer of the retention function as a failed step", async () => {
    db.retention = { data: "ok", error: null };
    expect(await run()).toMatchObject({ steps_failed: 1, failed_steps: "retention" });
  });

  it("still runs the retention function when the media tables cannot be read", async () => {
    db.fail.set("media_assets:select", { code: "XX000", message: "down" });
    const stats = await run();
    expect(stats).toMatchObject({ oauth_states_deleted: 3, steps_failed: 2, failed_steps: "media,uploads" });
  });

  it("fails the run when every step failed", async () => {
    db.retention = { data: null, error: { code: "XX000", message: "down" } };
    db.fail.set("media_assets:select", { code: "XX000", message: "down" });
    await expect(run()).rejects.toThrow("Every cleanup step failed.");
  });

  it("starts no step once the time budget is used up", async () => {
    seedAsset({ deleted_at: ago(40 * DAY) });
    const stats = await run(() => 300_000);
    expect(db.retentionCalls).toBe(0);
    expect(db.statements).toEqual([]);
    expect(stats).toMatchObject({ stopped_early: true, skipped_steps: "retention,media,uploads", steps_failed: 0 });
  });

  it("stops in the middle of a step when the budget runs out and leaves the rest for the next run", async () => {
    seedAsset({ deleted_at: ago(40 * DAY) });
    seedAsset({ deleted_at: ago(40 * DAY) });
    seedAsset({ deleted_at: ago(40 * DAY) });
    // Calls: before retention, before media, then once per asset; the budget ends at the second asset.
    let calls = 0;
    const stats = await run(() => {
      calls += 1;
      return calls <= 3 ? 0 : 300_000;
    });

    expect(stats).toMatchObject({ media_purged: 1, stopped_early: true, skipped_steps: "uploads" });
    expect(assetIds()).toHaveLength(2);
    expect(db.usageCalls).toHaveLength(1);
  });
});
