/**
 * Best posting time: a 7 × 24 grid (weekday × hour in the workspace time zone)
 * of the typical engagement rate, using the same shrunk estimate as the model.
 * A cell with fewer than 3 posts is "no data" (`estimate: null`), never zero.
 */
import { fromLogScale, median, shrink, toLogScale } from "./stats";
import {
  BEST_TIME_MIN_POSTS,
  SHRINKAGE_K,
  WEEKDAYS,
  type BestTimeCell,
  type BestTimeGrid,
  type PostFeatures,
} from "./types";

export type BestTimeSample = { features: Pick<PostFeatures, "weekday" | "hour">; value: number };

export type BestTimeOptions = {
  /** Shrinkage constant. Default 10. */
  k?: number;
  /** Minimum posts for a cell to get an estimate. Default 3. */
  minPosts?: number;
};

/** Index of a cell in `BestTimeGrid.cells`: Monday 00:00 is 0, Sunday 23:00 is 167. */
export function bestTimeCellIndex(weekday: PostFeatures["weekday"], hour: number): number {
  return WEEKDAYS.indexOf(weekday) * 24 + hour;
}

/**
 * Builds the grid from posts that have an engagement rate.
 * Returns `null` when there are no posts at all (nothing to show).
 */
export function buildBestTimeGrid(
  samples: readonly BestTimeSample[],
  options: BestTimeOptions = {},
): BestTimeGrid | null {
  const k = options.k ?? SHRINKAGE_K;
  const minPosts = options.minPosts ?? BEST_TIME_MIN_POSTS;

  const logs = samples.map((sample) => toLogScale(sample.value));
  const baseline = median(logs);
  if (baseline === null) return null;

  const groups = new Map<number, number[]>();
  samples.forEach((sample, index) => {
    const log = logs[index];
    const hour = sample.features.hour;
    if (log === undefined || !Number.isInteger(hour) || hour < 0 || hour > 23) return;
    const key = bestTimeCellIndex(sample.features.weekday, hour);
    const group = groups.get(key);
    if (group) group.push(log);
    else groups.set(key, [log]);
  });

  const cells: BestTimeCell[] = [];
  for (const weekday of WEEKDAYS) {
    for (let hour = 0; hour < 24; hour += 1) {
      const group = groups.get(bestTimeCellIndex(weekday, hour)) ?? [];
      const cellCentre = median(group);
      const estimate =
        cellCentre === null || group.length < minPosts
          ? null
          : fromLogScale(baseline + shrink(cellCentre - baseline, group.length, k));
      cells.push({ weekday, hour, n: group.length, estimate });
    }
  }

  return { n: samples.length, baseline: fromLogScale(baseline), min_posts: minPosts, cells };
}

/** Cells that have data, best first (ties: more posts first). Cells without data are left out. */
export function rankBestTimes(
  grid: BestTimeGrid,
  limit: number = 5,
): Array<BestTimeCell & { estimate: number }> {
  const withData: Array<BestTimeCell & { estimate: number }> = [];
  for (const cell of grid.cells) {
    if (cell.estimate !== null) withData.push({ ...cell, estimate: cell.estimate });
  }
  withData.sort((a, b) => b.estimate - a.estimate || b.n - a.n);
  return withData.slice(0, Math.max(0, limit));
}
