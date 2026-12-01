// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  CHART_COLORS,
  arcPath,
  bandPath,
  chartColor,
  formatAxisValue,
  formatChartValue,
  isPresent,
  labelStep,
  linePath,
  niceScale,
  presentRuns,
} from "./chart-utils";

describe("chart utils", () => {
  it("formats exact values and shows a missing value as an em dash, never 0", () => {
    expect(formatChartValue(12345)).toBe("12,345");
    expect(formatChartValue(12345, "compact")).toBe("12.3K");
    expect(formatChartValue(0.0456, "percent")).toBe("4.56%");
    expect(formatChartValue(0)).toBe("0");
    expect(formatChartValue(null)).toBe("—");
    expect(formatChartValue(undefined, "percent")).toBe("—");
    expect(formatChartValue(Number.NaN)).toBe("—");
    expect(formatAxisValue(1500)).toBe("1.5K");
    expect(formatAxisValue(0.05, "percent")).toBe("5%");
  });

  it("tells present values from missing ones", () => {
    expect(isPresent(0)).toBe(true);
    expect(isPresent(null)).toBe(false);
    expect(isPresent(undefined)).toBe(false);
    expect(isPresent(Number.POSITIVE_INFINITY)).toBe(false);
  });

  it("builds a zero-based axis with round ticks that covers the largest value", () => {
    expect(niceScale(87)).toEqual({ max: 100, ticks: [0, 50, 100] });
    expect(niceScale(7)).toEqual({ max: 8, ticks: [0, 2, 4, 6, 8] });
    expect(niceScale(1000).max).toBe(1000);
    expect(niceScale(0.043).max).toBeGreaterThanOrEqual(0.043);
    expect(niceScale(0.043).ticks[0]).toBe(0);
    expect(niceScale(0)).toEqual({ max: 1, ticks: [0, 1] });
    expect(niceScale(Number.NaN)).toEqual({ max: 1, ticks: [0, 1] });
  });

  it("thins category labels to fit the width", () => {
    expect(labelStep(7, 560)).toBe(1);
    expect(labelStep(30, 280)).toBe(6);
    expect(labelStep(0, 280)).toBe(1);
  });

  it("splits a series into runs at missing values", () => {
    const runs = presentRuns([1, 2, null, 4, undefined, null, 7]);
    expect(runs.map((run) => run.map((entry) => entry.index))).toEqual([[0, 1], [3], [6]]);
    expect(presentRuns([null, null])).toEqual([]);
  });

  it("builds line, band and arc paths", () => {
    expect(linePath([{ x: 0, y: 10 }, { x: 5, y: 0 }])).toBe("M0 10 L5 0");
    expect(bandPath([{ x: 0, y: 1 }, { x: 5, y: 2 }], [{ x: 0, y: 8 }, { x: 5, y: 9 }])).toBe(
      "M0 1 L5 2 L5 9 L0 8 Z",
    );
    expect(bandPath([], [])).toBe("");
    const quarter = arcPath(50, 50, 40, 20, 0, Math.PI / 2);
    expect(quarter.startsWith("M50 10")).toBe(true);
    expect(quarter).toContain("A40 40 0 0 1 90 50");
    // A full ring is drawn as two arcs and contains no NaN.
    const full = arcPath(50, 50, 40, 20, 0, 2 * Math.PI);
    expect(full.match(/M/g)).toHaveLength(2);
    expect(full).not.toContain("NaN");
  });

  it("has six token-based colours", () => {
    expect(CHART_COLORS).toHaveLength(6);
    expect(chartColor(0).fill).toBe("fill-chart-1");
    expect(chartColor(5).stroke).toBe("stroke-chart-6");
    expect(chartColor(6).fill).toBe("fill-chart-1");
  });
});
