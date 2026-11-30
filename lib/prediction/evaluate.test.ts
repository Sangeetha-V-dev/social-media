// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  brierScore,
  compareWithBaseline,
  evaluateBaselineModel,
  intervalCoverage,
  meanAbsoluteError,
  medianAbsolutePercentageError,
  sortByTime,
  timeBasedSplit,
} from "./evaluate";
import { makeSyntheticPosts, plantedEffect } from "./synthetic.fixture";
import { modelEvaluationSchema } from "./types";

describe("timeBasedSplit", () => {
  // Deliberately out of order.
  const posts = [5, 1, 9, 3, 7, 2, 10, 4, 8, 6].map((day) => ({
    id: `d${day}`,
    publishedAt: `2026-01-${String(day).padStart(2, "0")}T12:00:00.000Z`,
  }));

  it("trains on the oldest 80% and tests on the newest 20%", () => {
    const { train, test } = timeBasedSplit(posts);
    expect(train.map((post) => post.id)).toEqual(["d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8"]);
    expect(test.map((post) => post.id)).toEqual(["d9", "d10"]);
  });

  it("never leaks the future: every training post is older than every test post", () => {
    const shuffled = makeSyntheticPosts({ count: 137, seed: 5 }).reverse();
    const { train, test } = timeBasedSplit(shuffled);
    expect(train.length + test.length).toBe(137);
    expect(train).toHaveLength(109);
    const newestTrain = Math.max(...train.map((post) => Date.parse(post.publishedAt)));
    const oldestTest = Math.min(...test.map((post) => Date.parse(post.publishedAt)));
    expect(newestTrain).toBeLessThan(oldestTest);
    const trainIds = new Set(train.map((post) => post.id));
    expect(test.some((post) => trainIds.has(post.id))).toBe(false);
  });

  it("does not mutate its input and sorts oldest first", () => {
    const before = posts.map((post) => post.id);
    expect(sortByTime(posts)[0]?.id).toBe("d1");
    expect(posts.map((post) => post.id)).toEqual(before);
  });
});

describe("error metrics", () => {
  it("computes the mean absolute error", () => {
    expect(meanAbsoluteError([10, 20, 30], [12, 20, 24])).toBeCloseTo(8 / 3);
    expect(meanAbsoluteError([], [])).toBeNull();
  });

  it("computes the median absolute percentage error and skips real values of 0", () => {
    // Errors: 10%, 50%, 100%; the post with a real value of 0 has no percentage error.
    expect(medianAbsolutePercentageError([110, 50, 400, 5], [100, 100, 200, 0])).toBeCloseTo(0.5);
    expect(medianAbsolutePercentageError([5], [0])).toBeNull();
  });

  it("measures interval coverage", () => {
    const intervals = [
      { low: 0, high: 10 },
      { low: 0, high: 10 },
      { low: 0, high: 10 },
      { low: 0, high: 10 },
    ];
    expect(intervalCoverage(intervals, [5, 10, 11, -1])).toBe(0.5);
    expect(intervalCoverage([], [])).toBeNull();
  });
});

describe("brierScore", () => {
  const outcomes = [true, false, false, true];

  it("is 0 for a perfect predictor and 1 for a perfectly wrong one", () => {
    expect(brierScore([1, 0, 0, 1], outcomes)).toBe(0);
    expect(brierScore([0, 1, 1, 0], outcomes)).toBe(1);
  });

  it("is 0.25 for a constant 0.5, and p(1 − p) for a constant base rate", () => {
    expect(brierScore([0.5, 0.5, 0.5, 0.5], outcomes)).toBeCloseTo(0.25);
    // 1 of 4 positive, constant 0.25: 0.25 × 0.75 = 0.1875.
    expect(brierScore([0.25, 0.25, 0.25, 0.25], [true, false, false, false])).toBeCloseTo(0.1875);
  });

  it("is null without data", () => {
    expect(brierScore([], [])).toBeNull();
  });
});

describe("compareWithBaseline", () => {
  it("accepts a consistent improvement", () => {
    const baseline = [10, 12, 9, 11, 10, 13, 8, 10, 12, 11];
    const model = baseline.map((error, index) => error * (index % 2 === 0 ? 0.5 : 0.6));
    const result = compareWithBaseline(model, baseline);
    expect(result.improvement).toBeGreaterThan(0.4);
    expect(result.beatsBaseline).toBe(true);
  });

  it("does not accept a lead that one lucky post explains", () => {
    const baseline = [10, 10, 10, 10, 10, 10, 10, 10, 10, 100];
    const model = [11, 9, 11, 9, 11, 9, 11, 9, 11, 60];
    const result = compareWithBaseline(model, baseline);
    expect(result.improvement).toBeGreaterThan(0);
    expect(result.beatsBaseline).toBe(false);
  });

  it("does not accept a model that is worse or identical", () => {
    expect(compareWithBaseline([12, 12, 12], [10, 11, 9]).beatsBaseline).toBe(false);
    expect(compareWithBaseline([10, 11, 9], [10, 11, 9]).beatsBaseline).toBe(false);
    expect(compareWithBaseline([], []).beatsBaseline).toBe(false);
  });
});

describe("evaluateBaselineModel", () => {
  it("beats the naive baseline on held-out data when a real pattern exists", () => {
    const posts = makeSyntheticPosts({
      count: 400,
      seed: 7,
      logEffect: plantedEffect,
      tuesdayEveningShare: 0.2,
    });
    const evaluation = evaluateBaselineModel(posts);
    if (!evaluation) throw new Error("no evaluation");

    expect(evaluation.split.train_size).toBe(320);
    expect(evaluation.split.test_size).toBe(80);
    expect(Date.parse(evaluation.split.train_end)).toBeLessThan(
      Date.parse(evaluation.split.test_start),
    );
    expect(evaluation.primary_target).toBe("impressions");
    expect(evaluation.mae).toBeLessThan(evaluation.baseline_mae);
    expect(evaluation.improvement ?? 0).toBeGreaterThan(0.15);
    expect(evaluation.beats_baseline).toBe(true);
    expect(evaluation.mape ?? 1).toBeLessThan(evaluation.baseline_mape ?? 0);
    expect(evaluation.targets.engagement_rate?.beats_baseline).toBe(true);
    // The probability is better than always answering the base rate.
    expect(evaluation.brier ?? 1).toBeLessThan(evaluation.baseline_brier ?? 0);

    expect(modelEvaluationSchema.safeParse(JSON.parse(JSON.stringify(evaluation))).success).toBe(
      true,
    );
  });

  it("does not claim to beat the baseline on pure noise", () => {
    const seeds = Array.from({ length: 20 }, (_, index) => 100 + index);
    const evaluations = seeds.map((seed) =>
      evaluateBaselineModel(makeSyntheticPosts({ count: 300, seed })),
    );
    const claims = evaluations.filter((evaluation) => evaluation?.beats_baseline).length;
    // A one-sided 95% test is wrong about 1 time in 20 by construction.
    expect(claims).toBeLessThanOrEqual(3);
    for (const evaluation of evaluations) {
      // Nothing close to the 15% that "high" confidence needs.
      expect(evaluation?.improvement ?? 0).toBeLessThan(0.05);
    }
  });

  it("has interval coverage near 80% on well-specified data", () => {
    const posts = makeSyntheticPosts({ count: 1500, seed: 21, logEffect: plantedEffect });
    const evaluation = evaluateBaselineModel(posts);
    expect(evaluation?.test_size).toBe(300);
    expect(evaluation?.interval_coverage ?? 0).toBeGreaterThanOrEqual(0.72);
    expect(evaluation?.interval_coverage ?? 1).toBeLessThanOrEqual(0.9);
  });

  it("skips a target that fewer than 30 posts reported and returns null when nothing is left", () => {
    const posts = makeSyntheticPosts({ count: 80, seed: 2 }).map((post, index) => ({
      ...post,
      metrics: { ...post.metrics, impressions: index < 10 ? post.metrics.impressions : null },
    }));
    const evaluation = evaluateBaselineModel(posts);
    expect(evaluation?.targets.impressions).toBeNull();
    expect(evaluation?.primary_target).toBe("likes");

    expect(evaluateBaselineModel(makeSyntheticPosts({ count: 20, seed: 2 }))).toBeNull();
    expect(evaluateBaselineModel([])).toBeNull();
  });
});
