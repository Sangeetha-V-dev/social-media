import { describe, expect, it } from "vitest";

import { trainPredictionModel } from "@/lib/prediction";
import { featuresFor, makeSyntheticPosts, plantedEffect, SYNTHETIC_AS_OF } from "@/lib/prediction/synthetic.fixture";

import {
  parseActual,
  parseDateRange,
  parseStoredModel,
  predictWithModel,
  summariseLiveError,
  toBestTimes,
  toDateRangeLiteral,
  toModelQuality,
  type StoredModelRow,
} from "./model";
import type { RecentPredictionDto } from "./types";

function trainedRow(): StoredModelRow {
  const posts = makeSyntheticPosts({ count: 200, seed: 11, logEffect: plantedEffect, tuesdayEveningShare: 0.15 });
  const trained = trainPredictionModel(posts, { asOf: SYNTHETIC_AS_OF });
  if (trained.status !== "ready") throw new Error("the fixture must train");
  return {
    id: "model-1",
    social_account_id: "acc-1",
    version: 3,
    status: "active",
    trained_at: "2026-06-30T03:00:00.000Z",
    training_sample_size: trained.training_sample_size,
    training_range: "[2026-01-10,2026-06-30)",
    // As read back from jsonb.
    parameters: JSON.parse(JSON.stringify(trained.parameters)),
    evaluation: JSON.parse(JSON.stringify(trained.evaluation)),
  };
}

describe("date ranges", () => {
  it("writes an inclusive range and reads back what Postgres returns", () => {
    expect(toDateRangeLiteral({ from: "2026-01-10", to: "2026-06-29" })).toBe("[2026-01-10,2026-06-29]");
    // Postgres stores [a,b] as [a,b+1).
    expect(parseDateRange("[2026-01-10,2026-06-30)")).toEqual({ from: "2026-01-10", to: "2026-06-29" });
    expect(parseDateRange("[2026-01-10,2026-06-29]")).toEqual({ from: "2026-01-10", to: "2026-06-29" });
  });

  it("gives null for anything it cannot read", () => {
    expect(parseDateRange(null)).toBeNull();
    expect(parseDateRange("empty")).toBeNull();
    expect(parseDateRange("[2026-01-10,)")).toBeNull();
    expect(parseDateRange("[2026-06-30,2026-01-10)")).toBeNull();
  });
});

describe("parseStoredModel", () => {
  it("parses a stored model", () => {
    expect(parseStoredModel(trainedRow())).not.toBeNull();
  });

  it("refuses an insufficient_data row (empty parameters) and a damaged evaluation", () => {
    expect(parseStoredModel({ ...trainedRow(), parameters: {}, evaluation: {} })).toBeNull();
    expect(parseStoredModel({ ...trainedRow(), evaluation: { mae: "small" } })).toBeNull();
  });
});

describe("toModelQuality", () => {
  it("copies every number from the stored evaluation", () => {
    const row = trainedRow();
    const model = parseStoredModel(row)!;
    const quality = toModelQuality(model);

    expect(quality).toMatchObject({
      status: "ready",
      modelId: "model-1",
      version: 3,
      trainingSampleSize: row.training_sample_size,
      trainingRange: { from: "2026-01-10", to: "2026-06-29" },
      primaryTarget: model.evaluation.primary_target,
      testSize: model.evaluation.test_size,
      mae: model.evaluation.mae,
      baselineMae: model.evaluation.baseline_mae,
      improvement: model.evaluation.improvement,
      intervalCoverage: model.evaluation.interval_coverage,
      showsReliableEffect: model.evaluation.beats_baseline,
    });
  });
});

describe("toBestTimes", () => {
  it("lays the stored grid out as 7 × 24 with null for cells without data", () => {
    const model = parseStoredModel(trainedRow())!;
    const best = toBestTimes(model, "Europe/London")!;

    expect(best.timeZone).toBe("Europe/London");
    expect(best.values).toHaveLength(7);
    expect(best.values.every((row) => row.length === 24)).toBe(true);
    const cells = model.parameters.best_time!.cells;
    const noData = cells.filter((cell) => cell.estimate === null).length;
    expect(best.values.flat().filter((value) => value === null)).toHaveLength(noData);
    expect(noData).toBeGreaterThan(0);
    // Monday 00:00 is the first cell.
    expect(best.values[0]?.[0]).toBe(cells[0]?.estimate);
    expect(best.counts[0]?.[0]).toBe(cells[0]?.n);
    expect(best.top.length).toBeGreaterThan(0);
    expect(best.top.every((slot) => slot.posts >= best.minPosts)).toBe(true);
  });

  it("gives null when the model has no grid", () => {
    const model = parseStoredModel(trainedRow())!;
    expect(toBestTimes({ ...model, parameters: { ...model.parameters, best_time: null } }, "UTC")).toBeNull();
  });
});

describe("predictWithModel", () => {
  it("returns a labelled estimate with middle value, range, sample size and confidence", () => {
    const model = parseStoredModel(trainedRow())!;
    const { result, dto } = predictWithModel(model, featuresFor({ media_type: "video" }));

    expect(dto.isEstimate).toBe(true);
    expect(dto.id).toBeNull();
    expect(dto.modelId).toBe("model-1");
    expect(dto.sampleSize).toBe(result.sample_size);
    expect(dto.confidenceLabel).toBe(result.confidence_label);
    expect(dto.showsReliableEffect).toBe(model.evaluation.beats_baseline);
    const impressions = dto.metrics.find((metric) => metric.key === "impressions")!;
    expect(impressions.value).toBe(result.expected_impressions);
    expect(impressions.low).toBe(result.intervals.impressions?.low ?? null);
    expect(impressions.high).toBe(result.intervals.impressions?.high ?? null);
    expect(impressions.low!).toBeLessThanOrEqual(impressions.value!);
    expect(impressions.high!).toBeGreaterThanOrEqual(impressions.value!);
  });
});

describe("real results", () => {
  const row = (id: string, expected: number | null, actual: number | null | undefined): RecentPredictionDto => ({
    id,
    createdAt: "2026-06-01T00:00:00.000Z",
    socialAccountId: "acc-1",
    postId: null,
    confidenceLabel: "low",
    sampleSize: 40,
    expected: { impressions: expected, likes: null, comments: null, engagement_rate: null },
    actual: actual === undefined ? null : { impressions: actual, likes: null, comments: null, engagement_rate: null },
    evaluatedAt: actual === undefined ? null : "2026-06-09T03:00:00.000Z",
  });

  it("reads a stored actual and keeps missing metrics null", () => {
    expect(parseActual({ impressions: 900, likes: 30, snapshot_date: "2026-06-27" })).toEqual({
      impressions: 900,
      likes: 30,
      comments: null,
      engagement_rate: null,
    });
    expect(parseActual(null)).toBeNull();
    expect(parseActual([1, 2])).toBeNull();
  });

  it("averages the error only over estimates that have a real value", () => {
    const summary = summariseLiveError([row("a", 100, 150), row("b", 200, 180), row("c", 300, undefined), row("d", 50, null)]);
    expect(summary.evaluated).toBe(3);
    expect(summary.mae.impressions).toEqual({ value: 35, count: 2 });
    expect(summary.mae.likes).toBeNull();
  });

  it("has no error figure when nothing was evaluated", () => {
    const summary = summariseLiveError([row("a", 100, undefined)]);
    expect(summary.evaluated).toBe(0);
    expect(Object.values(summary.mae).every((value) => value === null)).toBe(true);
  });
});
