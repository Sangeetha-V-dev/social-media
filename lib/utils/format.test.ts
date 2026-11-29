import { describe, expect, it } from "vitest";

import {
  MISSING_VALUE,
  formatCompactNumber,
  formatMetric,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  isMissing,
} from "./format";

describe("missing values", () => {
  it.each([null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "%s is shown as an em dash by every formatter, never as 0",
    (value) => {
      expect(isMissing(value)).toBe(true);
      expect(formatNumber(value)).toBe("—");
      expect(formatCompactNumber(value)).toBe("—");
      expect(formatPercent(value)).toBe("—");
      expect(formatMetric(value, String)).toBe("—");
    },
  );

  it("a real zero is shown as zero", () => {
    expect(isMissing(0)).toBe(false);
    expect(formatNumber(0)).toBe("0");
    expect(formatCompactNumber(0)).toBe("0");
    expect(formatPercent(0)).toBe("0%");
    expect(MISSING_VALUE).toBe("—");
  });
});

describe("numbers", () => {
  it.each([
    [950, "950"],
    [1000, "1K"],
    [12_400, "12.4K"],
    [12_449, "12.4K"],
    [999_949, "999.9K"],
    [3_200_000, "3.2M"],
    [1_500_000_000, "1.5B"],
    [-12_400, "-12.4K"],
  ])("formatCompactNumber(%d) -> %s", (value, expected) => {
    expect(formatCompactNumber(value)).toBe(expected);
  });

  it("formatNumber groups digits", () => {
    expect(formatNumber(1_234_567)).toBe("1,234,567");
    expect(formatNumber(1_234_567, "de-DE")).toBe("1.234.567");
  });

  it("formatPercent takes a ratio", () => {
    expect(formatPercent(0.1234)).toBe("12.3%");
    expect(formatPercent(1)).toBe("100%");
    expect(formatPercent(0.5, { maximumFractionDigits: 0 })).toBe("50%");
    expect(formatPercent(0.0567, { maximumFractionDigits: 2 })).toBe("5.67%");
    expect(formatPercent(0.25, { signed: true })).toBe("+25%");
    expect(formatPercent(-0.1, { signed: true })).toBe("-10%");
    expect(formatPercent(0, { signed: true })).toBe("0%");
  });
});

describe("formatRelativeTime", () => {
  const now = new Date("2025-06-15T12:00:00.000Z");
  const at = (offsetSeconds: number) => new Date(now.getTime() + offsetSeconds * 1000);

  it.each([
    [0, "now"],
    [-5, "now"],
    [-30, "30 seconds ago"],
    [-5 * 60, "5 minutes ago"],
    [-3 * 3600, "3 hours ago"],
    [-24 * 3600, "yesterday"],
    [-3 * 24 * 3600, "3 days ago"],
    [-14 * 24 * 3600, "2 weeks ago"],
    [-60 * 24 * 3600, "2 months ago"],
    [-800 * 24 * 3600, "2 years ago"],
    [2 * 3600, "in 2 hours"],
    [24 * 3600, "tomorrow"],
  ])("%d seconds -> %s", (offset, expected) => {
    expect(formatRelativeTime(at(offset), now)).toBe(expected);
  });

  it("accepts ISO strings and timestamps", () => {
    expect(formatRelativeTime("2025-06-15T11:00:00.000Z", now)).toBe("1 hour ago");
    expect(formatRelativeTime(now.getTime() - 120_000, now)).toBe("2 minutes ago");
  });

  it("shows an em dash for a missing or invalid date", () => {
    expect(formatRelativeTime(null, now)).toBe("—");
    expect(formatRelativeTime(undefined, now)).toBe("—");
    expect(formatRelativeTime("not a date", now)).toBe("—");
  });
});
