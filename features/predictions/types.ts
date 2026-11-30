import type { PlatformId } from "@/config/platforms";
import type { ConfidenceLabel, PostFeatures, TargetKey, Weekday } from "@/lib/prediction";

/**
 * Prediction DTOs. Client-safe.
 *
 * Every number in these shapes was read from a stored model (`prediction_models`) or a
 * stored result (`prediction_results`). When a model has too little data the shapes carry
 * NO numbers except the two post counts (docs/PROJECT_ARCHITECTURE.md section 9.1).
 */

export type PredictionAccountDto = {
  id: string;
  platform: PlatformId;
  displayName: string;
  username: string | null;
  status: string;
};

export type ActiveModelDto = {
  modelId: string;
  socialAccountId: string;
  version: number;
  trainedAt: string;
  /** Posts behind the model's main target. */
  sampleSize: number;
  confidenceLabel: ConfidenceLabel;
};

export type ModelQualityDto =
  /** The training job has not looked at this account yet. */
  | { status: "not_trained"; required: number }
  /** "Not enough data yet": the two post counts and nothing else. */
  | { status: "insufficient_data"; required: number; available: number; checkedAt: string }
  | {
      status: "ready";
      modelId: string;
      version: number;
      trainedAt: string;
      /** Posts with 7-day metrics the model was trained on. */
      trainingSampleSize: number;
      /** Posts behind the main target (shown with every estimate). */
      sampleSize: number;
      /** Oldest and newest post used, `YYYY-MM-DD`. Null when the stored range could not be read. */
      trainingRange: { from: string; to: string } | null;
      primaryTarget: TargetKey;
      /** Held-out posts (the newest 20%) the error was measured on. */
      testSize: number;
      /** Mean absolute error on the held-out posts, in the unit of the main target. */
      mae: number;
      /** The same error for "always predict the account median". */
      baselineMae: number;
      /** `1 − mae / baselineMae`. Negative = worse than the naive baseline. */
      improvement: number | null;
      /** Share of held-out posts whose real value fell inside the 10–90% range (target about 0.8). */
      intervalCoverage: number | null;
      /** False = timing and format show no reliable effect for this account yet. */
      showsReliableEffect: boolean;
      confidenceLabel: ConfidenceLabel;
    };

export type BestTimeSlotDto = {
  weekday: Weekday;
  hour: number;
  /** Typical engagement rate (ratio). An estimate. */
  estimate: number;
  /** Posts published in this cell. */
  posts: number;
};

export type BestTimesDto = {
  /** The workspace time zone the weekdays and hours are in. */
  timeZone: string;
  /** Posts with an engagement rate behind the grid. */
  sampleSize: number;
  /** A cell with fewer posts is "no data". */
  minPosts: number;
  /** `values[weekday][hour]`, Monday first. `null` = no data, never 0. */
  values: Array<Array<number | null>>;
  /** Posts per cell, same layout. */
  counts: number[][];
  /** Best cells that have data, best first. */
  top: BestTimeSlotDto[];
};

export type PredictionMetricDto = {
  key: TargetKey;
  /** Middle value. `null` = this metric has no model (too few posts reported it). */
  value: number | null;
  /** 10–90% range from held-out residuals. `null` = no measured range. */
  low: number | null;
  high: number | null;
};

/** One stored estimate for one account. Always an estimate, never a promise. */
export type PredictionDto = {
  /** Id of the stored `prediction_results` row; null when it could not be stored. */
  id: string | null;
  socialAccountId: string;
  modelId: string;
  modelVersion: number;
  trainedAt: string;
  isEstimate: true;
  metrics: PredictionMetricDto[];
  /** Chance of landing in the account's top quarter (0–1). `null` = not available. */
  highEngagementProbability: number | null;
  sampleSize: number;
  confidenceLabel: ConfidenceLabel;
  /** False = timing and format show no reliable effect for this account yet. */
  showsReliableEffect: boolean;
  features: PostFeatures;
};

/** Result of `predictDraftAction`. */
export type DraftPredictionDto =
  /** "Not enough data yet". `available` is null when the account was never looked at. */
  | { status: "insufficient_data"; required: number; available: number | null }
  | { status: "ready"; prediction: PredictionDto };

export type RecentPredictionDto = {
  id: string;
  createdAt: string;
  socialAccountId: string;
  postId: string | null;
  confidenceLabel: ConfidenceLabel;
  sampleSize: number;
  expected: Record<TargetKey, number | null>;
  /** Real values 7 days after publishing; null until the job has filled them. */
  actual: Record<TargetKey, number | null> | null;
  evaluatedAt: string | null;
};

export type LiveErrorDto = {
  /** Stored estimates whose real result is known. */
  evaluated: number;
  /** Mean absolute error per metric over the evaluated estimates; null when none has both values. */
  mae: Record<TargetKey, { value: number; count: number } | null>;
};

export const TARGET_LABELS: Readonly<Record<TargetKey, string>> = {
  impressions: "Impressions or views",
  likes: "Likes",
  comments: "Comments",
  engagement_rate: "Engagement rate",
};

export const WEEKDAY_LABELS: Readonly<Record<Weekday, string>> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

export const CONFIDENCE_TEXT: Readonly<Record<ConfidenceLabel, string>> = {
  low: "Low confidence",
  medium: "Medium confidence",
  high: "High confidence",
};
