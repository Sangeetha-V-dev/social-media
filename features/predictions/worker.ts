import "server-only";

import { isPlatformId } from "@/config/platforms";
import type { CronJobContext, CronJobStats } from "@/lib/cron/run-job";
import { logger } from "@/lib/logger";
import {
  extractFeatures,
  trainPredictionModel,
  TRAINING_WINDOW_DAYS,
  type MediaType,
  type PostMetrics,
  type PostPrediction,
  type TrainingPost,
} from "@/lib/prediction";
import { createAdminClient, type AdminSupabaseClient } from "@/lib/supabase/admin";
import type { Database, Json } from "@/types/database.types";

import { parseDateRange, toDateRangeLiteral, type StoredModelRow } from "./model";

/**
 * `/api/cron/train-predictions` (daily): fills in real results, then retrains each account.
 * docs/PROJECT_ARCHITECTURE.md section 9.4.
 *
 * - Training data is the account's own published posts with their 7-day metrics from
 *   `analytics_snapshots`. Nothing else, and no other workspace.
 * - All arithmetic is `lib/prediction`. This file only reads rows, calls it and stores
 *   what it returns.
 * - Fewer than 30 measured posts → an `insufficient_data` row with empty parameters and
 *   evaluation: no numbers exist to show.
 * - Promotion rule: a new version becomes `active` (and the previous one `retired`) only
 *   when the library says so. A version that is not promoted is stored as `retired`.
 * - A failure of one account is logged and counted; the other accounts go on.
 * - The workspace id of every row comes from the account row, never from input.
 */

const DAY_MS = 86_400_000;
const MODEL_TYPE = "baseline_bucket";

export const TRAIN_PREDICTIONS_DEFAULTS = {
  /** Stop starting new accounts after this long (the route's `maxDuration` is 300 s). */
  timeBudgetMs: 240_000,
  accountPageSize: 200,
  /** Newest posts of the training window that are read per account. */
  maxPostsPerAccount: 1000,
  /** Results filled with real numbers per run. */
  maxActualsPerRun: 200,
} as const;

/** The 7-day metric is the first post snapshot on or after day 7 … */
export const SEVEN_DAY_OFFSET_DAYS = 7;
/** … and at most this many days later (the sync job measures older posts once a day). */
export const SEVEN_DAY_GRACE_DAYS = 3;
/** A real result that has not appeared this long after publishing is not waited for any more. */
const ACTUAL_GIVE_UP_DAYS = 30;
/** Post ids per snapshot query: 30 posts × at most 24 daily rows stays under the 1000-row page. */
const SNAPSHOT_CHUNK = 30;
const MEDIA_CHUNK = 100;

export type TrainAccount = {
  id: string;
  /** Trusted: read from the account row. */
  workspaceId: string;
  platform: string;
  /** Workspace time zone: weekday and hour features are read in it. */
  timeZone: string;
};

export type TrainVariant = {
  id: string;
  postId: string;
  publishedAt: string;
  text: string;
  hasLinkAttachment: boolean;
  /** `media_assets.kind` of each attached file. */
  mediaKinds: string[];
};

export type PostSnapshot = {
  postVariantId: string;
  snapshotDate: string;
  impressions: number | null;
  views: number | null;
  likes: number | null;
  commentsCount: number | null;
  engagementRate: number | null;
};

export type ModelState = {
  active: StoredModelRow | null;
  /** The newest version of any status. */
  latest: Pick<StoredModelRow, "id" | "version" | "status" | "training_sample_size" | "training_range"> | null;
};

export type ModelInsert = {
  version: number;
  status: "retired" | "insufficient_data";
  trainedAt: string;
  trainingSampleSize: number;
  trainingRange: string | null;
  parameters: Json;
  evaluation: Json;
};

export type PendingActual = {
  id: string;
  workspaceId: string;
  socialAccountId: string;
  postVariantId: string;
  publishedAt: string;
};

/** Everything the job reads and writes. The Supabase implementation is below; tests pass a fake. */
export type PredictionTrainStore = {
  listAccounts(options: { afterId: string | null; limit: number; accountIds?: readonly string[] }): Promise<TrainAccount[]>;
  /** Published posts of the account inside `[since, until]`, newest first. */
  listPublishedVariants(account: TrainAccount, since: string, until: string, limit: number): Promise<TrainVariant[]>;
  /** Post snapshots of these variants with `fromDay <= snapshot_date <= toDay`. */
  listPostSnapshots(
    account: Pick<TrainAccount, "id" | "workspaceId">,
    variantIds: readonly string[],
    fromDay: string,
    toDay: string,
  ): Promise<PostSnapshot[]>;
  getModelState(account: TrainAccount): Promise<ModelState>;
  /** Returns the id of the new row. */
  insertModel(account: TrainAccount, model: ModelInsert): Promise<string>;
  /** Takes the account's active model out of service (its data aged out of the window). */
  retireModel(account: TrainAccount, modelId: string): Promise<void>;
  /**
   * Retires the account's active model and activates this one, in one transaction
   * (database function `promote_prediction_model`). When it fails, nothing has changed.
   */
  promoteModel(account: TrainAccount, modelId: string): Promise<void>;
  /** Refreshes an existing `insufficient_data` row instead of adding a version every night. */
  refreshInsufficientModel(
    account: TrainAccount,
    modelId: string,
    patch: { trainedAt: string; trainingSampleSize: number; trainingRange: string | null },
  ): Promise<void>;
  /** Stored estimates without a real result whose post was published inside the window. */
  listPendingActuals(options: {
    publishedBefore: string;
    publishedAfter: string;
    limit: number;
    accountIds?: readonly string[];
  }): Promise<PendingActual[]>;
  saveActual(pending: PendingActual, actual: Json, evaluatedAt: string): Promise<void>;
};

export type TrainPredictionsDeps = {
  store?: PredictionTrainStore;
  now?: () => Date;
  /** Restrict the run to these accounts (tests). */
  accountIds?: readonly string[];
  options?: Partial<Record<keyof typeof TRAIN_PREDICTIONS_DEFAULTS, number>>;
};

function utcDay(instant: Date): string {
  return instant.toISOString().slice(0, 10);
}

function shiftDay(day: string, days: number): string {
  return utcDay(new Date(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS));
}

/** The media type feature from the kinds of the attached files. */
export function mediaTypeOf(kinds: readonly string[]): MediaType {
  if (kinds.length === 0) return "none";
  if (kinds.length > 1) return "carousel";
  return kinds[0] === "video" ? "video" : kinds[0] === "document" ? "carousel" : "image";
}

/**
 * The 7-day metrics of a post: the first snapshot from day 7 to day 10 after publishing.
 * Null when there is none (the post is left out of training; nothing is filled in).
 * `impressions` takes `views` where the platform reports views instead.
 */
export function sevenDayMetrics(
  publishedAt: string,
  snapshots: readonly PostSnapshot[],
): { metrics: PostMetrics; snapshotDate: string } | null {
  const published = Date.parse(publishedAt);
  if (!Number.isFinite(published)) return null;
  const firstDay = utcDay(new Date(published + SEVEN_DAY_OFFSET_DAYS * DAY_MS));
  const lastDay = shiftDay(firstDay, SEVEN_DAY_GRACE_DAYS);

  let chosen: PostSnapshot | null = null;
  for (const snapshot of snapshots) {
    if (snapshot.snapshotDate < firstDay || snapshot.snapshotDate > lastDay) continue;
    if (!chosen || snapshot.snapshotDate < chosen.snapshotDate) chosen = snapshot;
  }
  if (!chosen) return null;

  return {
    snapshotDate: chosen.snapshotDate,
    metrics: {
      impressions: chosen.impressions ?? chosen.views,
      likes: chosen.likes,
      comments: chosen.commentsCount,
      engagement_rate: chosen.engagementRate,
    },
  };
}

/** Training rows for one account. A post without 7-day metrics, or whose features cannot be read, is left out. */
export function buildTrainingPosts(
  account: TrainAccount,
  variants: readonly TrainVariant[],
  snapshots: readonly PostSnapshot[],
): TrainingPost[] {
  if (!isPlatformId(account.platform)) return [];
  const platform = account.platform;
  const byVariant = new Map<string, PostSnapshot[]>();
  for (const snapshot of snapshots) {
    byVariant.set(snapshot.postVariantId, [...(byVariant.get(snapshot.postVariantId) ?? []), snapshot]);
  }

  return variants.flatMap((variant) => {
    const measured = sevenDayMetrics(variant.publishedAt, byVariant.get(variant.id) ?? []);
    if (!measured) return [];
    try {
      const features = extractFeatures(
        {
          publishedAt: variant.publishedAt,
          platform,
          text: variant.text,
          mediaType: mediaTypeOf(variant.mediaKinds),
          ...(variant.hasLinkAttachment ? { hasLink: true } : {}),
        },
        account.timeZone,
      );
      return [{ id: variant.id, publishedAt: new Date(variant.publishedAt).toISOString(), features, metrics: measured.metrics }];
    } catch {
      // Unknown time zone or unreadable date: the post cannot be placed in a bucket.
      return [];
    }
  });
}

function sameRange(a: { from: string; to: string } | null, b: { from: string; to: string } | null): boolean {
  return a !== null && b !== null && a.from === b.from && a.to === b.to;
}

export async function runTrainPredictions(ctx: CronJobContext, deps: TrainPredictionsDeps = {}): Promise<CronJobStats> {
  const options = { ...TRAIN_PREDICTIONS_DEFAULTS, ...deps.options };
  const store = deps.store ?? createSupabaseTrainStore(createAdminClient());
  const clock = deps.now ?? (() => new Date());
  const log = logger.child({ job: "train-predictions", runId: ctx.runId });

  const stats = {
    actualsFilled: 0,
    actualsWaiting: 0,
    accountsSeen: 0,
    modelsPromoted: 0,
    modelsNotPromoted: 0,
    modelsInsufficient: 0,
    modelsUnchanged: 0,
    modelsRetiredStale: 0,
    accountsFailed: 0,
    stoppedEarly: false,
  };

  // 1. Real results for estimates whose post is at least 7 days old.
  try {
    const now = clock();
    const pending = await store.listPendingActuals({
      publishedBefore: new Date(now.getTime() - SEVEN_DAY_OFFSET_DAYS * DAY_MS).toISOString(),
      publishedAfter: new Date(now.getTime() - ACTUAL_GIVE_UP_DAYS * DAY_MS).toISOString(),
      limit: options.maxActualsPerRun,
      ...(deps.accountIds ? { accountIds: deps.accountIds } : {}),
    });
    for (const item of pending) {
      if (ctx.elapsedMs() >= options.timeBudgetMs) break;
      try {
        const firstDay = utcDay(new Date(Date.parse(item.publishedAt) + SEVEN_DAY_OFFSET_DAYS * DAY_MS));
        const snapshots = await store.listPostSnapshots(
          { id: item.socialAccountId, workspaceId: item.workspaceId },
          [item.postVariantId],
          firstDay,
          shiftDay(firstDay, SEVEN_DAY_GRACE_DAYS),
        );
        const measured = sevenDayMetrics(item.publishedAt, snapshots);
        if (!measured) {
          stats.actualsWaiting += 1;
          continue;
        }
        await store.saveActual(
          item,
          { ...measured.metrics, snapshot_date: measured.snapshotDate, measured_after_days: SEVEN_DAY_OFFSET_DAYS },
          clock().toISOString(),
        );
        stats.actualsFilled += 1;
      } catch (error) {
        stats.actualsWaiting += 1;
        log.warn("Could not fill the real result of an estimate", { predictionResultId: item.id, error });
      }
    }
  } catch (error) {
    log.warn("Could not list estimates waiting for a real result", { error });
  }

  // 2. Retrain each account.
  const trainAccount = async (account: TrainAccount): Promise<void> => {
    stats.accountsSeen += 1;
    const asOf = clock();
    const since = new Date(asOf.getTime() - TRAINING_WINDOW_DAYS * DAY_MS).toISOString();
    // A post younger than 7 days cannot have a 7-day metric yet.
    const until = new Date(asOf.getTime() - SEVEN_DAY_OFFSET_DAYS * DAY_MS).toISOString();

    const variants = await store.listPublishedVariants(account, since, until, options.maxPostsPerAccount);
    const snapshots: PostSnapshot[] = [];
    // Newest first, so the posts of a chunk are close in time and their day-7 windows overlap.
    for (let index = 0; index < variants.length; index += SNAPSHOT_CHUNK) {
      const chunk = variants.slice(index, index + SNAPSHOT_CHUNK);
      const times = chunk.map((variant) => Date.parse(variant.publishedAt)).filter(Number.isFinite);
      if (times.length === 0) continue;
      const fromDay = utcDay(new Date(Math.min(...times) + SEVEN_DAY_OFFSET_DAYS * DAY_MS));
      const toDay = shiftDay(utcDay(new Date(Math.max(...times) + SEVEN_DAY_OFFSET_DAYS * DAY_MS)), SEVEN_DAY_GRACE_DAYS);
      snapshots.push(
        ...(await store.listPostSnapshots(
          account,
          chunk.map((variant) => variant.id),
          fromDay,
          toDay,
        )),
      );
    }

    const posts = buildTrainingPosts(account, variants, snapshots);
    const state = await store.getModelState(account);
    const result = trainPredictionModel(posts, {
      asOf,
      ...(state.active ? { previousEvaluation: state.active.evaluation } : {}),
    });
    const trainedAt = asOf.toISOString();
    const trainingRange = result.training_range ? toDateRangeLiteral(result.training_range) : null;

    if (result.status === "insufficient_data") {
      // A model whose data has aged out of the window is not left answering.
      if (state.active) {
        await store.retireModel(account, state.active.id);
        stats.modelsRetiredStale += 1;
      }
      const patch = { trainedAt, trainingSampleSize: result.training_sample_size, trainingRange };
      if (state.latest?.status === "insufficient_data") {
        await store.refreshInsufficientModel(account, state.latest.id, patch);
      } else {
        await store.insertModel(account, {
          version: (state.latest?.version ?? 0) + 1,
          status: "insufficient_data",
          ...patch,
          parameters: {},
          evaluation: {},
        });
      }
      stats.modelsInsufficient += 1;
      return;
    }

    // Same posts as the newest stored version: training again would store a copy.
    if (
      state.active &&
      state.latest &&
      state.latest.status !== "insufficient_data" &&
      state.latest.training_sample_size === result.training_sample_size &&
      sameRange(parseDateRange(state.latest.training_range), result.training_range)
    ) {
      stats.modelsUnchanged += 1;
      return;
    }

    // Stored as `retired`: a version becomes active only through the promotion below.
    const modelId = await store.insertModel(account, {
      version: (state.latest?.version ?? 0) + 1,
      status: "retired",
      trainedAt,
      trainingSampleSize: result.training_sample_size,
      trainingRange,
      parameters: result.parameters as unknown as Json,
      evaluation: result.evaluation as unknown as Json,
    });

    if (!result.promotion.promote) {
      stats.modelsNotPromoted += 1;
      log.info("New model version was not promoted", {
        socialAccountId: account.id,
        reason: result.promotion.reason,
      });
      return;
    }

    // One transaction in the database: the account never has two active versions, and never
    // none. When it fails, the previous version is still the active one.
    await store.promoteModel(account, modelId);
    stats.modelsPromoted += 1;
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
        await trainAccount(account);
      } catch (error) {
        stats.accountsFailed += 1;
        log.warn("Prediction training failed for an account", {
          socialAccountId: account.id,
          workspaceId: account.workspaceId,
          error,
        });
      }
    }
    const last = accounts[accounts.length - 1];
    if (!last || accounts.length < options.accountPageSize) break;
    afterId = last.id;
  }

  return stats;
}

// ---------------------------------------------------------------------------
// Supabase store (admin client: every statement filters by the account's workspace)
// ---------------------------------------------------------------------------

class StoreError extends Error {
  constructor(operation: string, code: string | null | undefined) {
    super(`Prediction store: ${operation} failed${code ? ` (${code})` : ""}`);
    this.name = "PredictionStoreError";
  }
}

function one<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

const MODEL_COLUMNS =
  "id, social_account_id, version, status, trained_at, training_sample_size, training_range, parameters, evaluation";

export function createSupabaseTrainStore(admin: AdminSupabaseClient): PredictionTrainStore {
  return {
    async listAccounts({ afterId, limit, accountIds }) {
      let query = admin
        .from("social_accounts")
        .select("id, workspace_id, platform, workspaces!inner ( timezone, deleted_at )")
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
        timeZone: one(row.workspaces)?.timezone ?? "UTC",
      }));
    },

    async listPublishedVariants(account, since, until, limit) {
      const { data, error } = await admin
        .from("post_variants")
        .select("id, post_id, published_at, content, posts!inner ( content, link_url )")
        .eq("workspace_id", account.workspaceId)
        .eq("social_account_id", account.id)
        .eq("status", "published")
        .gte("published_at", since)
        .lte("published_at", until)
        .order("published_at", { ascending: false })
        .limit(limit);
      if (error) throw new StoreError("list posts", error.code);

      const postIds = [...new Set(data.map((row) => row.post_id))];
      const media: Array<{ post_id: string; post_variant_id: string | null; kind: string }> = [];
      for (let index = 0; index < postIds.length; index += MEDIA_CHUNK) {
        const result = await admin
          .from("post_media")
          .select("post_id, post_variant_id, media_assets!inner ( kind )")
          .eq("workspace_id", account.workspaceId)
          .in("post_id", postIds.slice(index, index + MEDIA_CHUNK))
          .limit(1000);
        if (result.error) throw new StoreError("list media", result.error.code);
        for (const row of result.data) {
          const asset = one(row.media_assets);
          if (asset) media.push({ post_id: row.post_id, post_variant_id: row.post_variant_id, kind: asset.kind });
        }
      }

      return data.flatMap((row) => {
        if (!row.published_at) return [];
        const post = one(row.posts);
        const ofPost = media.filter((item) => item.post_id === row.post_id);
        // Files attached to this variant win over the files shared by every variant of the post.
        const own = ofPost.filter((item) => item.post_variant_id === row.id);
        const kinds = (own.length > 0 ? own : ofPost.filter((item) => item.post_variant_id === null)).map((item) => item.kind);
        return [
          {
            id: row.id,
            postId: row.post_id,
            publishedAt: row.published_at,
            text: row.content ?? post?.content ?? "",
            hasLinkAttachment: Boolean(post?.link_url),
            mediaKinds: kinds,
          },
        ];
      });
    },

    async listPostSnapshots(account, variantIds, fromDay, toDay) {
      if (variantIds.length === 0) return [];
      const { data, error } = await admin
        .from("analytics_snapshots")
        .select("post_variant_id, snapshot_date, impressions, views, likes, comments_count, engagement_rate")
        .eq("workspace_id", account.workspaceId)
        .eq("social_account_id", account.id)
        .eq("scope", "post")
        .in("post_variant_id", [...variantIds])
        .gte("snapshot_date", fromDay)
        .lte("snapshot_date", toDay)
        .order("snapshot_date", { ascending: true })
        .limit(1000);
      if (error) throw new StoreError("list post snapshots", error.code);
      return data.flatMap((row) =>
        row.post_variant_id
          ? [
              {
                postVariantId: row.post_variant_id,
                snapshotDate: row.snapshot_date,
                impressions: row.impressions,
                views: row.views,
                likes: row.likes,
                commentsCount: row.comments_count,
                engagementRate: row.engagement_rate,
              },
            ]
          : [],
      );
    },

    async getModelState(account) {
      const base = () =>
        admin
          .from("prediction_models")
          .select(MODEL_COLUMNS)
          .eq("workspace_id", account.workspaceId)
          .eq("social_account_id", account.id)
          .eq("model_type", MODEL_TYPE);
      const [active, latest] = await Promise.all([
        base().eq("status", "active").maybeSingle(),
        base().order("version", { ascending: false }).limit(1).maybeSingle(),
      ]);
      if (active.error) throw new StoreError("read active model", active.error.code);
      if (latest.error) throw new StoreError("read latest model", latest.error.code);
      return { active: active.data, latest: latest.data };
    },

    async insertModel(account, model) {
      const { data, error } = await admin
        .from("prediction_models")
        .insert({
          workspace_id: account.workspaceId,
          social_account_id: account.id,
          model_type: MODEL_TYPE,
          version: model.version,
          status: model.status,
          trained_at: model.trainedAt,
          training_sample_size: model.trainingSampleSize,
          training_range: model.trainingRange,
          parameters: model.parameters ?? {},
          evaluation: model.evaluation ?? {},
        })
        .select("id")
        .single();
      if (error) throw new StoreError("insert model", error.code);
      return data.id;
    },

    async retireModel(account, modelId) {
      const { error } = await admin
        .from("prediction_models")
        .update({ status: "retired" })
        .eq("id", modelId)
        .eq("workspace_id", account.workspaceId)
        .eq("social_account_id", account.id)
        .eq("status", "active");
      if (error) throw new StoreError("retire model", error.code);
    },

    async promoteModel(account, modelId) {
      // The function takes only the model id, so the row is first checked to belong to this
      // account and workspace (both come from the accounts query, not from input).
      const { data: model, error: findError } = await admin
        .from("prediction_models")
        .select("id")
        .eq("id", modelId)
        .eq("workspace_id", account.workspaceId)
        .eq("social_account_id", account.id)
        .eq("model_type", MODEL_TYPE)
        .maybeSingle();
      if (findError) throw new StoreError("find model to promote", findError.code);
      if (!model) throw new StoreError("find model to promote", "not_found");

      const { error } = await admin.rpc("promote_prediction_model", { p_model_id: model.id });
      if (error) throw new StoreError("promote model", error.code);
    },

    async refreshInsufficientModel(account, modelId, patch) {
      const { error } = await admin
        .from("prediction_models")
        .update({
          trained_at: patch.trainedAt,
          training_sample_size: patch.trainingSampleSize,
          training_range: patch.trainingRange,
        })
        .eq("id", modelId)
        .eq("workspace_id", account.workspaceId)
        .eq("social_account_id", account.id)
        .eq("status", "insufficient_data");
      if (error) throw new StoreError("refresh model", error.code);
    },

    async listPendingActuals({ publishedBefore, publishedAfter, limit, accountIds }) {
      let query = admin
        .from("prediction_results")
        .select("id, workspace_id, social_account_id, post_variant_id, post_variants!inner ( published_at )")
        .is("actual", null)
        .not("post_variant_id", "is", null)
        .lte("post_variants.published_at", publishedBefore)
        .gte("post_variants.published_at", publishedAfter)
        .order("created_at", { ascending: true })
        .limit(limit);
      if (accountIds) query = query.in("social_account_id", [...accountIds]);
      const { data, error } = await query;
      if (error) throw new StoreError("list pending results", error.code);
      return data.flatMap((row) => {
        const publishedAt = one(row.post_variants)?.published_at;
        return row.post_variant_id && publishedAt
          ? [
              {
                id: row.id,
                workspaceId: row.workspace_id,
                socialAccountId: row.social_account_id,
                postVariantId: row.post_variant_id,
                publishedAt,
              },
            ]
          : [];
      });
    },

    async saveActual(pending, actual, evaluatedAt) {
      const { error } = await admin
        .from("prediction_results")
        .update({ actual, evaluated_at: evaluatedAt })
        .eq("id", pending.id)
        .eq("workspace_id", pending.workspaceId)
        .is("actual", null);
      if (error) throw new StoreError("save real result", error.code);
    },
  };
}

// ---------------------------------------------------------------------------
// Stored estimates (used by the predict action; `prediction_results` has no insert grant for users)
// ---------------------------------------------------------------------------

export type StorePredictionInput = {
  /** From the verified workspace context, never from request input. */
  workspaceId: string;
  socialAccountId: string;
  modelId: string;
  postId: string | null;
  postVariantId: string | null;
  prediction: PostPrediction;
};

type ResultInsert = Database["public"]["Tables"]["prediction_results"]["Insert"];

/** Stores one estimate. Returns the row id, or null when the write failed (logged). */
export async function storePredictionResult(
  input: StorePredictionInput,
  admin: AdminSupabaseClient = createAdminClient(),
): Promise<string | null> {
  const { prediction } = input;
  const row: ResultInsert = {
    workspace_id: input.workspaceId,
    social_account_id: input.socialAccountId,
    model_id: input.modelId,
    post_id: input.postId,
    post_variant_id: input.postVariantId,
    features: prediction.features,
    expected_impressions: prediction.expected_impressions,
    expected_likes: prediction.expected_likes,
    expected_comments: prediction.expected_comments,
    expected_engagement_rate: prediction.expected_engagement_rate,
    high_engagement_probability: prediction.high_engagement_probability,
    intervals: prediction.intervals,
    sample_size: prediction.sample_size,
    confidence_label: prediction.confidence_label,
  };
  const { data, error } = await admin.from("prediction_results").insert(row).select("id").single();
  if (error) {
    logger.error("Prediction result could not be stored", { code: error.code, message: error.message });
    return null;
  }
  return data.id;
}
