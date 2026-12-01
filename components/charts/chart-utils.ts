/**
 * Pure helpers shared by the SVG charts: colours, value formatting, scales and
 * path geometry. No React here.
 */
import { formatCompactNumber, formatNumber, formatPercent } from "@/lib/utils/format";

/**
 * Series colours, in a fixed order that keeps neighbours distinguishable for
 * colour-blind readers (tokens `--chart-1` … `--chart-6` in app/globals.css).
 * Class names are written out so Tailwind can see them.
 */
export const CHART_COLORS = [
  { fill: "fill-chart-1", stroke: "stroke-chart-1", bg: "bg-chart-1", border: "border-chart-1" },
  { fill: "fill-chart-2", stroke: "stroke-chart-2", bg: "bg-chart-2", border: "border-chart-2" },
  { fill: "fill-chart-3", stroke: "stroke-chart-3", bg: "bg-chart-3", border: "border-chart-3" },
  { fill: "fill-chart-4", stroke: "stroke-chart-4", bg: "bg-chart-4", border: "border-chart-4" },
  { fill: "fill-chart-5", stroke: "stroke-chart-5", bg: "bg-chart-5", border: "border-chart-5" },
  { fill: "fill-chart-6", stroke: "stroke-chart-6", bg: "bg-chart-6", border: "border-chart-6" },
] as const;

export type ChartColor = (typeof CHART_COLORS)[number];

/** Colour of series `index`. There are six: fold further series into "Other" before charting. */
export function chartColor(index: number): ChartColor {
  return CHART_COLORS[Math.abs(index) % CHART_COLORS.length] ?? CHART_COLORS[0];
}

/**
 * How values are written. A string, not a function, so a Server Component can
 * pass it to these client components. `percent` expects a ratio (0.05 = 5%).
 */
export type ChartValueFormat = "number" | "compact" | "percent";

export type ChartValue = number | null | undefined;

export function isPresent(value: ChartValue): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Exact value for tooltips and tables. A missing value is "—", never 0. */
export function formatChartValue(value: ChartValue, format: ChartValueFormat = "number"): string {
  if (format === "percent") return formatPercent(value, { maximumFractionDigits: 2 });
  if (format === "compact") return formatCompactNumber(value);
  return formatNumber(value);
}

/** Short value for axis ticks. */
export function formatAxisValue(value: number, format: ChartValueFormat = "number"): string {
  return format === "percent"
    ? formatPercent(value, { maximumFractionDigits: 1 })
    : formatCompactNumber(value);
}

export type LinearScale = {
  /** Top of the axis: a round number at or above the largest value. */
  max: number;
  /** Tick values from 0 to `max`. */
  ticks: number[];
};

/** A zero-based axis with round tick values. */
export function niceScale(largest: number, targetTicks: number = 4): LinearScale {
  if (!(largest > 0) || !Number.isFinite(largest)) return { max: 1, ticks: [0, 1] };
  const rough = largest / Math.max(1, targetTicks);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const normalised = rough / magnitude;
  const step = (normalised <= 1 ? 1 : normalised <= 2 ? 2 : normalised <= 5 ? 5 : 10) * magnitude;
  const count = Math.ceil(largest / step - 1e-9);
  const ticks = Array.from({ length: count + 1 }, (_, index) => Number((index * step).toPrecision(12)));
  return { max: ticks[ticks.length - 1] ?? step, ticks };
}

/** Show every n-th category label so that labels do not collide. */
export function labelStep(count: number, availableWidth: number, minLabelWidth: number = 56): number {
  const fit = Math.max(1, Math.floor(availableWidth / minLabelWidth));
  return Math.max(1, Math.ceil(count / fit));
}

/** Runs of consecutive present values: a missing value breaks the line instead of dropping to 0. */
export function presentRuns<T>(items: ReadonlyArray<T | null | undefined>): Array<Array<{ index: number; item: T }>> {
  const runs: Array<Array<{ index: number; item: T }>> = [];
  let current: Array<{ index: number; item: T }> = [];
  items.forEach((item, index) => {
    if (item === null || item === undefined) {
      if (current.length > 0) runs.push(current);
      current = [];
    } else {
      current.push({ index, item });
    }
  });
  if (current.length > 0) runs.push(current);
  return runs;
}

const round = (value: number) => Math.round(value * 100) / 100;

export function linePath(points: ReadonlyArray<{ x: number; y: number }>): string {
  return points.map((point, index) => `${index === 0 ? "M" : "L"}${round(point.x)} ${round(point.y)}`).join(" ");
}

/** Closed band between an upper and a lower line (the shaded confidence range). */
export function bandPath(
  upper: ReadonlyArray<{ x: number; y: number }>,
  lower: ReadonlyArray<{ x: number; y: number }>,
): string {
  if (upper.length === 0 || lower.length === 0) return "";
  return `${linePath(upper)} ${[...lower]
    .reverse()
    .map((point) => `L${round(point.x)} ${round(point.y)}`)
    .join(" ")} Z`;
}

/** Ring segment from angle `start` to `end` (radians, clockwise from 12 o'clock). */
export function arcPath(
  cx: number,
  cy: number,
  outer: number,
  inner: number,
  start: number,
  end: number,
): string {
  const sweep = end - start;
  if (sweep >= 2 * Math.PI - 1e-6) {
    // A full ring cannot be one arc (start = end); draw it as two halves.
    const half = start + Math.PI;
    return `${arcPath(cx, cy, outer, inner, start, half)} ${arcPath(cx, cy, outer, inner, half, start + 2 * Math.PI - 1e-4)}`;
  }
  const point = (radius: number, angle: number) =>
    `${round(cx + radius * Math.sin(angle))} ${round(cy - radius * Math.cos(angle))}`;
  const large = sweep > Math.PI ? 1 : 0;
  return [
    `M${point(outer, start)}`,
    `A${outer} ${outer} 0 ${large} 1 ${point(outer, end)}`,
    `L${point(inner, end)}`,
    `A${inner} ${inner} 0 ${large} 0 ${point(inner, start)}`,
    "Z",
  ].join(" ");
}
