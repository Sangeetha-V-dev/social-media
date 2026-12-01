/**
 * Version 1 baseline bucket model (docs/PROJECT_ARCHITECTURE.md section 9.3).
 *
 *   prediction = back-transform( median(log(1 + metric)) + Σ shrunk feature effects )
 *
 * Pure arithmetic on data passed in: no I/O, no clock, no randomness.
 */
import { buildBestTimeGrid } from "./best-time";
import { confidenceLabel } from "./confidence";
import {
  betaSmoothedRate,
  clamp,
  fromLogScale,
  logit,
  median,
  quantile,
  roundTo,
  shrink,
  sigmoid,
  toLogScale,
} from "./stats";
import {
  HIGH_ENGAGEMENT_WINDOW_DAYS,
  MIN_TRAINING_POSTS,
  MODEL_FEATURES,
  PREDICTION_SCHEMA_VERSION,
  RANGE_HIGH_QUANTILE,
  RANGE_LOW_QUANTILE,
  SHRINKAGE_K,
  TARGET_KEYS,
  type BaselineParameters,
  type BaselinePrediction,
  type BucketEffect,
  type FeatureName,
  type HighEngagementModel,
  type ModelEvaluation,
  type PostFeatures,
  type PostPrediction,
  type PredictionIntervals,
  type TargetKey,
  type TargetModel,
  type TargetPrediction,
  type TrainingPost,
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Fewer held-out residuals than this cannot give a 10th and a 90th percentile. */
export const MIN_RESIDUALS_FOR_RANGE = 10;
/** Posts of the last 90 days needed to measure the top-quartile threshold. */
export const MIN_POSTS_FOR_THRESHOLD = 8;
const ROLLING_ORIGIN_START = 0.4;
const ROLLING_ORIGIN_FOLDS = 4;
const ROLLING_ORIGIN_MIN_FIT = 5;

/** One post's value for one target. Arrays of samples are ordered oldest first. */
export type TargetSample = { features: PostFeatures; value: number };

export type FittedEffects = Pick<TargetModel, "n" | "baseline" | "effects">;

function featureRecord<T>(): Record<FeatureName, Record<string, T>> {
  return {
    weekday: {},
    hour_bucket: {},
    media_type: {},
    text_length: {},
    has_link: {},
    hashtags: {},
    platform: {},
  };
}

/** Posts that reported this target, oldest first. */
export function samplesForTarget(
  posts: readonly TrainingPost[],
  target: TargetKey,
): TargetSample[] {
  const samples: Array<TargetSample & { time: number; index: number }> = [];
  posts.forEach((post, index) => {
    const value = post.metrics[target];
    if (value === null || !Number.isFinite(value)) return;
    samples.push({ features: post.features, value, time: Date.parse(post.publishedAt), index });
  });
  samples.sort((a, b) => a.time - b.time || a.index - b.index);
  return samples.map(({ features, value }) => ({ features, value }));
}

/**
 * Baseline = median of log(1 + value). For each feature value:
 * `effect = n / (n + k) × (median of the bucket − baseline)`.
 *
 * The bucket is summarised by its median, like the baseline. Comparing a bucket
 * MEAN with the account MEDIAN would give every bucket of a skewed account the
 * same spurious positive effect, and seven features would add it seven times.
 */
export function fitEffects(
  samples: readonly TargetSample[],
  k: number = SHRINKAGE_K,
): FittedEffects | null {
  const logs = samples.map((sample) => toLogScale(sample.value));
  const baseline = median(logs);
  if (baseline === null) return null;

  const groups = featureRecord<number[]>();
  samples.forEach((sample, index) => {
    const log = logs[index];
    if (log === undefined) return;
    for (const feature of MODEL_FEATURES) {
      (groups[feature][sample.features[feature]] ??= []).push(log);
    }
  });

  const effects = featureRecord<BucketEffect>();
  for (const feature of MODEL_FEATURES) {
    for (const [value, bucketLogs] of Object.entries(groups[feature])) {
      const bucketCentre = median(bucketLogs);
      if (bucketCentre === null) continue;
      effects[feature][value] = {
        n: bucketLogs.length,
        effect: shrink(bucketCentre - baseline, bucketLogs.length, k),
      };
    }
  }
  return { n: samples.length, baseline, effects };
}

/** Baseline plus the effects of the post's feature values, on the log scale. Unseen values add 0. */
export function predictLog(
  model: Pick<TargetModel, "baseline" | "effects">,
  features: PostFeatures,
): number {
  let log = model.baseline;
  for (const feature of MODEL_FEATURES) {
    log += model.effects[feature][features[feature]]?.effect ?? 0;
  }
  return log;
}

/**
 * Held-out residuals (actual − predicted, log scale) by rolling origin: the
 * oldest 40% is the first training set; the rest is predicted in four blocks,
 * each by a model fitted only on the posts before it. No post is ever predicted
 * by a model that saw it or anything published after it.
 */
export function heldOutResiduals(
  samples: readonly TargetSample[],
  k: number = SHRINKAGE_K,
): number[] {
  const n = samples.length;
  const start = Math.max(ROLLING_ORIGIN_MIN_FIT, Math.floor(n * ROLLING_ORIGIN_START));
  const residuals: number[] = [];
  if (start >= n) return residuals;

  for (let fold = 0; fold < ROLLING_ORIGIN_FOLDS; fold += 1) {
    const from = start + Math.round((fold * (n - start)) / ROLLING_ORIGIN_FOLDS);
    const to = start + Math.round(((fold + 1) * (n - start)) / ROLLING_ORIGIN_FOLDS);
    if (to <= from) continue;
    const fitted = fitEffects(samples.slice(0, from), k);
    if (!fitted) continue;
    for (const sample of samples.slice(from, to)) {
      residuals.push(toLogScale(sample.value) - predictLog(fitted, sample.features));
    }
  }
  return residuals;
}

/** Effects fitted on every sample, plus the range measured on held-out residuals. */
export function fitTargetModel(
  samples: readonly TargetSample[],
  k: number = SHRINKAGE_K,
): TargetModel | null {
  const fitted = fitEffects(samples, k);
  if (!fitted) return null;
  const residuals = heldOutResiduals(samples, k);
  const enough = residuals.length >= MIN_RESIDUALS_FOR_RANGE;
  return {
    ...fitted,
    residual_low: enough ? quantile(residuals, RANGE_LOW_QUANTILE) : null,
    residual_high: enough ? quantile(residuals, RANGE_HIGH_QUANTILE) : null,
    residual_count: residuals.length,
  };
}

/**
 * Point estimate and range in the metric's own unit. The range is the 10th and
 * 90th percentile of the held-out residuals applied around the prediction; it is
 * widened to include the estimate itself if the residuals are all on one side.
 */
export function predictTarget(model: TargetModel, features: PostFeatures): TargetPrediction {
  const log = predictLog(model, features);
  const hasRange = model.residual_low !== null && model.residual_high !== null;
  return {
    value: fromLogScale(log),
    low: hasRange ? fromLogScale(log + Math.min(0, model.residual_low ?? 0)) : null,
    high: hasRange ? fromLogScale(log + Math.max(0, model.residual_high ?? 0)) : null,
  };
}

/**
 * High-engagement model. "High" = engagement rate above the 75th percentile of
 * the account's last 90 days before `referenceTime`. For every feature value the
 * model stores how many posts had it and how many of those were high.
 */
export function fitHighEngagementModel(
  posts: readonly TrainingPost[],
  options: { referenceTime: Date; priorStrength?: number },
): HighEngagementModel | null {
  const priorStrength = options.priorStrength ?? SHRINKAGE_K;
  const reference = options.referenceTime.getTime();
  const windowStart = reference - HIGH_ENGAGEMENT_WINDOW_DAYS * DAY_MS;

  const rated: Array<{ features: PostFeatures; rate: number; time: number }> = [];
  for (const post of posts) {
    const rate = post.metrics.engagement_rate;
    const time = Date.parse(post.publishedAt);
    if (rate === null || !Number.isFinite(rate) || !Number.isFinite(time)) continue;
    rated.push({ features: post.features, rate, time });
  }

  const recent = rated.filter((post) => post.time > windowStart && post.time <= reference);
  if (recent.length < MIN_POSTS_FOR_THRESHOLD) return null;
  const threshold = quantile(
    recent.map((post) => post.rate),
    0.75,
  );
  if (threshold === null) return null;

  const buckets = featureRecord<{ n: number; high: number }>();
  let highTotal = 0;
  for (const post of rated) {
    const high = post.rate > threshold ? 1 : 0;
    highTotal += high;
    for (const feature of MODEL_FEATURES) {
      const bucket = (buckets[feature][post.features[feature]] ??= { n: 0, high: 0 });
      bucket.n += 1;
      bucket.high += high;
    }
  }

  return {
    n: rated.length,
    threshold,
    threshold_sample_size: recent.length,
    // Jeffreys-smoothed so the prior centre is never exactly 0 or 1.
    base_rate: (highTotal + 0.5) / (rated.length + 1),
    prior_strength: priorStrength,
    buckets,
  };
}

/**
 * Chance that the post lands above the threshold. For each feature value, the
 * share of historical posts with that value that were high is smoothed with a
 * Beta prior centred on the account-wide rate; the per-feature shares are then
 * combined as log-odds differences from that rate. With no matching history the
 * answer is the account-wide rate.
 */
export function predictHighEngagement(model: HighEngagementModel, features: PostFeatures): number {
  const baseLogit = logit(model.base_rate);
  let total = baseLogit;
  for (const feature of MODEL_FEATURES) {
    const bucket = model.buckets[feature][features[feature]];
    if (!bucket) continue;
    const rate = betaSmoothedRate(bucket.high, bucket.n, model.base_rate, model.prior_strength);
    total += logit(rate) - baseLogit;
  }
  return clamp(sigmoid(total), 0, 1);
}

export type FitBaselineOptions = {
  /** End of the 90-day window for the high-engagement threshold (normally "now"). */
  referenceTime: Date;
  /** Shrinkage constant. Default 10. */
  k?: number;
  /** A target or the best-time grid is fitted only with at least this many posts. Default 30. */
  minPosts?: number;
};

/** Fits every target that has enough posts. A target without enough data is `null`. */
export function fitBaselineModel(
  posts: readonly TrainingPost[],
  options: FitBaselineOptions,
): BaselineParameters {
  const k = options.k ?? SHRINKAGE_K;
  const minPosts = options.minPosts ?? MIN_TRAINING_POSTS;

  const fit = (target: TargetKey): TargetModel | null => {
    const samples = samplesForTarget(posts, target);
    return samples.length >= minPosts ? fitTargetModel(samples, k) : null;
  };
  const rated = samplesForTarget(posts, "engagement_rate");
  const enoughRated = rated.length >= minPosts;

  return {
    schema_version: PREDICTION_SCHEMA_VERSION,
    model_type: "baseline_bucket",
    transform: "log1p",
    shrinkage_k: k,
    targets: {
      impressions: fit("impressions"),
      likes: fit("likes"),
      comments: fit("comments"),
      engagement_rate: fit("engagement_rate"),
    },
    high_engagement: enoughRated
      ? fitHighEngagementModel(posts, { referenceTime: options.referenceTime, priorStrength: k })
      : null,
    best_time: enoughRated ? buildBestTimeGrid(rated, { k }) : null,
  };
}

/** Unrounded estimates for one post. */
export function predictBaseline(
  parameters: BaselineParameters,
  features: PostFeatures,
): BaselinePrediction {
  const predict = (target: TargetKey): TargetPrediction | null => {
    const model = parameters.targets[target];
    return model ? predictTarget(model, features) : null;
  };
  return {
    targets: {
      impressions: predict("impressions"),
      likes: predict("likes"),
      comments: predict("comments"),
      engagement_rate: predict("engagement_rate"),
    },
    high_engagement_probability: parameters.high_engagement
      ? predictHighEngagement(parameters.high_engagement, features)
      : null,
  };
}

function roundTarget(target: TargetKey, value: number): number {
  // Counts are whole numbers (bigint columns); the rate is numeric(8, 5).
  return target === "engagement_rate" ? roundTo(value, 5) : Math.round(value);
}

/** Posts behind the primary target: the sample size shown with a prediction. */
export function primarySampleSize(
  parameters: BaselineParameters,
  evaluation: ModelEvaluation,
): number {
  return parameters.targets[evaluation.primary_target]?.n ?? 0;
}

/**
 * Column values for a `prediction_results` row. The confidence label is derived
 * from the training sample size and the error measured on held-out data.
 */
export function predictPost(
  model: { parameters: BaselineParameters; evaluation: ModelEvaluation },
  features: PostFeatures,
): PostPrediction {
  const sampleSize = primarySampleSize(model.parameters, model.evaluation);
  const raw = predictBaseline(model.parameters, features);
  const intervals: PredictionIntervals = {};
  const expected = (target: TargetKey): number | null => {
    const prediction = raw.targets[target];
    return prediction ? roundTarget(target, prediction.value) : null;
  };
  for (const target of TARGET_KEYS) {
    const prediction = raw.targets[target];
    if (!prediction || prediction.low === null || prediction.high === null) continue;
    intervals[target] = {
      low: roundTarget(target, prediction.low),
      high: roundTarget(target, prediction.high),
    };
  }
  return {
    features,
    expected_impressions: expected("impressions"),
    expected_likes: expected("likes"),
    expected_comments: expected("comments"),
    expected_engagement_rate: expected("engagement_rate"),
    high_engagement_probability:
      raw.high_engagement_probability === null
        ? null
        : roundTo(raw.high_engagement_probability, 3),
    intervals,
    sample_size: sampleSize,
    confidence_label: confidenceLabel({
      sampleSize,
      improvement: model.evaluation.improvement,
      beatsBaseline: model.evaluation.beats_baseline,
    }),
  };
}
