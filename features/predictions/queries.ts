import "server-only";

import { isPlatformId } from "@/config/platforms";
import { requireWorkspacePermission, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { CONFIDENCE_LABELS, MIN_TRAINING_POSTS, primarySampleSize, confidenceLabel, type ConfidenceLabel } from "@/lib/prediction";

import { parseActual, parseStoredModel, summariseLiveError, toBestTimes, toModelQuality, type StoredModelRow, type UsableModel } from "./model";
import type {
  ActiveModelDto,
  BestTimesDto,
  LiveErrorDto,
  ModelQualityDto,
  PredictionAccountDto,
  RecentPredictionDto,
} from "./types";

/**
 * Prediction reads. Membership and `predictions.read` are checked through the data access
 * layer; the caller's session is used, so Row Level Security applies as well.
 * Every number returned was stored by the training job; nothing is computed for display
 * except the plain mean of stored estimate errors in `listRecentPredictions`.
 */

export const MODEL_TYPE = "baseline_bucket";
const MODEL_COLUMNS =
  "id, social_account_id, version, status, trained_at, training_sample_size, training_range, parameters, evaluation";
const MAX_ACCOUNTS = 200;
const RECENT_DEFAULT_LIMIT = 20;
const RECENT_MAX_LIMIT = 100;

type Ctx = Pick<WorkspaceContext, "supabase" | "workspace">;

/** Accounts a prediction can be asked for: every account that is not disconnected. */
export async function listPredictionAccounts(workspaceSlug: string): Promise<PredictionAccountDto[]> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "predictions.read");
  const { data, error } = await ctx.supabase
    .from("social_accounts")
    .select("id, platform, display_name, username, status")
    .eq("workspace_id", ctx.workspace.id)
    .neq("status", "disconnected")
    .order("display_name", { ascending: true })
    .order("id", { ascending: true })
    .limit(MAX_ACCOUNTS);
  if (error) {
    logger.error("Prediction account list failed", { code: error.code, message: error.message });
    throw new Error("Prediction account list failed");
  }
  return data.flatMap((row) =>
    isPlatformId(row.platform)
      ? [{ id: row.id, platform: row.platform, displayName: row.display_name, username: row.username, status: row.status }]
      : [],
  );
}

async function loadActiveModelRow(ctx: Ctx, accountId: string): Promise<StoredModelRow | null> {
  const { data, error } = await ctx.supabase
    .from("prediction_models")
    .select(MODEL_COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .eq("social_account_id", accountId)
    .eq("model_type", MODEL_TYPE)
    .eq("status", "active")
    .maybeSingle();
  if (error) {
    logger.error("Active prediction model query failed", { code: error.code, message: error.message });
    throw new Error("Prediction model query failed");
  }
  return data;
}

async function loadUsableModel(ctx: Ctx, accountId: string): Promise<UsableModel | null> {
  const row = await loadActiveModelRow(ctx, accountId);
  if (!row) return null;
  const model = parseStoredModel(row);
  if (!model) {
    // A stored model that cannot be read is not shown: no numbers rather than wrong ones.
    logger.error("Stored prediction model has an unexpected shape", { modelId: row.id });
    return null;
  }
  return model;
}

/** The active model of every account that has one, for badges and the composer. */
export async function getActiveModels(workspaceSlug: string): Promise<ActiveModelDto[]> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "predictions.read");
  const { data, error } = await ctx.supabase
    .from("prediction_models")
    .select(MODEL_COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .eq("model_type", MODEL_TYPE)
    .eq("status", "active")
    .order("social_account_id", { ascending: true })
    .limit(MAX_ACCOUNTS);
  if (error) {
    logger.error("Active prediction models query failed", { code: error.code, message: error.message });
    throw new Error("Prediction model query failed");
  }

  return data.flatMap((row) => {
    const model = parseStoredModel(row);
    if (!model) return [];
    const sampleSize = primarySampleSize(model.parameters, model.evaluation);
    return [
      {
        modelId: row.id,
        socialAccountId: row.social_account_id,
        version: row.version,
        trainedAt: row.trained_at,
        sampleSize,
        confidenceLabel: confidenceLabel({
          sampleSize,
          improvement: model.evaluation.improvement,
          beatsBaseline: model.evaluation.beats_baseline,
        }),
      },
    ];
  });
}

/**
 * Measured quality of the account's active model. Without an active model the answer is
 * "not enough data" with the two post counts and no other number.
 */
export async function getModelQuality(workspaceSlug: string, accountId: string): Promise<ModelQualityDto> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "predictions.read");
  return (await loadAccountModel(ctx, accountId)).quality;
}

/**
 * For code that already holds an authorized context (the predict action): the account's
 * usable active model, or null, with the matching quality answer.
 */
export async function loadAccountModel(
  ctx: Pick<WorkspaceContext, "supabase" | "workspace">,
  accountId: string,
): Promise<{ model: UsableModel | null; quality: ModelQualityDto }> {
  const model = await loadUsableModel(ctx, accountId);
  if (model) return { model, quality: toModelQuality(model) };
  return { model: null, quality: await loadMissingModelQuality(ctx, accountId) };
}

async function loadMissingModelQuality(ctx: Ctx, accountId: string): Promise<ModelQualityDto> {

  const { data, error } = await ctx.supabase
    .from("prediction_models")
    .select("status, training_sample_size, trained_at")
    .eq("workspace_id", ctx.workspace.id)
    .eq("social_account_id", accountId)
    .eq("model_type", MODEL_TYPE)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    logger.error("Latest prediction model query failed", { code: error.code, message: error.message });
    throw new Error("Prediction model query failed");
  }
  if (!data || data.status !== "insufficient_data") {
    return { status: "not_trained", required: MIN_TRAINING_POSTS };
  }
  return {
    status: "insufficient_data",
    required: MIN_TRAINING_POSTS,
    available: data.training_sample_size,
    checkedAt: data.trained_at,
  };
}

/** The best-time grid of the account's active model, in the workspace time zone. Null without one. */
export async function getBestTimes(workspaceSlug: string, accountId: string): Promise<BestTimesDto | null> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "predictions.read");
  const model = await loadUsableModel(ctx, accountId);
  return model ? toBestTimes(model, ctx.workspace.timezone) : null;
}

function toConfidence(value: string): ConfidenceLabel {
  return (CONFIDENCE_LABELS as readonly string[]).includes(value) ? (value as ConfidenceLabel) : "low";
}

/** Newest stored estimates of an account, with the real result where the job has filled it in. */
export async function listRecentPredictions(
  workspaceSlug: string,
  accountId: string,
  limit: number = RECENT_DEFAULT_LIMIT,
): Promise<{ predictions: RecentPredictionDto[]; liveError: LiveErrorDto }> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "predictions.read");
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 1, 1), RECENT_MAX_LIMIT);

  const { data, error } = await ctx.supabase
    .from("prediction_results")
    .select(
      "id, created_at, social_account_id, post_id, confidence_label, sample_size, expected_impressions, expected_likes, expected_comments, expected_engagement_rate, actual, evaluated_at",
    )
    .eq("workspace_id", ctx.workspace.id)
    .eq("social_account_id", accountId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(safeLimit);
  if (error) {
    logger.error("Recent predictions query failed", { code: error.code, message: error.message });
    throw new Error("Recent predictions query failed");
  }

  const predictions: RecentPredictionDto[] = data.map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    socialAccountId: row.social_account_id,
    postId: row.post_id,
    confidenceLabel: toConfidence(row.confidence_label),
    sampleSize: row.sample_size,
    expected: {
      impressions: row.expected_impressions,
      likes: row.expected_likes,
      comments: row.expected_comments,
      engagement_rate: row.expected_engagement_rate,
    },
    actual: parseActual(row.actual),
    evaluatedAt: row.evaluated_at,
  }));
  return { predictions, liveError: summariseLiveError(predictions) };
}
