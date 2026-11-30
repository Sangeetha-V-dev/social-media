/**
 * Engagement rate (docs/PROJECT_ARCHITECTURE.md section 9.2):
 *
 *   (likes + comments + shares + saves) ÷ impressions — or ÷ views where the platform
 *   has replaced impressions.
 *
 * Pure. The exact formula that was used is returned so it can be stored with the
 * snapshot (`analytics_snapshots.raw_metrics.formula`).
 *
 * Honest by construction:
 * - no denominator, or a denominator of 0 → `null` (not 0, not infinity);
 * - none of the four interaction counts reported → `null`;
 * - an interaction count the platform does not report is left out of the sum and out
 *   of the stored formula; it is not assumed to be 0.
 */

export type EngagementInputs = {
  likes: number | null | undefined;
  /** `comments_count` of a snapshot. */
  comments: number | null | undefined;
  shares: number | null | undefined;
  saves: number | null | undefined;
  impressions: number | null | undefined;
  views: number | null | undefined;
};

export type EngagementDenominator = "impressions" | "views";

export type EngagementRateResult = {
  /** Ratio (0.05 = 5%), rounded to 5 decimals like the `numeric(8,5)` column. */
  rate: number | null;
  /** The parts that were actually used, for example `(likes + comments_count) / views`. */
  formula: string | null;
  denominator: EngagementDenominator | null;
};

/** The general rule, for labels and documentation. */
export const ENGAGEMENT_RATE_FORMULA = "(likes + comments + shares + saves) / (impressions, or views)";

/** Largest value the `numeric(8,5)` column can hold. */
const MAX_STORABLE_RATE = 999.99999;

const NUMERATOR_PARTS = [
  ["likes", "likes"],
  ["comments", "comments_count"],
  ["shares", "shares"],
  ["saves", "saves"],
] as const;

function present(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

const NOT_AVAILABLE: EngagementRateResult = { rate: null, formula: null, denominator: null };

export function computeEngagementRate(inputs: EngagementInputs): EngagementRateResult {
  // Impressions when the platform reports them; views only when it does not.
  const denominator: EngagementDenominator | null = present(inputs.impressions)
    ? "impressions"
    : present(inputs.views)
      ? "views"
      : null;
  if (denominator === null) return NOT_AVAILABLE;

  const used = NUMERATOR_PARTS.filter(([key]) => present(inputs[key]));
  if (used.length === 0) return NOT_AVAILABLE;

  const formula = `(${used.map(([, column]) => column).join(" + ")}) / ${denominator}`;
  const divisor = inputs[denominator] as number;
  if (divisor === 0) return { rate: null, formula, denominator };

  const interactions = used.reduce((sum, [key]) => sum + (inputs[key] as number), 0);
  const rate = Math.round((interactions / divisor) * 1e5) / 1e5;
  if (!Number.isFinite(rate) || rate > MAX_STORABLE_RATE) return { rate: null, formula, denominator };
  return { rate, formula, denominator };
}
