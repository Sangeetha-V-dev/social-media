// @vitest-environment node
import { describe, expect, it } from "vitest";

import { predictPost } from "./baseline";
import {
  SYNTHETIC_AS_OF,
  featuresFor,
  makeSyntheticPosts,
  plantedEffect,
} from "./synthetic.fixture";
import { decidePromotion, selectTrainingPosts, trainPredictionModel } from "./train";
import {
  baselineParametersSchema,
  modelEvaluationSchema,
  predictionIntervalsSchema,
  type ModelEvaluation,
} from "./types";

const asOf = SYNTHETIC_AS_OF;

function collectNumbers(value: unknown): number[] {
  if (typeof value === "number") return [value];
  if (Array.isArray(value)) return value.flatMap(collectNumbers);
  if (value && typeof value === "object") return Object.values(value).flatMap(collectNumbers);
  return [];
}

describe("trainPredictionModel", () => {
  it("returns insufficient_data with NO numbers for fewer than 30 posts", () => {
    const result = trainPredictionModel(
      makeSyntheticPosts({ count: 29, seed: 1, logEffect: plantedEffect }),
      { asOf },
    );
    expect(result.status).toBe("insufficient_data");
    expect(result.training_sample_size).toBe(29);
    expect(result.required_sample_size).toBe(30);
    expect(result.parameters).toEqual({});
    expect(result.evaluation).toEqual({});
    expect(collectNumbers(result.parameters)).toEqual([]);
    expect(collectNumbers(result.evaluation)).toEqual([]);
    expect(result).not.toHaveProperty("confidence_label");
    expect(result.promotion).toEqual({
      promote: false,
      reason: "insufficient_data",
      new_relative_error: null,
      previous_relative_error: null,
    });
  });

  it("becomes ready at exactly 30 posts", () => {
    const result = trainPredictionModel(makeSyntheticPosts({ count: 30, seed: 1 }), { asOf });
    expect(result.status).toBe("ready");
    expect(result.training_sample_size).toBe(30);
  });

  it("ignores posts outside the 180-day window and posts without any metric", () => {
    const inside = makeSyntheticPosts({ count: 25, seed: 4 });
    const old = makeSyntheticPosts({
      count: 40,
      seed: 5,
      asOf: new Date(asOf.getTime() - 200 * 86_400_000),
    }).map((post) => ({ ...post, id: `old-${post.id}` }));
    const empty = makeSyntheticPosts({ count: 40, seed: 6 }).map((post) => ({
      ...post,
      id: `empty-${post.id}`,
      metrics: { impressions: null, likes: null, comments: null, engagement_rate: null },
    }));
    expect(selectTrainingPosts([...inside, ...old, ...empty], asOf)).toHaveLength(25);
    // 105 rows were passed in, but only 25 are usable.
    const result = trainPredictionModel([...inside, ...old, ...empty], { asOf });
    expect(result.status).toBe("insufficient_data");
    expect(result.training_sample_size).toBe(25);
  });

  it("trains, evaluates and labels a model on data with a planted pattern", () => {
    const posts = makeSyntheticPosts({
      count: 400,
      seed: 7,
      logEffect: plantedEffect,
      tuesdayEveningShare: 0.2,
    });
    const result = trainPredictionModel(posts, { asOf });
    if (result.status !== "ready") throw new Error("expected a ready model");

    expect(result.model_type).toBe("baseline_bucket");
    expect(result.training_sample_size).toBe(400);
    expect(result.training_range?.from.localeCompare(result.training_range.to)).toBe(-1);
    expect(result.shows_reliable_effect).toBe(true);
    expect(result.confidence_label).toBe("high");
    expect(result.promotion).toMatchObject({ promote: true, reason: "no_previous_model" });

    // What is stored can be read back.
    const stored: unknown = JSON.parse(JSON.stringify(result));
    expect(stored).toEqual(result);
    expect(baselineParametersSchema.safeParse(result.parameters).success).toBe(true);
    expect(modelEvaluationSchema.safeParse(result.evaluation).success).toBe(true);

    const video = predictPost(
      result,
      featuresFor({ media_type: "video", weekday: "tue", hour: 19, hour_bucket: "18-20" }),
    );
    const image = predictPost(result, featuresFor());
    expect(video.expected_impressions ?? 0).toBeGreaterThan((image.expected_impressions ?? 0) * 2);
    expect(Number.isInteger(video.expected_impressions)).toBe(true);
    expect(video.intervals.impressions?.low ?? 0).toBeLessThan(video.expected_impressions ?? 0);
    expect(video.intervals.impressions?.high ?? 0).toBeGreaterThan(video.expected_impressions ?? 0);
    expect(video.high_engagement_probability ?? 0).toBeGreaterThan(0);
    expect(video.high_engagement_probability ?? 1).toBeLessThanOrEqual(1);
    expect(video.sample_size).toBe(400);
    expect(video.confidence_label).toBe("high");
    expect(predictionIntervalsSchema.safeParse(video.intervals).success).toBe(true);
  });

  it("claims no advantage on pure noise: never high confidence, no reliable effect", () => {
    const results = Array.from({ length: 20 }, (_, index) =>
      trainPredictionModel(makeSyntheticPosts({ count: 300, seed: 100 + index }), { asOf }),
    );
    const labels = results.map((result) =>
      result.status === "ready" ? result.confidence_label : "none",
    );
    expect(labels).not.toContain("high");
    expect(labels).not.toContain("none");
    expect(labels.filter((label) => label === "low").length).toBeGreaterThanOrEqual(17);

    const first = results[0];
    if (first?.status !== "ready") throw new Error("expected a ready model");
    expect(first.shows_reliable_effect).toBe(false);
    expect(first.confidence_label).toBe("low");
  });

  it("is deterministic for the same posts and the same asOf", () => {
    const posts = makeSyntheticPosts({ count: 120, seed: 9, logEffect: plantedEffect });
    expect(trainPredictionModel(posts, { asOf })).toEqual(trainPredictionModel(posts, { asOf }));
  });
});

describe("decidePromotion", () => {
  const strong = trainPredictionModel(
    makeSyntheticPosts({ count: 400, seed: 7, logEffect: plantedEffect, tuesdayEveningShare: 0.2 }),
    { asOf },
  );
  if (strong.status !== "ready") throw new Error("expected a ready model");
  const evaluation: ModelEvaluation = strong.evaluation;
  const withError = (mae: number): ModelEvaluation => ({ ...evaluation, mae });

  it("promotes the first model", () => {
    expect(decidePromotion(evaluation, null)).toMatchObject({
      promote: true,
      reason: "no_previous_model",
    });
    // An insufficient_data row stores {} as its evaluation.
    expect(decidePromotion(evaluation, {}).reason).toBe("no_previous_model");
    expect(decidePromotion(evaluation, undefined).promote).toBe(true);
  });

  it("promotes a model that is not worse than the current one", () => {
    const better = decidePromotion(withError(evaluation.mae * 0.9), evaluation);
    expect(better).toMatchObject({ promote: true, reason: "not_worse_than_previous" });
    expect(better.new_relative_error ?? 1).toBeLessThan(better.previous_relative_error ?? 0);
    expect(decidePromotion(evaluation, evaluation).promote).toBe(true);
  });

  it("does not promote a model that is worse than the current one", () => {
    const worse = decidePromotion(withError(evaluation.mae * 1.1), evaluation);
    expect(worse).toMatchObject({ promote: false, reason: "worse_than_previous" });
    // Unless the caller allows a tolerance.
    expect(decidePromotion(withError(evaluation.mae * 1.01), evaluation, 0.05).promote).toBe(true);
  });

  it("compares relative to each test set's naive baseline, not raw error", () => {
    // The account grew: both errors doubled, so the model is exactly as good as before.
    const grown: ModelEvaluation = {
      ...evaluation,
      mae: evaluation.mae * 2,
      baseline_mae: evaluation.baseline_mae * 2,
    };
    expect(decidePromotion(grown, evaluation).promote).toBe(true);
  });

  it("never promotes when there is no new evaluation", () => {
    expect(decidePromotion(null, evaluation)).toMatchObject({
      promote: false,
      reason: "insufficient_data",
    });
  });

  it("is wired into training: a noise model does not replace a better active model", () => {
    const noise = trainPredictionModel(makeSyntheticPosts({ count: 300, seed: 100 }), {
      asOf,
      previousEvaluation: evaluation,
    });
    expect(noise.promotion).toMatchObject({ promote: false, reason: "worse_than_previous" });
  });
});
