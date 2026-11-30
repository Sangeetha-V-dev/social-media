/**
 * Prediction engine types (docs/PROJECT_ARCHITECTURE.md section 9).
 *
 * Shapes that are stored as jsonb (`prediction_models.parameters`,
 * `prediction_models.evaluation`, `prediction_results.features` / `.intervals`)
 * are Zod schemas with snake_case keys, so a row read back from the database
 * can be parsed before it is used. Function inputs use camelCase.
 *
 * No number in these shapes is invented: a value that could not be measured is `null`.
 */
import { z } from "zod";

import { PLATFORM_IDS } from "@/config/platforms";

/* ------------------------------------------------------------------ constants */

export const PREDICTION_SCHEMA_VERSION = 1;
/** Minimum posts with 7-day metrics before any number is shown. */
export const MIN_TRAINING_POSTS = 30;
/** Shrinkage constant: `effect = n / (n + k) × raw_effect`. */
export const SHRINKAGE_K = 10;
/** Only posts from the last 180 days are used. */
export const TRAINING_WINDOW_DAYS = 180;
/** "High engagement" = top quartile of the account's last 90 days. */
export const HIGH_ENGAGEMENT_WINDOW_DAYS = 90;
/** A weekday × hour cell with fewer posts is "no data". */
export const BEST_TIME_MIN_POSTS = 3;
/** Oldest share of posts used for training in the time-based evaluation split. */
export const TRAIN_FRACTION = 0.8;
/** The stored range is the 10th–90th percentile of held-out residuals. */
export const RANGE_LOW_QUANTILE = 0.1;
export const RANGE_HIGH_QUANTILE = 0.9;

export const TARGET_KEYS = ["impressions", "likes", "comments", "engagement_rate"] as const;
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const HOUR_BUCKETS = [
  "00-02",
  "03-05",
  "06-08",
  "09-11",
  "12-14",
  "15-17",
  "18-20",
  "21-23",
] as const;
export const MEDIA_TYPES = ["none", "image", "video", "carousel"] as const;
export const TEXT_LENGTH_BUCKETS = ["none", "short", "medium", "long"] as const;
export const HASHTAG_BUCKETS = ["0", "1-3", "4-10", "11+"] as const;
export const LINK_VALUES = ["no", "yes"] as const;

/** The categorical features the bucket model uses, all known before publishing. */
export const MODEL_FEATURES = [
  "weekday",
  "hour_bucket",
  "media_type",
  "text_length",
  "has_link",
  "hashtags",
  "platform",
] as const;

/* ------------------------------------------------------------------- features */

export const postFeaturesSchema = z.object({
  /** Weekday in the workspace time zone. */
  weekday: z.enum(WEEKDAYS),
  /** Hour 0–23 in the workspace time zone (used by the best-time grid). */
  hour: z.number().int().min(0).max(23),
  hour_bucket: z.enum(HOUR_BUCKETS),
  media_type: z.enum(MEDIA_TYPES),
  text_length: z.enum(TEXT_LENGTH_BUCKETS),
  has_link: z.enum(LINK_VALUES),
  hashtags: z.enum(HASHTAG_BUCKETS),
  platform: z.enum(PLATFORM_IDS),
});

export type TargetKey = (typeof TARGET_KEYS)[number];
export type Weekday = (typeof WEEKDAYS)[number];
export type HourBucket = (typeof HOUR_BUCKETS)[number];
export type MediaType = (typeof MEDIA_TYPES)[number];
export type TextLengthBucket = (typeof TEXT_LENGTH_BUCKETS)[number];
export type HashtagBucket = (typeof HASHTAG_BUCKETS)[number];
export type FeatureName = (typeof MODEL_FEATURES)[number];
/** Stored in `prediction_results.features`. */
export type PostFeatures = z.infer<typeof postFeaturesSchema>;

/** What is known about a post before it is published. */
export type PostInput = {
  /** UTC instant of (planned) publication. */
  publishedAt: Date | string;
  platform: PostFeatures["platform"];
  text: string;
  mediaType: MediaType;
  /** Overrides link detection in the text (for example a link attachment). */
  hasLink?: boolean;
  /** Overrides hashtag counting in the text. */
  hashtagCount?: number;
};

/**
 * Metric values at the 7-day point. `null` = the platform did not report it
 * (never 0). `impressions` holds `views` where the platform replaced impressions.
 * `engagement_rate` is a ratio (0.05 = 5%).
 */
export type PostMetrics = Record<TargetKey, number | null>;

/** One published post with its 7-day metrics. */
export type TrainingPost = {
  id: string;
  /** UTC instant, ISO 8601. */
  publishedAt: string;
  features: PostFeatures;
  metrics: PostMetrics;
};

/* ----------------------------------------------------------- model parameters */

const countSchema = z.number().int().min(0);

const bucketEffectSchema = z.object({
  /** Posts in this bucket. */
  n: countSchema,
  /** Shrunk difference from the baseline, on the log(1 + x) scale. */
  effect: z.number(),
});

const featureRecord = <T extends z.ZodType>(value: T) =>
  z.record(z.enum(MODEL_FEATURES), z.record(z.string(), value));

export const targetModelSchema = z.object({
  /** Posts used to fit this target. */
  n: countSchema,
  /** Median of log(1 + metric). */
  baseline: z.number(),
  effects: featureRecord(bucketEffectSchema),
  /**
   * 10th / 90th percentile of held-out residuals (actual − predicted, log scale),
   * from rolling-origin fits inside the training data. `null` when there were too
   * few held-out residuals to measure a range.
   */
  residual_low: z.number().nullable(),
  residual_high: z.number().nullable(),
  residual_count: countSchema,
});

export const highEngagementModelSchema = z.object({
  /** Posts with an engagement rate. */
  n: countSchema,
  /** 75th percentile of the engagement rate over the account's last 90 days. */
  threshold: z.number(),
  /** Posts of the last 90 days the threshold was measured on. */
  threshold_sample_size: countSchema,
  /** Account-wide share of posts above the threshold (centre of the Beta prior). */
  base_rate: z.number().min(0).max(1),
  /** Strength of the Beta prior, in pseudo-posts. */
  prior_strength: z.number().positive(),
  buckets: featureRecord(z.object({ n: countSchema, high: countSchema })),
});

export const bestTimeCellSchema = z.object({
  weekday: z.enum(WEEKDAYS),
  hour: z.number().int().min(0).max(23),
  /** Posts published in this cell. */
  n: countSchema,
  /** Typical engagement rate (ratio). `null` = fewer than 3 posts: "no data", not zero. */
  estimate: z.number().nullable(),
});

export const bestTimeGridSchema = z.object({
  /** Posts with an engagement rate. */
  n: countSchema,
  /** Account median engagement rate (ratio). */
  baseline: z.number(),
  min_posts: countSchema,
  /** 168 cells, Monday 00:00 first, hour-major within a weekday. */
  cells: z.array(bestTimeCellSchema).length(168),
});

export const baselineParametersSchema = z.object({
  schema_version: z.literal(PREDICTION_SCHEMA_VERSION),
  model_type: z.literal("baseline_bucket"),
  transform: z.literal("log1p"),
  shrinkage_k: z.number().positive(),
  /** `null` = fewer than 30 posts reported this metric. */
  targets: z.record(z.enum(TARGET_KEYS), targetModelSchema.nullable()),
  high_engagement: highEngagementModelSchema.nullable(),
  best_time: bestTimeGridSchema.nullable(),
});

export type BucketEffect = z.infer<typeof bucketEffectSchema>;
export type TargetModel = z.infer<typeof targetModelSchema>;
export type HighEngagementModel = z.infer<typeof highEngagementModelSchema>;
export type BestTimeCell = z.infer<typeof bestTimeCellSchema>;
export type BestTimeGrid = z.infer<typeof bestTimeGridSchema>;
/** Stored in `prediction_models.parameters` when the status is not `insufficient_data`. */
export type BaselineParameters = z.infer<typeof baselineParametersSchema>;

/* ----------------------------------------------------------------- evaluation */

const ratioSchema = z.number().min(0).max(1);

export const targetEvaluationSchema = z.object({
  train_size: countSchema,
  test_size: countSchema,
  /** Mean absolute error on the newest 20%, in the metric's own unit. */
  mae: z.number(),
  /** MEDIAN absolute percentage error as a ratio (0.25 = 25%). `null` when every real value was 0. */
  mape: z.number().nullable(),
  /** The same two numbers for "always predict the account median". */
  baseline_mae: z.number(),
  baseline_mape: z.number().nullable(),
  /** Share of real values inside the 10–90% range (target about 0.8). `null` without a range. */
  interval_coverage: ratioSchema.nullable(),
  /** `1 − mae / baseline_mae`. Negative = worse than the naive baseline. */
  improvement: z.number().nullable(),
  /** Paired t statistic of the per-post error reduction. `null` when it cannot be computed. */
  improvement_t: z.number().nullable(),
  /** True only when the improvement is positive AND distinguishable from chance (one-sided 95%). */
  beats_baseline: z.boolean(),
});

export const highEngagementEvaluationSchema = z.object({
  test_size: countSchema,
  /** Test posts that really were above the threshold. */
  positives: countSchema,
  /** Mean squared error of the probability (0 = perfect). */
  brier: z.number().min(0).max(1),
  /** Brier score of always answering the account-wide rate. */
  baseline_brier: z.number().min(0).max(1),
});

export const modelEvaluationSchema = z.object({
  schema_version: z.literal(PREDICTION_SCHEMA_VERSION),
  split: z.object({
    method: z.literal("time_based"),
    train_fraction: z.number(),
    train_size: countSchema,
    test_size: countSchema,
    /** Newest training post and oldest test post (UTC, ISO 8601). */
    train_end: z.string(),
    test_start: z.string(),
  }),
  /** The target the summary numbers below, the confidence label and the promotion rule use. */
  primary_target: z.enum(TARGET_KEYS),
  test_size: countSchema,
  mae: z.number(),
  mape: z.number().nullable(),
  baseline_mae: z.number(),
  baseline_mape: z.number().nullable(),
  interval_coverage: ratioSchema.nullable(),
  improvement: z.number().nullable(),
  beats_baseline: z.boolean(),
  brier: z.number().nullable(),
  baseline_brier: z.number().nullable(),
  /** `null` = the target could not be evaluated. */
  targets: z.record(z.enum(TARGET_KEYS), targetEvaluationSchema.nullable()),
  high_engagement: highEngagementEvaluationSchema.nullable(),
});

export type TargetEvaluation = z.infer<typeof targetEvaluationSchema>;
export type HighEngagementEvaluation = z.infer<typeof highEngagementEvaluationSchema>;
/** Stored in `prediction_models.evaluation` when the status is not `insufficient_data`. */
export type ModelEvaluation = z.infer<typeof modelEvaluationSchema>;

/* ---------------------------------------------------------------- predictions */

export const CONFIDENCE_LABELS = ["low", "medium", "high"] as const;
export type ConfidenceLabel = (typeof CONFIDENCE_LABELS)[number];

export const predictionIntervalsSchema = z.partialRecord(
  z.enum(TARGET_KEYS),
  z.object({ low: z.number(), high: z.number() }),
);
/** Stored in `prediction_results.intervals`: low and high value per metric that has a range. */
export type PredictionIntervals = z.infer<typeof predictionIntervalsSchema>;

/** Raw model output for one post. `null` = this target has no model or no measured range. */
export type TargetPrediction = {
  value: number;
  low: number | null;
  high: number | null;
};

export type BaselinePrediction = {
  targets: Record<TargetKey, TargetPrediction | null>;
  high_engagement_probability: number | null;
};

/** Column values for one `prediction_results` row. */
export type PostPrediction = {
  features: PostFeatures;
  expected_impressions: number | null;
  expected_likes: number | null;
  expected_comments: number | null;
  expected_engagement_rate: number | null;
  high_engagement_probability: number | null;
  intervals: PredictionIntervals;
  sample_size: number;
  confidence_label: ConfidenceLabel;
};

/* ------------------------------------------------------------------- training */

export type PromotionReason =
  | "insufficient_data"
  | "no_previous_model"
  | "not_worse_than_previous"
  | "worse_than_previous";

export type PromotionDecision = {
  /** True = store the new version as `active` and retire the previous one. */
  promote: boolean;
  reason: PromotionReason;
  /** Held-out error relative to the naive baseline (`mae / baseline_mae`); lower is better. */
  new_relative_error: number | null;
  previous_relative_error: number | null;
};

export type TrainingRange = {
  /** Oldest and newest post used (UTC dates, `YYYY-MM-DD`), for `prediction_models.training_range`. */
  from: string;
  to: string;
};

type TrainResultBase = {
  model_type: "baseline_bucket";
  /** Posts inside the 180-day window with at least one 7-day metric. */
  training_sample_size: number;
  required_sample_size: number;
  training_range: TrainingRange | null;
  promotion: PromotionDecision;
};

export type TrainResult =
  | (TrainResultBase & {
      /** "Not enough data yet": no parameters, no evaluation, no numbers. */
      status: "insufficient_data";
      parameters: Record<string, never>;
      evaluation: Record<string, never>;
    })
  | (TrainResultBase & {
      status: "ready";
      parameters: BaselineParameters;
      evaluation: ModelEvaluation;
      confidence_label: ConfidenceLabel;
      /** False = timing and format show no reliable effect for this account yet. */
      shows_reliable_effect: boolean;
    });
