import { describe, expect, it } from "vitest";

import { computeEngagementRate } from "./engagement-rate";

const none = { likes: null, comments: null, shares: null, saves: null, impressions: null, views: null };

describe("computeEngagementRate", () => {
  it("divides the four interaction counts by impressions", () => {
    const result = computeEngagementRate({ likes: 30, comments: 10, shares: 6, saves: 4, impressions: 1000, views: 5000 });
    expect(result).toEqual({
      rate: 0.05,
      formula: "(likes + comments_count + shares + saves) / impressions",
      denominator: "impressions",
    });
  });

  it("uses views where the platform does not report impressions", () => {
    const result = computeEngagementRate({ ...none, likes: 20, comments: 5, views: 500 });
    expect(result.rate).toBe(0.05);
    expect(result.denominator).toBe("views");
    expect(result.formula).toBe("(likes + comments_count) / views");
  });

  it("leaves an unreported interaction out of the sum and of the stored formula", () => {
    const result = computeEngagementRate({ ...none, likes: 10, shares: 0, impressions: 200 });
    expect(result.rate).toBe(0.05);
    expect(result.formula).toBe("(likes + shares) / impressions");
  });

  it("gives null, not 0 or infinity, for a denominator of zero", () => {
    expect(computeEngagementRate({ ...none, likes: 3, impressions: 0 }).rate).toBeNull();
    // Reported impressions of 0 are not replaced by views.
    expect(computeEngagementRate({ ...none, likes: 3, impressions: 0, views: 100 }).rate).toBeNull();
    expect(computeEngagementRate({ ...none, likes: 3, views: 0 }).rate).toBeNull();
  });

  it("gives null when no denominator was reported", () => {
    expect(computeEngagementRate({ ...none, likes: 3, comments: 1 })).toEqual({
      rate: null,
      formula: null,
      denominator: null,
    });
    expect(computeEngagementRate({ likes: 3, comments: 1, shares: 0, saves: 0, impressions: undefined, views: undefined }).rate).toBeNull();
  });

  it("gives null when no interaction count was reported", () => {
    expect(computeEngagementRate({ ...none, impressions: 1000 }).rate).toBeNull();
  });

  it("gives a real 0 when interactions were reported as zero", () => {
    expect(computeEngagementRate({ ...none, likes: 0, comments: 0, impressions: 1000 }).rate).toBe(0);
  });

  it("rounds to five decimals like the database column", () => {
    expect(computeEngagementRate({ ...none, likes: 1, impressions: 3 }).rate).toBe(0.33333);
  });

  it("ignores values that are not real counts", () => {
    expect(computeEngagementRate({ ...none, likes: Number.NaN, comments: 5, impressions: 100 }).rate).toBe(0.05);
    expect(computeEngagementRate({ ...none, likes: 5, impressions: -1 }).rate).toBeNull();
    expect(computeEngagementRate({ ...none, likes: 5, impressions: Number.POSITIVE_INFINITY }).rate).toBeNull();
  });

  it("does not store a rate the column cannot hold", () => {
    expect(computeEngagementRate({ ...none, likes: 5000, impressions: 1 }).rate).toBeNull();
  });
});
