/**
 * Small statistics helpers. Pure functions; an empty input gives `null`,
 * never 0 or NaN, so "no data" cannot be mistaken for a measurement.
 */

export function sum(values: readonly number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

export function mean(values: readonly number[]): number | null {
  return values.length === 0 ? null : sum(values) / values.length;
}

/**
 * Quantile with linear interpolation between order statistics
 * (`q = 0.5` is the median, `q = 0.9` the 90th percentile).
 */
export function quantile(values: readonly number[], q: number): number | null {
  if (values.length === 0 || !Number.isFinite(q)) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = Math.min(1, Math.max(0, q)) * (sorted.length - 1);
  const lowerIndex = Math.floor(position);
  const lower = sorted[lowerIndex];
  const upper = sorted[Math.min(sorted.length - 1, lowerIndex + 1)];
  if (lower === undefined || upper === undefined) return null;
  return lower + (upper - lower) * (position - lowerIndex);
}

export function median(values: readonly number[]): number | null {
  return quantile(values, 0.5);
}

/** `percentile(values, 90)` = `quantile(values, 0.9)`. */
export function percentile(values: readonly number[], p: number): number | null {
  return quantile(values, p / 100);
}

/** Sample standard deviation (n − 1). `null` for fewer than two values. */
export function standardDeviation(values: readonly number[]): number | null {
  const average = mean(values);
  if (average === null || values.length < 2) return null;
  let squares = 0;
  for (const value of values) squares += (value - average) ** 2;
  return Math.sqrt(squares / (values.length - 1));
}

/** `log(1 + x)`: social metrics are heavily skewed. Negative input is treated as 0. */
export function toLogScale(value: number): number {
  return Math.log1p(Math.max(0, value));
}

/** Inverse of `toLogScale`; never below 0. */
export function fromLogScale(value: number): number {
  return Math.max(0, Math.expm1(value));
}

/** `n / (n + k) × rawEffect`: a bucket with few posts moves the estimate very little. */
export function shrink(rawEffect: number, n: number, k: number): number {
  if (n <= 0) return 0;
  return (n / (n + k)) * rawEffect;
}

/** Posterior mean of a Beta prior centred on `priorRate` with `priorStrength` pseudo-observations. */
export function betaSmoothedRate(
  successes: number,
  n: number,
  priorRate: number,
  priorStrength: number,
): number {
  return (successes + priorStrength * priorRate) / (n + priorStrength);
}

export function logit(p: number): number {
  return Math.log(p / (1 - p));
}

export function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * One-sided 95% critical value of Student's t for `df` degrees of freedom
 * (Cornish–Fisher expansion around the normal 1.645; within 0.01 for df ≥ 4).
 */
export function tCritical95(df: number): number {
  if (df < 1) return Number.POSITIVE_INFINITY;
  return 1.645 + 1.524 / df + 1.42 / df ** 2 + 1.7 / df ** 3;
}
