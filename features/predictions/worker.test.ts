import { beforeEach, describe, expect, it, vi } from "vitest";

import { baselineParametersSchema, modelEvaluationSchema, trainPredictionModel, type TrainingPost } from "@/lib/prediction";
import { makeSyntheticPosts, plantedEffect, SYNTHETIC_AS_OF } from "@/lib/prediction/synthetic.fixture";
import type { Json } from "@/types/database.types";

import type { StoredModelRow } from "./model";
import {
  buildTrainingPosts,
  mediaTypeOf,
  runTrainPredictions,
  sevenDayMetrics,
  type ModelInsert,
  type PendingActual,
  type PostSnapshot,
  type PredictionTrainStore,
  type TrainAccount,
  type TrainPredictionsDeps,
  type TrainVariant,
} from "./worker";

const log = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock("@/lib/logger", () => ({ logger: { ...log, child: () => log } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    throw new Error("The admin client is not available in unit tests");
  },
}));

const DAY = 86_400_000;
const WS = "aaaaaaaa-0000-4000-8000-000000000001";
/** Eight days after the newest synthetic post, so every post has had its seventh day. */
const NOW = new Date(SYNTHETIC_AS_OF.getTime() + 8 * DAY);

const MEDIA_KINDS = { none: [], image: ["image"], video: ["video"], carousel: ["image", "image"] } as const;

function account(id: string, overrides: Partial<TrainAccount> = {}): TrainAccount {
  return { id, workspaceId: WS, platform: "instagram", timeZone: "UTC", ...overrides };
}

/** The store rows a synthetic training post would have come from. */
function toRows(posts: readonly TrainingPost[], prefix = ""): { variants: TrainVariant[]; snapshots: PostSnapshot[] } {
  const variants = posts.map((post) => ({
    id: `${prefix}${post.id}`,
    postId: `parent-${prefix}${post.id}`,
    publishedAt: post.publishedAt,
    text: post.features.text_length === "short" ? "Short caption #one" : `${"A longer caption. ".repeat(8)}#one #two`,
    hasLinkAttachment: false,
    mediaKinds: [...MEDIA_KINDS[post.features.media_type]],
  }));
  const snapshots = posts.map((post) => ({
    postVariantId: `${prefix}${post.id}`,
    snapshotDate: new Date(Date.parse(post.publishedAt) + 7 * DAY).toISOString().slice(0, 10),
    impressions: post.metrics.impressions,
    views: null,
    likes: post.metrics.likes,
    commentsCount: post.metrics.comments,
    engagementRate: post.metrics.engagement_rate,
  }));
  return { variants, snapshots };
}

type MemoryModel = StoredModelRow & { workspace_id: string };

class MemoryStore implements PredictionTrainStore {
  accounts: TrainAccount[] = [];
  variants = new Map<string, TrainVariant[]>();
  snapshots = new Map<string, PostSnapshot[]>();
  models: MemoryModel[] = [];
  pending: PendingActual[] = [];
  actuals = new Map<string, { actual: Json; evaluatedAt: string }>();
  failFor: string | null = null;
  /** The next promotion fails as the database function would: nothing changes. */
  failPromotion = false;
  promotions: string[] = [];
  private nextId = 1;

  async listAccounts({ afterId, limit, accountIds }: Parameters<PredictionTrainStore["listAccounts"]>[0]) {
    return this.accounts
      .filter((item) => (accountIds ? accountIds.includes(item.id) : true))
      .sort((a, b) => a.id.localeCompare(b.id))
      .filter((item) => (afterId ? item.id > afterId : true))
      .slice(0, limit);
  }

  async listPublishedVariants(item: TrainAccount, since: string, until: string, limit: number) {
    if (item.id === this.failFor) throw new Error("database unavailable");
    return (this.variants.get(item.id) ?? [])
      .filter((variant) => variant.publishedAt >= since && variant.publishedAt <= until)
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
      .slice(0, limit);
  }

  async listPostSnapshots(item: Pick<TrainAccount, "id" | "workspaceId">, variantIds: readonly string[], fromDay: string, toDay: string) {
    return (this.snapshots.get(item.id) ?? []).filter(
      (snapshot) =>
        variantIds.includes(snapshot.postVariantId) && snapshot.snapshotDate >= fromDay && snapshot.snapshotDate <= toDay,
    );
  }

  async getModelState(item: TrainAccount) {
    const own = this.models.filter((model) => model.social_account_id === item.id);
    const latest = [...own].sort((a, b) => b.version - a.version)[0] ?? null;
    return { active: own.find((model) => model.status === "active") ?? null, latest };
  }

  async insertModel(item: TrainAccount, model: ModelInsert) {
    const id = `model-${this.nextId++}`;
    this.models.push({
      id,
      workspace_id: item.workspaceId,
      social_account_id: item.id,
      version: model.version,
      status: model.status,
      trained_at: model.trainedAt,
      training_sample_size: model.trainingSampleSize,
      training_range: model.trainingRange,
      parameters: model.parameters,
      evaluation: model.evaluation,
    });
    return id;
  }

  async retireModel(item: TrainAccount, modelId: string) {
    const model = this.models.find((row) => row.id === modelId && row.social_account_id === item.id);
    if (!model) throw new Error("model not found");
    model.status = "retired";
  }

  /** As `promote_prediction_model`: both changes or neither. */
  async promoteModel(item: TrainAccount, modelId: string) {
    const model = this.models.find((row) => row.id === modelId && row.social_account_id === item.id);
    if (!model) throw new Error("model not found");
    if (this.failPromotion) {
      this.failPromotion = false;
      throw new Error("database unavailable");
    }
    if (model.status === "insufficient_data") throw new Error("CONFLICT: model_not_promotable");
    for (const row of this.models) {
      if (row.social_account_id === item.id && row.status === "active") row.status = "retired";
    }
    model.status = "active";
    this.promotions.push(modelId);
  }

  async refreshInsufficientModel(
    _item: TrainAccount,
    modelId: string,
    patch: { trainedAt: string; trainingSampleSize: number; trainingRange: string | null },
  ) {
    const model = this.models.find((row) => row.id === modelId);
    if (!model) throw new Error("model not found");
    model.trained_at = patch.trainedAt;
    model.training_sample_size = patch.trainingSampleSize;
    model.training_range = patch.trainingRange;
  }

  async listPendingActuals() {
    return this.pending.filter((item) => !this.actuals.has(item.id));
  }

  async saveActual(pending: PendingActual, actual: Json, evaluatedAt: string) {
    this.actuals.set(pending.id, { actual, evaluatedAt });
  }

  seed(item: TrainAccount, posts: readonly TrainingPost[]) {
    const rows = toRows(posts, `${item.id}-`);
    this.accounts.push(item);
    this.variants.set(item.id, rows.variants);
    this.snapshots.set(item.id, rows.snapshots);
  }

  modelsOf(accountId: string) {
    return this.models.filter((model) => model.social_account_id === accountId).sort((a, b) => a.version - b.version);
  }
}

let store: MemoryStore;
let now: Date;

const cronCtx = (elapsedMs = 0) => ({ runId: "run-1", elapsedMs: () => elapsedMs });
const deps = (extra: Partial<TrainPredictionsDeps> = {}): TrainPredictionsDeps => ({ store, now: () => now, ...extra });

// 160 days (plus up to a week for the Tuesday shift) keeps every post inside the 180-day window at NOW.
const patterned = (count: number) =>
  makeSyntheticPosts({ count, seed: 7, logEffect: plantedEffect, tuesdayEveningShare: 0.15, days: 160 });

/** A stored evaluation whose held-out error is `factor` × the naive baseline's. */
function evaluationWithRelativeError(posts: readonly TrainingPost[], factor: number): Json {
  const trained = trainPredictionModel(posts, { asOf: NOW });
  if (trained.status !== "ready") throw new Error("the fixture must train");
  return { ...trained.evaluation, mae: trained.evaluation.baseline_mae * factor } as unknown as Json;
}

function seedActiveModel(accountId: string, evaluation: Json) {
  store.models.push({
    id: "model-previous",
    workspace_id: WS,
    social_account_id: accountId,
    version: 1,
    status: "active",
    trained_at: "2026-06-01T03:00:00.000Z",
    training_sample_size: 150,
    training_range: "[2026-01-01,2026-05-20)",
    parameters: {},
    evaluation,
  });
}

beforeEach(() => {
  store = new MemoryStore();
  now = NOW;
  log.warn.mockClear();
});

describe("mediaTypeOf", () => {
  it("maps attached files to the model's media type", () => {
    expect(mediaTypeOf([])).toBe("none");
    expect(mediaTypeOf(["image"])).toBe("image");
    expect(mediaTypeOf(["gif"])).toBe("image");
    expect(mediaTypeOf(["video"])).toBe("video");
    expect(mediaTypeOf(["image", "video"])).toBe("carousel");
  });
});

describe("sevenDayMetrics", () => {
  const snapshot = (snapshotDate: string, values: Partial<PostSnapshot> = {}): PostSnapshot => ({
    postVariantId: "v",
    snapshotDate,
    impressions: null,
    views: null,
    likes: null,
    commentsCount: null,
    engagementRate: null,
    ...values,
  });

  it("takes the first snapshot from day 7 to day 10", () => {
    const result = sevenDayMetrics("2026-06-01T10:00:00.000Z", [
      snapshot("2026-06-05", { likes: 1 }),
      snapshot("2026-06-09", { likes: 9 }),
      snapshot("2026-06-08", { likes: 8, impressions: 100, commentsCount: 2, engagementRate: 0.1 }),
    ]);
    expect(result).toEqual({
      snapshotDate: "2026-06-08",
      metrics: { impressions: 100, likes: 8, comments: 2, engagement_rate: 0.1 },
    });
  });

  it("uses views where the platform reports no impressions, and keeps missing metrics null", () => {
    const result = sevenDayMetrics("2026-06-01T10:00:00.000Z", [snapshot("2026-06-08", { views: 250 })]);
    expect(result?.metrics).toEqual({ impressions: 250, likes: null, comments: null, engagement_rate: null });
  });

  it("gives null without a snapshot in the window: nothing is filled in", () => {
    expect(sevenDayMetrics("2026-06-01T10:00:00.000Z", [snapshot("2026-06-07"), snapshot("2026-06-12")])).toBeNull();
    expect(sevenDayMetrics("not a date", [snapshot("2026-06-08")])).toBeNull();
  });
});

describe("buildTrainingPosts", () => {
  it("rebuilds the features and metrics the model is trained on", () => {
    const posts = patterned(40);
    const rows = toRows(posts);
    const built = buildTrainingPosts(account("acc"), rows.variants, rows.snapshots);
    expect(built).toHaveLength(40);
    const first = posts[0]!;
    expect(built.find((post) => post.id === first.id)).toEqual(first);
  });

  it("leaves out posts without 7-day metrics and accounts of an unknown platform", () => {
    const rows = toRows(patterned(10));
    expect(buildTrainingPosts(account("acc"), rows.variants, rows.snapshots.slice(0, 4))).toHaveLength(4);
    expect(buildTrainingPosts(account("acc", { platform: "myspace" }), rows.variants, rows.snapshots)).toEqual([]);
    expect(buildTrainingPosts(account("acc", { timeZone: "Mars/Olympus" }), rows.variants, rows.snapshots)).toEqual([]);
  });
});

describe("runTrainPredictions: not enough data", () => {
  it("stores an insufficient_data row with no numbers for fewer than 30 measured posts", async () => {
    store.seed(account("acc-1"), patterned(12));

    const stats = await runTrainPredictions(cronCtx(), deps());

    expect(stats).toMatchObject({ accountsSeen: 1, modelsInsufficient: 1, modelsPromoted: 0 });
    const [model] = store.modelsOf("acc-1");
    expect(model).toMatchObject({
      status: "insufficient_data",
      version: 1,
      workspace_id: WS,
      training_sample_size: 12,
      parameters: {},
      evaluation: {},
    });
    expect(store.modelsOf("acc-1")).toHaveLength(1);
  });

  it("counts only posts that have 7-day metrics", async () => {
    const item = account("acc-1");
    store.seed(item, patterned(60));
    store.snapshots.set(item.id, (store.snapshots.get(item.id) ?? []).slice(0, 20));

    await runTrainPredictions(cronCtx(), deps());

    expect(store.modelsOf("acc-1")[0]).toMatchObject({ status: "insufficient_data", training_sample_size: 20 });
  });

  it("refreshes the same row on the next night instead of adding a version", async () => {
    store.seed(account("acc-1"), patterned(12));
    await runTrainPredictions(cronCtx(), deps());

    now = new Date(NOW.getTime() + DAY);
    await runTrainPredictions(cronCtx(), deps());

    const models = store.modelsOf("acc-1");
    expect(models).toHaveLength(1);
    expect(models[0]?.trained_at).toBe(now.toISOString());
  });

  it("retires an active model whose data no longer reaches the minimum", async () => {
    store.seed(account("acc-1"), patterned(12));
    seedActiveModel("acc-1", evaluationWithRelativeError(patterned(150), 0.5));

    const stats = await runTrainPredictions(cronCtx(), deps());

    expect(stats).toMatchObject({ modelsRetiredStale: 1, modelsInsufficient: 1 });
    expect(store.modelsOf("acc-1").map((model) => model.status)).toEqual(["retired", "insufficient_data"]);
  });
});

describe("runTrainPredictions: promotion rule", () => {
  it("makes the first ready model active, with parameters and an evaluation that parse", async () => {
    store.seed(account("acc-1"), patterned(150));

    const stats = await runTrainPredictions(cronCtx(), deps());

    expect(stats).toMatchObject({ modelsPromoted: 1, modelsNotPromoted: 0, modelsInsufficient: 0, accountsFailed: 0 });
    const [model] = store.modelsOf("acc-1");
    expect(model).toMatchObject({ status: "active", version: 1, training_sample_size: 150, trained_at: NOW.toISOString() });
    expect(model?.training_range).toMatch(/^\[\d{4}-\d{2}-\d{2},\d{4}-\d{2}-\d{2}\]$/);
    expect(modelEvaluationSchema.safeParse(model?.evaluation).success).toBe(true);
    expect(baselineParametersSchema.safeParse(model?.parameters).success).toBe(true);
  });

  it("promotes a version that is not worse and retires the previous one", async () => {
    const posts = patterned(150);
    store.seed(account("acc-1"), posts);
    // The current model was far worse than the naive baseline on its own held-out posts.
    seedActiveModel("acc-1", evaluationWithRelativeError(posts, 50));

    const stats = await runTrainPredictions(cronCtx(), deps());

    expect(stats).toMatchObject({ modelsPromoted: 1, modelsNotPromoted: 0 });
    expect(store.modelsOf("acc-1").map((model) => [model.version, model.status])).toEqual([
      [1, "retired"],
      [2, "active"],
    ]);
  });

  it("keeps the current model active when the new version is worse, and stores the new one as retired", async () => {
    const posts = patterned(150);
    store.seed(account("acc-1"), posts);
    // The current model had almost no held-out error: nothing realistic beats it.
    seedActiveModel("acc-1", evaluationWithRelativeError(posts, 0.0001));

    const stats = await runTrainPredictions(cronCtx(), deps());

    expect(stats).toMatchObject({ modelsPromoted: 0, modelsNotPromoted: 1 });
    const models = store.modelsOf("acc-1");
    expect(models.map((model) => [model.version, model.status])).toEqual([
      [1, "active"],
      [2, "retired"],
    ]);
    // The rejected version keeps its measured evaluation for the record.
    expect(modelEvaluationSchema.safeParse(models[1]?.evaluation).success).toBe(true);
  });

  it("never has two active models for an account", async () => {
    store.seed(account("acc-1"), patterned(150));
    seedActiveModel("acc-1", evaluationWithRelativeError(patterned(150), 50));

    await runTrainPredictions(cronCtx(), deps());

    expect(store.modelsOf("acc-1").filter((model) => model.status === "active")).toHaveLength(1);
  });

  it("promotes in one step: the new version is activated by a single store call", async () => {
    store.seed(account("acc-1"), patterned(150));
    seedActiveModel("acc-1", evaluationWithRelativeError(patterned(150), 50));

    await runTrainPredictions(cronCtx(), deps());

    const promoted = store.modelsOf("acc-1").find((model) => model.version === 2);
    expect(store.promotions).toEqual([promoted?.id]);
  });

  it("keeps the previous model active when the promotion fails, and reports the account as failed", async () => {
    store.seed(account("acc-1"), patterned(150));
    seedActiveModel("acc-1", evaluationWithRelativeError(patterned(150), 50));
    store.failPromotion = true;

    const stats = await runTrainPredictions(cronCtx(), deps());

    expect(stats).toMatchObject({ modelsPromoted: 0, accountsFailed: 1 });
    // The new version is stored, but the account still answers with the old one.
    expect(store.modelsOf("acc-1").map((model) => [model.version, model.status])).toEqual([
      [1, "active"],
      [2, "retired"],
    ]);
  });

  it("does not store a copy when the posts are the same as last night", async () => {
    store.seed(account("acc-1"), patterned(150));
    await runTrainPredictions(cronCtx(), deps());

    const stats = await runTrainPredictions(cronCtx(), deps());

    expect(stats).toMatchObject({ modelsUnchanged: 1, modelsPromoted: 0 });
    expect(store.modelsOf("acc-1")).toHaveLength(1);
  });
});

describe("runTrainPredictions: isolation and limits", () => {
  it("records a failing account and trains the others", async () => {
    store.seed(account("acc-1"), patterned(150));
    store.seed(account("acc-2"), patterned(150));
    store.failFor = "acc-1";

    const stats = await runTrainPredictions(cronCtx(), deps());

    expect(stats).toMatchObject({ accountsSeen: 2, accountsFailed: 1, modelsPromoted: 1 });
    expect(store.modelsOf("acc-1")).toHaveLength(0);
    expect(store.modelsOf("acc-2")[0]?.status).toBe("active");
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it("stops starting accounts when the time budget is used up", async () => {
    store.seed(account("acc-1"), patterned(150));

    const stats = await runTrainPredictions(cronCtx(300_000), deps());

    expect(stats).toMatchObject({ stoppedEarly: true, accountsSeen: 0 });
    expect(store.models).toHaveLength(0);
  });

  it("uses the workspace of the account row for every stored model", async () => {
    store.seed(account("acc-1", { workspaceId: "bbbbbbbb-0000-4000-8000-000000000001" }), patterned(150));

    await runTrainPredictions(cronCtx(), deps());

    expect(store.models.every((model) => model.workspace_id === "bbbbbbbb-0000-4000-8000-000000000001")).toBe(true);
  });
});

describe("runTrainPredictions: real results", () => {
  const pending = (id: string, postVariantId: string): PendingActual => ({
    id,
    workspaceId: WS,
    socialAccountId: "acc-1",
    postVariantId,
    publishedAt: "2026-06-20T09:00:00.000Z",
  });

  it("fills the real 7-day numbers of a stored estimate and leaves the others waiting", async () => {
    store.pending = [pending("result-1", "variant-1"), pending("result-2", "variant-2")];
    store.snapshots.set("acc-1", [
      {
        postVariantId: "variant-1",
        snapshotDate: "2026-06-27",
        impressions: null,
        views: 900,
        likes: 30,
        commentsCount: 4,
        engagementRate: 0.03778,
      },
      // Day 3 is not the 7-day point.
      { postVariantId: "variant-2", snapshotDate: "2026-06-23", impressions: 10, views: null, likes: 1, commentsCount: 0, engagementRate: 0.1 },
    ]);

    const stats = await runTrainPredictions(cronCtx(), deps());

    expect(stats).toMatchObject({ actualsFilled: 1, actualsWaiting: 1 });
    expect(store.actuals.get("result-1")).toEqual({
      actual: {
        impressions: 900,
        likes: 30,
        comments: 4,
        engagement_rate: 0.03778,
        snapshot_date: "2026-06-27",
        measured_after_days: 7,
      },
      evaluatedAt: NOW.toISOString(),
    });
    expect(store.actuals.has("result-2")).toBe(false);
  });
});
