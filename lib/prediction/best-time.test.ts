// @vitest-environment node
import { describe, expect, it } from "vitest";

import { bestTimeCellIndex, buildBestTimeGrid, rankBestTimes, type BestTimeSample } from "./best-time";
import { bestTimeGridSchema, type Weekday } from "./types";

function samples(weekday: Weekday, hour: number, values: number[]): BestTimeSample[] {
  return values.map((value) => ({ features: { weekday, hour }, value }));
}

describe("buildBestTimeGrid", () => {
  const data = [
    // Baseline cells around 2%.
    ...samples("mon", 9, Array.from({ length: 20 }, () => 0.02)),
    // A strong cell with plenty of posts.
    ...samples("tue", 19, [0.08, 0.08, 0.08, 0.08, 0.08, 0.08, 0.08, 0.08, 0.08, 0.08]),
    // A strong cell with exactly the minimum of 3 posts.
    ...samples("fri", 7, [0.08, 0.08, 0.08]),
    // Only 2 posts: no data, however good they look.
    ...samples("sat", 22, [0.5, 0.5]),
  ];
  const grid = buildBestTimeGrid(data);

  it("returns a full 7 × 24 grid that matches the stored schema", () => {
    expect(grid).not.toBeNull();
    expect(grid?.cells).toHaveLength(168);
    expect(grid?.cells[0]).toMatchObject({ weekday: "mon", hour: 0 });
    expect(grid?.cells[167]).toMatchObject({ weekday: "sun", hour: 23 });
    expect(bestTimeGridSchema.safeParse(grid).success).toBe(true);
  });

  it("marks cells with fewer than 3 posts as no data, not zero", () => {
    const empty = grid?.cells[bestTimeCellIndex("wed", 3)];
    expect(empty).toEqual({ weekday: "wed", hour: 3, n: 0, estimate: null });
    const twoPosts = grid?.cells[bestTimeCellIndex("sat", 22)];
    expect(twoPosts).toEqual({ weekday: "sat", hour: 22, n: 2, estimate: null });
    const threePosts = grid?.cells[bestTimeCellIndex("fri", 7)];
    expect(threePosts?.n).toBe(3);
    expect(threePosts?.estimate).not.toBeNull();
  });

  it("shrinks a small cell toward the account baseline more than a large one", () => {
    const large = grid?.cells[bestTimeCellIndex("tue", 19)]?.estimate ?? 0;
    const small = grid?.cells[bestTimeCellIndex("fri", 7)]?.estimate ?? 0;
    const baseline = grid?.baseline ?? 0;
    // Both saw the same raw rate (8%), but 3 posts move the estimate less than 10 posts.
    expect(large).toBeLessThan(0.08);
    expect(small).toBeLessThan(large);
    expect(small).toBeGreaterThan(baseline);
  });

  it("ranks cells with data best first and leaves out cells without data", () => {
    if (!grid) throw new Error("grid missing");
    const ranked = rankBestTimes(grid, 10);
    expect(ranked.map((cell) => `${cell.weekday}-${cell.hour}`)).toEqual([
      "tue-19",
      "fri-7",
      "mon-9",
    ]);
    expect(rankBestTimes(grid, 1)).toHaveLength(1);
  });

  it("returns null when there are no posts", () => {
    expect(buildBestTimeGrid([])).toBeNull();
  });
});
