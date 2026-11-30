// @vitest-environment node
import { describe, expect, it } from "vitest";

import { confidenceLabel } from "./confidence";

describe("confidenceLabel", () => {
  it("is high only with at least 150 posts AND at least 15% better than the baseline", () => {
    expect(confidenceLabel({ sampleSize: 150, improvement: 0.15, beatsBaseline: true })).toBe(
      "high",
    );
    expect(confidenceLabel({ sampleSize: 149, improvement: 0.4, beatsBaseline: true })).toBe(
      "medium",
    );
    expect(confidenceLabel({ sampleSize: 500, improvement: 0.149, beatsBaseline: true })).toBe(
      "medium",
    );
  });

  it("is medium with at least 60 posts and a model that beats the baseline", () => {
    expect(confidenceLabel({ sampleSize: 60, improvement: 0.01, beatsBaseline: true })).toBe(
      "medium",
    );
    expect(confidenceLabel({ sampleSize: 59, improvement: 0.5, beatsBaseline: true })).toBe("low");
  });

  it("is low whenever the model does not beat the baseline, whatever the sample size", () => {
    expect(confidenceLabel({ sampleSize: 5000, improvement: 0.3, beatsBaseline: false })).toBe(
      "low",
    );
    expect(confidenceLabel({ sampleSize: 5000, improvement: -0.05, beatsBaseline: true })).toBe(
      "low",
    );
    expect(confidenceLabel({ sampleSize: 5000, improvement: 0, beatsBaseline: true })).toBe("low");
    expect(confidenceLabel({ sampleSize: 5000, improvement: null, beatsBaseline: true })).toBe(
      "low",
    );
  });
});
