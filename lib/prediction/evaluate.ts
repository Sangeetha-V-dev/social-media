/**
 * Evaluation on held-out data (docs/PROJECT_ARCHITECTURE.md section 9.4).
 * Time-based split: train on the oldest 80%, test on the newest 20%. Nothing is
 * shuffled, so the model never sees the future of the posts it is tested on.
 */
import {
  fitHighEngagementModel,
  fitTargetModel,
  predictHighEngagement,
  predictTarget,
  samplesForTarget,
} from "./baseline";
import { fromLogScale, mean, median, standardDeviation, tCritical95 } from "./stats";
import {
  MIN_TRAINING_POSTS,
  PREDICTION_SCHEMA_VERSION,
  SHRINKAGE_K,
  TARGET_KEYS,
  TRAIN_FRACTION,
  type HighEngagementEvaluation,
  type ModelEvaluation,
  type TargetEvaluation,
  type TargetKey,
  type TrainingPost,
} from "./types";

/** Oldest first. Posts with the same timestamp keep their input order. */
export function sortByTime<T extends { publishedAt: string }>(posts: readonly T[]): T[] {
  return posts
    .map((post, index) => ({ post, index, time: Date.parse(post.publishedAt) }))
    .sort((a, b) => a.time - b.time || a.index - b.index)
    .map((entry) => entry.post);
}

/** Oldest `trainFraction` of the posts for training, the newest rest for testing. */
export function timeBasedSplit<T extends { publishedAt: string }>(
  posts: readonly T[],
  trainFraction: number = TRAIN_FRACTION,
): { train: T[]; test: T[] } {
  const sorted = sortByTime(posts);
  const trainCount = Math.floor(sorted.length * Math.min(1, Math.max(0, trainFraction)));
  return { train: sorted.slice(0, trainCount), test: sorted.slice(trainCount) };
}

function pairs(a: readonly number[], b: readonly number[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const left = a[index];
    const right = b[index];
    if (left !== undefined && right !== undefined) out.push([left, right]);
  }
  return out;
}

/** Mean of |predicted − actual|. `null` for no data. */
export function meanAbsoluteError(
  predicted: readonly number[],
  actual: readonly number[],
): number | null {
  return mean(pairs(predicted, actual).map(([p, a]) => Math.abs(p - a)));
}

/**
 * Median of |predicted − actual| ÷ actual, as a ratio. Posts whose real value
 * is 0 have no percentage error and are left out; `null` if none remain.
 */
export function medianAbsolutePercentageError(
  predicted: readonly number[],
  actual: readonly number[],
): number | null {
  const errors: number[] = [];
  for (const [p, a] of pairs(predicted, actual)) {
    if (a !== 0) errors.push(Math.abs(p - a) / Math.abs(a));
  }
  return median(errors);
}

/** Share of real values inside their [low, high] range. `null` for no data. */
export function intervalCoverage(
  intervals: ReadonlyArray<{ low: number; high: number }>,
  actual: readonly number[],
): number | null {
  const length = Math.min(intervals.length, actual.length);
  if (length === 0) return null;
  let inside = 0;
  for (let index = 0; index < length; index += 1) {
    const interval = intervals[index];
    const value = actual[index];
    if (interval && value !== undefined && value >= interval.low && value <= interval.high) {
      inside += 1;
    }
  }
  return inside / length;
}

/** Mean of (probability − outcome)². 0 = perfect; always answering 0.5 gives 0.25. */
export function brierScore(
  probabilities: readonly number[],
  outcomes: readonly boolean[],
): number | null {
  const length = Math.min(probabilities.length, outcomes.length);
  if (length === 0) return null;
  let total = 0;
  for (let index = 0; index < length; index += 1) {
    total += ((probabilities[index] ?? 0) - (outcomes[index] ? 1 : 0)) ** 2;
  }
  return total / length;
}

export type BaselineComparison = {
  /** `1 − mae / baseline_mae`; `null` when the baseline error is 0. */
  improvement: number | null;
  /** Paired t statistic of (baseline error − model error) per post. */
  t: number | null;
  /** Positive improvement that a one-sided paired t-test at 95% tells apart from chance. */
  beatsBaseline: boolean;
};

/**
 * Compares the model with the naive baseline on the same held-out posts.
 * A smaller error alone is not enough to "beat" the baseline: on pure noise the
 * model is ahead by luck about half of the time, so the per-post reduction in
 * absolute error must also be statistically distinguishable from zero.
 */
export function compareWithBaseline(
  modelErrors: readonly number[],
  baselineErrors: readonly number[],
): BaselineComparison {
  const differences = pairs(baselineErrors, modelErrors).map(([b, m]) => Math.abs(b) - Math.abs(m));
  const modelMae = mean(modelErrors.map(Math.abs));
  const baselineMae = mean(baselineErrors.map(Math.abs));
  const improvement =
    modelMae === null || baselineMae === null || baselineMae === 0
      ? null
      : 1 - modelMae / baselineMae;

  const meanDifference = mean(differences);
  const deviation = standardDeviation(differences);
  if (meanDifference === null || deviation === null) {
    return { improvement, t: null, beatsBaseline: false };
  }
  if (deviation === 0) {
    // Every post improved by exactly the same amount (or none did).
    return { improvement, t: null, beatsBaseline: meanDifference > 0 };
  }
  const t = meanDifference / (deviation / Math.sqrt(differences.length));
  return {
    improvement,
    t,
    beatsBaseline: meanDifference > 0 && t >= tCritical95(differences.length - 1),
  };
}

export type EvaluateOptions = {
  /** Shrinkage constant. Default 10. */
  k?: number;
  /** A target is evaluated only if at least this many posts reported it. Default 30. */
  minPosts?: number;
  /** Default 0.8. */
  trainFraction?: number;
};

function evaluateTarget(
  train: readonly TrainingPost[],
  test: readonly TrainingPost[],
  target: TargetKey,
  k: number,
): TargetEvaluation | null {
  const trainSamples = samplesForTarget(train, target);
  const testSamples = samplesForTarget(test, target);
  if (testSamples.length === 0) return null;
  const model = fitTargetModel(trainSamples, k);
  if (!model) return null;

  const naive = fromLogScale(model.baseline);
  const actual = testSamples.map((sample) => sample.value);
  const predictions = testSamples.map((sample) => predictTarget(model, sample.features));
  const predicted = predictions.map((prediction) => prediction.value);
  const naivePredicted = actual.map(() => naive);

  const mae = meanAbsoluteError(predicted, actual);
  const baselineMae = meanAbsoluteError(naivePredicted, actual);
  if (mae === null || baselineMae === null) return null;

  const ranges: Array<{ low: number; high: number }> = [];
  for (const prediction of predictions) {
    if (prediction.low !== null && prediction.high !== null) {
      ranges.push({ low: prediction.low, high: prediction.high });
    }
  }
  const comparison = compareWithBaseline(
    predicted.map((value, index) => value - (actual[index] ?? value)),
    actual.map((value) => naive - value),
  );

  return {
    train_size: trainSamples.length,
    test_size: testSamples.length,
    mae,
    mape: medianAbsolutePercentageError(predicted, actual),
    baseline_mae: baselineMae,
    baseline_mape: medianAbsolutePercentageError(naivePredicted, actual),
    interval_coverage: ranges.length === actual.length ? intervalCoverage(ranges, actual) : null,
    improvement: comparison.improvement,
    improvement_t: comparison.t,
    beats_baseline: comparison.beatsBaseline,
  };
}

function evaluateHighEngagement(
  train: readonly TrainingPost[],
  test: readonly TrainingPost[],
  k: number,
): HighEngagementEvaluation | null {
  const newestTrain = train[train.length - 1];
  if (!newestTrain) return null;
  const model = fitHighEngagementModel(train, {
    referenceTime: new Date(newestTrain.publishedAt),
    priorStrength: k,
  });
  if (!model) return null;

  const probabilities: number[] = [];
  const outcomes: boolean[] = [];
  for (const post of test) {
    const rate = post.metrics.engagement_rate;
    if (rate === null || !Number.isFinite(rate)) continue;
    probabilities.push(predictHighEngagement(model, post.features));
    outcomes.push(rate > model.threshold);
  }
  const brier = brierScore(probabilities, outcomes);
  const baselineBrier = brierScore(
    outcomes.map(() => model.base_rate),
    outcomes,
  );
  if (brier === null || baselineBrier === null) return null;
  return {
    test_size: outcomes.length,
    positives: outcomes.filter(Boolean).length,
    brier,
    baseline_brier: baselineBrier,
  };
}

/**
 * Fits the model on the oldest 80% and measures it on the newest 20%.
 * Returns `null` when no target can be evaluated (then no number may be shown).
 */
export function evaluateBaselineModel(
  posts: readonly TrainingPost[],
  options: EvaluateOptions = {},
): ModelEvaluation | null {
  const k = options.k ?? SHRINKAGE_K;
  const minPosts = options.minPosts ?? MIN_TRAINING_POSTS;
  const trainFraction = options.trainFraction ?? TRAIN_FRACTION;

  const { train, test } = timeBasedSplit(posts, trainFraction);
  const trainEnd = train[train.length - 1];
  const testStart = test[0];
  if (!trainEnd || !testStart) return null;

  const enough = (target: TargetKey) => samplesForTarget(posts, target).length >= minPosts;
  const evaluate = (target: TargetKey) =>
    enough(target) ? evaluateTarget(train, test, target, k) : null;
  const targets: Record<TargetKey, TargetEvaluation | null> = {
    impressions: evaluate("impressions"),
    likes: evaluate("likes"),
    comments: evaluate("comments"),
    engagement_rate: evaluate("engagement_rate"),
  };

  const primaryTarget = TARGET_KEYS.find((target) => targets[target] !== null);
  const primary = primaryTarget ? targets[primaryTarget] : null;
  if (!primaryTarget || !primary) return null;

  const highEngagement = enough("engagement_rate") ? evaluateHighEngagement(train, test, k) : null;

  return {
    schema_version: PREDICTION_SCHEMA_VERSION,
    split: {
      method: "time_based",
      train_fraction: trainFraction,
      train_size: train.length,
      test_size: test.length,
      train_end: trainEnd.publishedAt,
      test_start: testStart.publishedAt,
    },
    primary_target: primaryTarget,
    test_size: primary.test_size,
    mae: primary.mae,
    mape: primary.mape,
    baseline_mae: primary.baseline_mae,
    baseline_mape: primary.baseline_mape,
    interval_coverage: primary.interval_coverage,
    improvement: primary.improvement,
    beats_baseline: primary.beats_baseline,
    brier: highEngagement?.brier ?? null,
    baseline_brier: highEngagement?.baseline_brier ?? null,
    targets,
    high_engagement: highEngagement,
  };
}
