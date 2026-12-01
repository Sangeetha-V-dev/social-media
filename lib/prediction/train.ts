/**
 * Training orchestration: window → fit → evaluate → status → promotion decision.
 * Returns plain serialisable data for `prediction_models`; the caller stores it.
 * The clock is passed in (`asOf`), so the same input always gives the same output.
 */
import { fitBaselineModel, primarySampleSize } from "./baseline";
import { confidenceLabel } from "./confidence";
import { evaluateBaselineModel, sortByTime } from "./evaluate";
import {
  MIN_TRAINING_POSTS,
  SHRINKAGE_K,
  TARGET_KEYS,
  TRAINING_WINDOW_DAYS,
  modelEvaluationSchema,
  type ModelEvaluation,
  type PromotionDecision,
  type TrainResult,
  type TrainingPost,
  type TrainingRange,
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

export type TrainOptions = {
  /** "Now" for the 180-day window and the 90-day high-engagement window. */
  asOf: Date;
  /**
   * `prediction_models.evaluation` of the currently active version, as read from
   * the database. Anything that is not a complete evaluation counts as "no previous model".
   */
  previousEvaluation?: unknown;
  /** Shrinkage constant. Default 10. */
  k?: number;
  /** Default 30. */
  minPosts?: number;
  /** Default 180. */
  windowDays?: number;
  /** How much worse the relative held-out error may be and still count as "not worse". Default 0. */
  promotionTolerance?: number;
};

/** Held-out error relative to the naive baseline; lower is better. `null` if the baseline error is 0. */
export function relativeError(
  evaluation: Pick<ModelEvaluation, "mae" | "baseline_mae">,
): number | null {
  return evaluation.baseline_mae > 0 ? evaluation.mae / evaluation.baseline_mae : null;
}

/**
 * Promotion rule: a new version becomes active only if it is not worse than the
 * current one on held-out error. The two versions were tested on different posts,
 * so the comparison uses the error relative to the naive baseline of each test
 * set (`mae / baseline_mae`), which stays comparable when the account grows.
 */
export function decidePromotion(
  newEvaluation: ModelEvaluation | null,
  previousEvaluation: unknown,
  tolerance: number = 0,
): PromotionDecision {
  if (!newEvaluation) {
    return {
      promote: false,
      reason: "insufficient_data",
      new_relative_error: null,
      previous_relative_error: null,
    };
  }
  const newRelative = relativeError(newEvaluation);
  const parsed = modelEvaluationSchema.safeParse(previousEvaluation);
  const previous = parsed.success ? parsed.data : null;
  const previousRelative = previous ? relativeError(previous) : null;

  if (!previous || previous.primary_target !== newEvaluation.primary_target) {
    return {
      promote: true,
      reason: "no_previous_model",
      new_relative_error: newRelative,
      previous_relative_error: null,
    };
  }

  // Fall back to the absolute error only when a relative error is undefined.
  const notWorse =
    newRelative !== null && previousRelative !== null
      ? newRelative <= previousRelative + tolerance
      : newEvaluation.mae <= previous.mae * (1 + tolerance);
  return {
    promote: notWorse,
    reason: notWorse ? "not_worse_than_previous" : "worse_than_previous",
    new_relative_error: newRelative,
    previous_relative_error: previousRelative,
  };
}

function hasAnyMetric(post: TrainingPost): boolean {
  return TARGET_KEYS.some((target) => {
    const value = post.metrics[target];
    return value !== null && Number.isFinite(value);
  });
}

/** Posts inside the window that have at least one 7-day metric, oldest first. */
export function selectTrainingPosts(
  posts: readonly TrainingPost[],
  asOf: Date,
  windowDays: number = TRAINING_WINDOW_DAYS,
): TrainingPost[] {
  const end = asOf.getTime();
  const start = end - windowDays * DAY_MS;
  return sortByTime(
    posts.filter((post) => {
      const time = Date.parse(post.publishedAt);
      return Number.isFinite(time) && time > start && time <= end && hasAnyMetric(post);
    }),
  );
}

function trainingRange(sorted: readonly TrainingPost[]): TrainingRange | null {
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) return null;
  const day = (post: TrainingPost) => new Date(post.publishedAt).toISOString().slice(0, 10);
  return { from: day(first), to: day(last) };
}

/**
 * Trains and evaluates the baseline bucket model for one social account.
 *
 * - Fewer than 30 usable posts, or nothing that can be evaluated on held-out
 *   data → `insufficient_data` with empty parameters and evaluation: no numbers.
 * - Otherwise `ready`: parameters fitted on every post of the window, the
 *   evaluation measured with the time-based 80/20 split, the derived confidence
 *   label, and whether this version should replace the previous one.
 */
export function trainPredictionModel(
  posts: readonly TrainingPost[],
  options: TrainOptions,
): TrainResult {
  const k = options.k ?? SHRINKAGE_K;
  const minPosts = options.minPosts ?? MIN_TRAINING_POSTS;
  const selected = selectTrainingPosts(posts, options.asOf, options.windowDays);

  const base = {
    model_type: "baseline_bucket" as const,
    training_sample_size: selected.length,
    required_sample_size: minPosts,
    training_range: trainingRange(selected),
  };
  const insufficient: TrainResult = {
    ...base,
    status: "insufficient_data",
    parameters: {},
    evaluation: {},
    promotion: decidePromotion(null, options.previousEvaluation),
  };
  if (selected.length < minPosts) return insufficient;

  const evaluation = evaluateBaselineModel(selected, { k, minPosts });
  if (!evaluation) return insufficient;
  const parameters = fitBaselineModel(selected, { referenceTime: options.asOf, k, minPosts });

  return {
    ...base,
    status: "ready",
    parameters,
    evaluation,
    confidence_label: confidenceLabel({
      sampleSize: primarySampleSize(parameters, evaluation),
      improvement: evaluation.improvement,
      beatsBaseline: evaluation.beats_baseline,
    }),
    shows_reliable_effect: evaluation.beats_baseline,
    promotion: decidePromotion(
      evaluation,
      options.previousEvaluation,
      options.promotionTolerance ?? 0,
    ),
  };
}
