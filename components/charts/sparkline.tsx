import { cn } from "@/lib/utils/cn";

import {
  chartColor,
  formatChartValue,
  isPresent,
  linePath,
  presentRuns,
  type ChartValue,
  type ChartValueFormat,
} from "./chart-utils";

export type SparklineProps = {
  /** What the line shows, for example "Impressions, last 14 days". Read by screen readers. */
  label: string;
  /** Oldest first. `null` = not reported: a gap in the line, never 0. */
  values: ChartValue[];
  /** One label per value (dates) for the hidden data table. */
  categories?: string[];
  /** Values from this index on are predictions: drawn dashed and announced as "Estimate". */
  estimateFromIndex?: number;
  valueFormat?: ChartValueFormat;
  /** Which chart colour (0–5). Default 0. */
  colorIndex?: number;
  className?: string;
};

const WIDTH = 120;
const HEIGHT = 32;
const PAD = 3;

/**
 * Inline trend for a stat card. It has no axes and no toggle of its own: the
 * card shows the title and the number, and the same data is available to
 * assistive technology as a real table. With no data it renders "—".
 */
export function Sparkline({
  label,
  values,
  categories,
  estimateFromIndex,
  valueFormat = "number",
  colorIndex = 0,
  className,
}: SparklineProps) {
  const present = values.filter(isPresent);
  if (present.length === 0) {
    return (
      <span className={cn("inline-flex h-8 items-center text-sm text-subtle", className)}>
        <span aria-hidden="true">{formatChartValue(null)}</span>
        <span className="sr-only">{label}: no data</span>
      </span>
    );
  }

  const lowest = Math.min(...present);
  const highest = Math.max(...present);
  const xAt = (index: number) =>
    values.length <= 1 ? WIDTH / 2 : PAD + (index * (WIDTH - 2 * PAD)) / (values.length - 1);
  const yAt = (value: number) =>
    highest === lowest
      ? HEIGHT / 2
      : HEIGHT - PAD - ((value - lowest) / (highest - lowest)) * (HEIGHT - 2 * PAD);

  const split = estimateFromIndex ?? values.length;
  const color = chartColor(colorIndex);
  const cleaned = values.map((value) => (isPresent(value) ? value : null));
  // The estimated part starts at the last measured point so the two lines join.
  const measured = cleaned.map((value, index) => (index < split ? value : null));
  const estimated = cleaned.map((value, index) => (index >= split - 1 ? value : null));
  const lastIndex = cleaned.findLastIndex((value) => value !== null);
  const last = cleaned[lastIndex];
  const hasEstimate = cleaned.some((value, index) => value !== null && index >= split);

  const draw = (series: Array<number | null>, dashed: boolean) =>
    presentRuns(series).map((run) =>
      run.length === 1 && !dashed ? (
        <circle
          key={`dot-${run[0]?.index}`}
          cx={xAt(run[0]?.index ?? 0)}
          cy={yAt(run[0]?.item ?? 0)}
          r={1.5}
          className={color.fill}
        />
      ) : (
        <path
          key={`${dashed ? "estimate" : "line"}-${run[0]?.index}`}
          d={linePath(run.map(({ index, item }) => ({ x: xAt(index), y: yAt(item) })))}
          fill="none"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={dashed ? "3 3" : undefined}
          data-chart-estimate={dashed ? "" : undefined}
          className={color.stroke}
        />
      ),
    );

  return (
    <div className={cn("inline-block", className)}>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`${label}. Latest: ${formatChartValue(last, valueFormat)}${
          hasEstimate ? " (Estimate)" : ""
        }. Lowest ${formatChartValue(lowest, valueFormat)}, highest ${formatChartValue(highest, valueFormat)}.`}
        className="block h-8 w-30"
      >
        {draw(measured, false)}
        {hasEstimate ? draw(estimated, true) : null}
        {isPresent(last) ? (
          <circle
            cx={xAt(lastIndex)}
            cy={yAt(last)}
            r={2.5}
            strokeWidth={1.5}
            className={hasEstimate ? cn("fill-surface", color.stroke) : cn("stroke-surface", color.fill)}
          />
        ) : null}
      </svg>
      <table className="sr-only">
        <caption>{label}</caption>
        <thead>
          <tr>
            <th scope="col">Point</th>
            <th scope="col">Value</th>
          </tr>
        </thead>
        <tbody>
          {values.map((value, index) => (
            <tr key={index}>
              <th scope="row">{categories?.[index] ?? index + 1}</th>
              <td>
                {formatChartValue(value, valueFormat)}
                {isPresent(value) && index >= split ? " (Estimate)" : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
