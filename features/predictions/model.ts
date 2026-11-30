import {
  baselineParametersSchema,
  confidenceLabel,
  modelEvaluationSchema,
  predictPost,
  primarySampleSize,
  rankBestTimes,
  TARGET_KEYS,
  WEEKDAYS,
  type BaselineParameters,
  type ModelEvaluation,
  type PostFeatures,
  type TargetKey,
} from "@/lib/prediction";

import type { BestTimesDto, LiveErrorDto, ModelQualityDto, PredictionDto, RecentPredictionDto } from "./types";

/**
 * Pure mapping between stored prediction rows and DTOs. No I/O.
 * Stored jsonb is parsed with the library's Zod schemas before any number is used.
 */

export type StoredModelRow = {
  id: string;
  social_account_id: string;
  version: number;
  status: string;
  trained_at: string;
  training_sample_size: number;
  training_range: unknown;
  parameters: unknown;
  evaluation: unknown;
};

export type UsableModel = {
  row: StoredModelRow;
  parameters: BaselineParameters;
  evaluation: ModelEvaluation;
};

/** The parsed model, or null when the stored parameters or evaluation do not have the expected shape. */
export function parseStoredModel(row: StoredModelRow): UsableModel | null {
  const parameters = baselineParametersSchema.safeParse(row.parameters);
  const evaluation = modelEvaluationSchema.safeParse(row.evaluation);
  if (!parameters.success || !evaluation.success) return null;
  return { row, parameters: parameters.data, evaluation: evaluation.data };
}

const DAY_MS = 86_400_000;

function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Value for the `daterange` column: both days included. */
export function toDateRangeLiteral(range: { from: string; to: string }): string {
  return `[${range.from},${range.to}]`;
}

/**
 * Reads a `daterange` as Postgres returns it. Postgres stores `[a,b]` as `[a,b+1)`,
 * so an exclusive upper bound is moved back one day. Null when it cannot be read.
 */
export function parseDateRange(value: unknown): { from: string; to: string } | null {
  if (typeof value !== "string") return null;
  const match = /^([[(])(\d{4}-\d{2}-\d{2}),(\d{4}-\d{2}-\d{2})([\])])$/.exec(value.trim());
  if (!match) return null;
  const [, open, lower, upper, close] = match;
  if (!open || !lower || !upper || !close) return null;
  const from = open === "(" ? shiftDay(lower, 1) : lower;
  const to = close === ")" ? shiftDay(upper, -1) : upper;
  return from <= to ? { from, to } : null;
}

export function toModelQuality(model: UsableModel): Extract<ModelQualityDto, { status: "ready" }> {
  const { row, parameters, evaluation } = model;
  const sampleSize = primarySampleSize(parameters, evaluation);
  return {
    status: "ready",
    modelId: row.id,
    version: row.version,
    trainedAt: row.trained_at,
    trainingSampleSize: row.training_sample_size,
    sampleSize,
    trainingRange: parseDateRange(row.training_range),
    primaryTarget: evaluation.primary_target,
    testSize: evaluation.test_size,
    mae: evaluation.mae,
    baselineMae: evaluation.baseline_mae,
    improvement: evaluation.improvement,
    intervalCoverage: evaluation.interval_coverage,
    showsReliableEffect: evaluation.beats_baseline,
    // Derived the same way as for a stored estimate: sample size and measured improvement.
    confidenceLabel: confidenceLabel({
      sampleSize,
      improvement: evaluation.improvement,
      beatsBaseline: evaluation.beats_baseline,
    }),
  };
}

export const BEST_TIME_TOP_SLOTS = 5;

/** The stored best-time grid as a 7 × 24 table. Null when the model has no grid. */
export function toBestTimes(model: UsableModel, timeZone: string): BestTimesDto | null {
  const grid = model.parameters.best_time;
  if (!grid) return null;

  const values: Array<Array<number | null>> = WEEKDAYS.map(() => Array.from({ length: 24 }, () => null));
  const counts: number[][] = WEEKDAYS.map(() => Array.from({ length: 24 }, () => 0));
  for (const cell of grid.cells) {
    const rowIndex = WEEKDAYS.indexOf(cell.weekday);
    const valueRow = values[rowIndex];
    const countRow = counts[rowIndex];
    if (!valueRow || !countRow) continue;
    valueRow[cell.hour] = cell.estimate;
    countRow[cell.hour] = cell.n;
  }

  return {
    timeZone,
    sampleSize: grid.n,
    minPosts: grid.min_posts,
    values,
    counts,
    top: rankBestTimes(grid, BEST_TIME_TOP_SLOTS).flatMap((cell) =>
      cell.estimate === null ? [] : [{ weekday: cell.weekday, hour: cell.hour, estimate: cell.estimate, posts: cell.n }],
    ),
  };
}

const EXPECTED_COLUMN = {
  impressions: "expected_impressions",
  likes: "expected_likes",
  comments: "expected_comments",
  engagement_rate: "expected_engagement_rate",
} as const satisfies Record<TargetKey, string>;

/** Runs the stored model on a draft's features. Returns the row values and the DTO (without an id). */
export function predictWithModel(model: UsableModel, features: PostFeatures) {
  const result = predictPost({ parameters: model.parameters, evaluation: model.evaluation }, features);
  const dto: PredictionDto = {
    id: null,
    socialAccountId: model.row.social_account_id,
    modelId: model.row.id,
    modelVersion: model.row.version,
    trainedAt: model.row.trained_at,
    isEstimate: true,
    metrics: TARGET_KEYS.map((key) => ({
      key,
      value: result[EXPECTED_COLUMN[key]],
      low: result.intervals[key]?.low ?? null,
      high: result.intervals[key]?.high ?? null,
    })),
    highEngagementProbability: result.high_engagement_probability,
    sampleSize: result.sample_size,
    confidenceLabel: result.confidence_label,
    showsReliableEffect: model.evaluation.beats_baseline,
    features: result.features,
  };
  return { result, dto };
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Reads `prediction_results.actual`. Null when it is not an object. */
export function parseActual(value: unknown): Record<TargetKey, number | null> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  return {
    impressions: numberOrNull(record.impressions),
    likes: numberOrNull(record.likes),
    comments: numberOrNull(record.comments),
    engagement_rate: numberOrNull(record.engagement_rate),
  };
}

/** Mean absolute error of stored estimates against the real results the job filled in. */
export function summariseLiveError(rows: readonly RecentPredictionDto[]): LiveErrorDto {
  const evaluated = rows.filter((row) => row.actual !== null);
  const mae = Object.fromEntries(
    TARGET_KEYS.map((key) => {
      const errors = evaluated.flatMap((row) => {
        const expected = row.expected[key];
        const actual = row.actual?.[key] ?? null;
        return expected === null || actual === null ? [] : [Math.abs(expected - actual)];
      });
      if (errors.length === 0) return [key, null];
      return [key, { value: errors.reduce((sum, error) => sum + error, 0) / errors.length, count: errors.length }];
    }),
  ) as LiveErrorDto["mae"];
  return { evaluated: evaluated.length, mae };
}
