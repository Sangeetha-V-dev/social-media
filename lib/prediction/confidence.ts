/**
 * Confidence label (docs/PROJECT_ARCHITECTURE.md section 9.3). Derived from the
 * training sample size and the measured held-out improvement, never invented:
 *
 *   high   — sample ≥ 150 and the model beats the naive baseline by ≥ 15%
 *   medium — sample ≥ 60 and the model beats the naive baseline
 *   low    — everything else
 */
import type { ConfidenceLabel } from "./types";

export const HIGH_CONFIDENCE_MIN_SAMPLE = 150;
export const HIGH_CONFIDENCE_MIN_IMPROVEMENT = 0.15;
export const MEDIUM_CONFIDENCE_MIN_SAMPLE = 60;

export type ConfidenceInput = {
  /** Posts the model was trained on. */
  sampleSize: number;
  /** `1 − mae / baseline_mae` on held-out data; `null` when it could not be measured. */
  improvement: number | null;
  /** The evaluation's verdict (`ModelEvaluation.beats_baseline`). */
  beatsBaseline: boolean;
};

export function confidenceLabel({
  sampleSize,
  improvement,
  beatsBaseline,
}: ConfidenceInput): ConfidenceLabel {
  if (!beatsBaseline || improvement === null || !(improvement > 0)) return "low";
  if (sampleSize >= HIGH_CONFIDENCE_MIN_SAMPLE && improvement >= HIGH_CONFIDENCE_MIN_IMPROVEMENT) {
    return "high";
  }
  if (sampleSize >= MEDIUM_CONFIDENCE_MIN_SAMPLE) return "medium";
  return "low";
}
