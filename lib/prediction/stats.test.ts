// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  betaSmoothedRate,
  fromLogScale,
  logit,
  mean,
  median,
  percentile,
  quantile,
  roundTo,
  shrink,
  sigmoid,
  standardDeviation,
  sum,
  tCritical95,
  toLogScale,
} from "./stats";

describe("stats", () => {
  it("returns null, never 0, for empty input", () => {
    expect(mean([])).toBeNull();
    expect(median([])).toBeNull();
    expect(quantile([], 0.9)).toBeNull();
    expect(standardDeviation([5])).toBeNull();
    expect(sum([])).toBe(0);
  });

  it("computes mean, median and standard deviation", () => {
    expect(mean([1, 2, 3, 6])).toBe(3);
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(standardDeviation([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
  });

  it("interpolates quantiles and does not mutate the input", () => {
    const values = [40, 10, 30, 20, 50];
    expect(quantile(values, 0)).toBe(10);
    expect(quantile(values, 1)).toBe(50);
    expect(quantile(values, 0.1)).toBeCloseTo(14);
    expect(quantile(values, 0.9)).toBeCloseTo(46);
    expect(percentile(values, 75)).toBe(40);
    expect(values).toEqual([40, 10, 30, 20, 50]);
  });

  it("transforms with log(1 + x) and back", () => {
    expect(toLogScale(0)).toBe(0);
    expect(toLogScale(Math.E - 1)).toBeCloseTo(1);
    for (const value of [0, 1, 37, 1250, 4_800_000, 0.0312]) {
      expect(fromLogScale(toLogScale(value))).toBeCloseTo(value, 6);
    }
    // A negative log-scale value cannot become a negative metric.
    expect(fromLogScale(-3)).toBe(0);
    expect(toLogScale(-5)).toBe(0);
  });

  it("shrinks small buckets toward zero with n / (n + k)", () => {
    expect(shrink(1, 0, 10)).toBe(0);
    expect(shrink(1, 1, 10)).toBeCloseTo(1 / 11);
    expect(shrink(1, 10, 10)).toBeCloseTo(0.5);
    expect(shrink(1, 990, 10)).toBeCloseTo(0.99);
    expect(shrink(-2, 10, 10)).toBeCloseTo(-1);
    // More posts: the effect moves monotonically toward the raw value.
    const steps = [1, 3, 10, 30, 100].map((n) => shrink(1, n, 10));
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
  });

  it("smooths a rate toward the prior", () => {
    expect(betaSmoothedRate(0, 0, 0.25, 10)).toBeCloseTo(0.25);
    expect(betaSmoothedRate(2, 2, 0.25, 10)).toBeCloseTo(4.5 / 12);
    expect(betaSmoothedRate(900, 1000, 0.25, 10)).toBeCloseTo(0.8936, 3);
  });

  it("has inverse logit and sigmoid, rounding and t critical values", () => {
    expect(sigmoid(logit(0.3))).toBeCloseTo(0.3);
    expect(roundTo(0.123456, 3)).toBe(0.123);
    expect(tCritical95(5)).toBeCloseTo(2.015, 1);
    expect(tCritical95(30)).toBeCloseTo(1.697, 2);
    expect(tCritical95(1000)).toBeCloseTo(1.646, 2);
    expect(tCritical95(0)).toBe(Number.POSITIVE_INFINITY);
  });
});
