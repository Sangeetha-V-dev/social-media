// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  fitBaselineModel,
  fitEffects,
  fitHighEngagementModel,
  fitTargetModel,
  heldOutResiduals,
  predictBaseline,
  predictHighEngagement,
  predictLog,
  predictTarget,
  samplesForTarget,
  type TargetSample,
} from "./baseline";
import { fromLogScale, toLogScale } from "./stats";
import {
  SYNTHETIC_AS_OF,
  featuresFor,
  makeSyntheticPosts,
  plantedEffect,
} from "./synthetic.fixture";
import { baselineParametersSchema, type TrainingPost } from "./types";

function sample(value: number, overrides: Parameters<typeof featuresFor>[0] = {}): TargetSample {
  return { features: featuresFor(overrides), value };
}

describe("fitEffects", () => {
  it("uses the median of log(1 + value) as the baseline", () => {
    const fitted = fitEffects([sample(99), sample(999), sample(9999)]);
    expect(fitted?.baseline).toBeCloseTo(Math.log(1000));
    expect(fitted?.n).toBe(3);
  });

  it("shrinks the effect of a small bucket toward zero", () => {
    // 40 image posts at 100, and video posts at 800: 2 in one data set, 40 in the other.
    const images = Array.from({ length: 40 }, () => sample(100));
    const few = fitEffects([...images, sample(800, { media_type: "video" }), sample(800, { media_type: "video" })]);
    const many = fitEffects([
      ...images,
      ...Array.from({ length: 40 }, () => sample(800, { media_type: "video" })),
    ]);
    const raw = toLogScale(800) - toLogScale(100);

    const fewEffect = few?.effects.media_type.video;
    expect(fewEffect?.n).toBe(2);
    // n / (n + k) = 2 / 12 of the raw difference.
    expect(fewEffect?.effect).toBeCloseTo((2 / 12) * raw);

    const manyEffect = many?.effects.media_type.video;
    expect(manyEffect?.n).toBe(40);
    expect(manyEffect?.effect ?? 0).toBeGreaterThan(fewEffect?.effect ?? 0);
    expect(manyEffect?.effect ?? 0).toBeLessThan(raw);
  });

  it("adds nothing for a feature value it has never seen", () => {
    const fitted = fitEffects(Array.from({ length: 12 }, () => sample(500)));
    if (!fitted) throw new Error("fit failed");
    const seen = predictLog(fitted, featuresFor());
    const unseen = predictLog(fitted, featuresFor({ media_type: "carousel", weekday: "sun" }));
    expect(unseen).toBeCloseTo(seen);
    expect(fromLogScale(seen)).toBeCloseTo(500);
  });

  it("returns null without data", () => {
    expect(fitEffects([])).toBeNull();
    expect(fitTargetModel([])).toBeNull();
  });
});

describe("held-out residuals and range", () => {
  const posts = makeSyntheticPosts({ count: 200, seed: 11, logEffect: plantedEffect });
  const samples = samplesForTarget(posts, "impressions");

  it("predicts only the newest 60% of posts, each by a model fitted on older posts", () => {
    const residuals = heldOutResiduals(samples);
    expect(residuals).toHaveLength(120);
    // Changing the future must not change the residual of an earlier post.
    const changed = samples.map((item, index) =>
      index >= 150 ? { ...item, value: item.value * 100 } : item,
    );
    expect(heldOutResiduals(changed).slice(0, 70)).toEqual(residuals.slice(0, 70));
  });

  it("stores the 10th and 90th percentile of those residuals and applies them around the estimate", () => {
    const model = fitTargetModel(samples);
    if (!model) throw new Error("fit failed");
    expect(model.residual_count).toBe(120);
    expect(model.residual_low ?? 0).toBeLessThan(0);
    expect(model.residual_high ?? 0).toBeGreaterThan(0);

    const prediction = predictTarget(model, featuresFor());
    const log = predictLog(model, featuresFor());
    expect(prediction.value).toBeCloseTo(fromLogScale(log));
    expect(prediction.low).toBeCloseTo(fromLogScale(log + (model.residual_low ?? 0)));
    expect(prediction.high).toBeCloseTo(fromLogScale(log + (model.residual_high ?? 0)));
    expect(prediction.low ?? 0).toBeLessThan(prediction.value);
    expect(prediction.high ?? 0).toBeGreaterThan(prediction.value);
  });

  it("gives no range, rather than an invented one, when there are too few residuals", () => {
    const model = fitTargetModel(samples.slice(0, 12));
    if (!model) throw new Error("fit failed");
    expect(model.residual_count).toBeLessThan(10);
    expect(model.residual_low).toBeNull();
    const prediction = predictTarget(model, featuresFor());
    expect(prediction.low).toBeNull();
    expect(prediction.high).toBeNull();
    expect(prediction.value).toBeGreaterThan(0);
  });
});

describe("planted pattern", () => {
  const posts = makeSyntheticPosts({
    count: 400,
    seed: 7,
    logEffect: plantedEffect,
    tuesdayEveningShare: 0.2,
  });
  const parameters = fitBaselineModel(posts, { referenceTime: SYNTHETIC_AS_OF });

  it("recovers the direction of the planted effects", () => {
    const impressions = parameters.targets.impressions;
    if (!impressions) throw new Error("no impressions model");
    expect(impressions.effects.media_type.video?.effect ?? 0).toBeGreaterThan(0.5);
    expect(impressions.effects.media_type.image?.effect ?? 0).toBeLessThan(0);
    expect(impressions.effects.weekday.tue?.effect ?? 0).toBeGreaterThan(0);
    expect(impressions.effects.hour_bucket["18-20"]?.effect ?? 0).toBeGreaterThan(0);

    const best = predictBaseline(
      parameters,
      featuresFor({ media_type: "video", weekday: "tue", hour: 19, hour_bucket: "18-20" }),
    );
    const plain = predictBaseline(parameters, featuresFor());
    const bestValue = best.targets.impressions?.value ?? 0;
    const plainValue = plain.targets.impressions?.value ?? 0;
    expect(bestValue).toBeGreaterThan(plainValue * 2);
    expect(best.high_engagement_probability ?? 0).toBeGreaterThan(
      plain.high_engagement_probability ?? 1,
    );
  });

  it("produces parameters that match the stored schema and survive JSON", () => {
    const roundTrip: unknown = JSON.parse(JSON.stringify(parameters));
    const parsed = baselineParametersSchema.safeParse(roundTrip);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual(parameters);
  });

  it("is deterministic", () => {
    expect(fitBaselineModel(posts, { referenceTime: SYNTHETIC_AS_OF })).toEqual(parameters);
  });
});

describe("high-engagement probability", () => {
  function ratedPost(index: number, rate: number, mediaType: "video" | "image"): TrainingPost {
    return {
      id: `p${index}`,
      publishedAt: new Date(SYNTHETIC_AS_OF.getTime() - (index + 1) * 3_600_000).toISOString(),
      features: featuresFor({ media_type: mediaType }),
      metrics: { impressions: null, likes: null, comments: null, engagement_rate: rate },
    };
  }
  // 10 videos at 9%, 30 images at 2%: the top quartile is exactly the videos.
  const posts = [
    ...Array.from({ length: 10 }, (_, i) => ratedPost(i, 0.09, "video")),
    ...Array.from({ length: 30 }, (_, i) => ratedPost(10 + i, 0.02, "image")),
  ];
  const model = fitHighEngagementModel(posts, { referenceTime: SYNTHETIC_AS_OF });

  it("counts, per feature value, the posts above the 90-day top-quartile threshold", () => {
    expect(model?.n).toBe(40);
    expect(model?.threshold_sample_size).toBe(40);
    expect(model?.buckets.media_type.video).toEqual({ n: 10, high: 10 });
    expect(model?.buckets.media_type.image).toEqual({ n: 30, high: 0 });
    expect(model?.base_rate).toBeCloseTo(10.5 / 41);
  });

  it("is smoothed by the Beta prior: never 0 or 1, and equal to the base rate without history", () => {
    if (!model) throw new Error("no model");
    const video = predictHighEngagement(model, featuresFor({ media_type: "video" }));
    const image = predictHighEngagement(model, featuresFor({ media_type: "image" }));
    expect(video).toBeGreaterThan(model.base_rate);
    expect(video).toBeLessThan(1);
    expect(image).toBeLessThan(model.base_rate);
    expect(image).toBeGreaterThan(0);

    const unseen = predictHighEngagement(
      model,
      featuresFor({
        media_type: "carousel",
        weekday: "sun",
        hour_bucket: "00-02",
        text_length: "long",
        has_link: "yes",
        hashtags: "11+",
        platform: "x",
      }),
    );
    expect(unseen).toBeCloseTo(model.base_rate);
  });

  it("returns null when the last 90 days are too thin to measure a threshold", () => {
    const old = posts.map((post, index) => ({
      ...post,
      publishedAt: new Date(SYNTHETIC_AS_OF.getTime() - (100 + index) * 86_400_000).toISOString(),
    }));
    expect(fitHighEngagementModel(old, { referenceTime: SYNTHETIC_AS_OF })).toBeNull();
  });
});

describe("fitBaselineModel", () => {
  it("leaves a target without 30 reported values as null", () => {
    const posts = makeSyntheticPosts({ count: 60, seed: 3 }).map((post, index) => ({
      ...post,
      metrics: { ...post.metrics, comments: index < 20 ? post.metrics.comments : null },
    }));
    const parameters = fitBaselineModel(posts, { referenceTime: SYNTHETIC_AS_OF });
    expect(parameters.targets.comments).toBeNull();
    expect(parameters.targets.impressions?.n).toBe(60);
    expect(predictBaseline(parameters, featuresFor()).targets.comments).toBeNull();
  });
});
