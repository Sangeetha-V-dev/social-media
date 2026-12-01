"use client";

import { formatPercent, MISSING_VALUE } from "@/lib/utils/format";
import { cn } from "@/lib/utils/cn";

import { ChartFrame, type ChartBaseProps, type ChartTableData } from "./chart-frame";
import {
  arcPath,
  chartColor,
  formatChartValue,
  isPresent,
  type ChartValue,
  type ChartValueFormat,
} from "./chart-utils";
import { useChartMarks } from "./use-chart-marks";

export type DonutChartDatum = {
  label: string;
  /** `null` = not reported: listed with "—" and left out of the ring, never counted as 0. */
  value: ChartValue;
};

export type DonutChartProps = ChartBaseProps & {
  /** What the slices are, for example "Platform". Header of the first table column. */
  categoryLabel: string;
  /** What is measured, for example "Impressions". Shown under the total. */
  valueLabel: string;
  /** At most six slices; fold smaller ones into "Other" first. */
  data: DonutChartDatum[];
  valueFormat?: ChartValueFormat;
};

const SIZE = 180;
const OUTER = 86;
const INNER = 54;

/** Share of a total, for example impressions by platform. */
export function DonutChart({
  categoryLabel,
  valueLabel,
  data,
  valueFormat = "number",
  ...frame
}: DonutChartProps) {
  const slices = data.flatMap((datum, index) =>
    isPresent(datum.value) && datum.value > 0 ? [{ label: datum.label, value: datum.value, index }] : [],
  );
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const { active, getMarkProps } = useChartMarks(slices.length);

  const share = (value: ChartValue) =>
    isPresent(value) && total > 0 ? formatPercent(value / total) : MISSING_VALUE;
  const sliceLabel = (slice: { label: string; value: number }) =>
    `${slice.label}: ${formatChartValue(slice.value, valueFormat)} (${share(slice.value)} of ${valueLabel.toLowerCase()})`;

  const angles = slices.reduce<Array<{ start: number; end: number }>>((list, slice) => {
    const start = list[list.length - 1]?.end ?? 0;
    return [...list, { start, end: start + (slice.value / total) * 2 * Math.PI }];
  }, []);
  const activeSlice = active === null ? null : slices[active];

  const table: ChartTableData = {
    columns: [categoryLabel, valueLabel, "Share"],
    rows: data.map((datum) => ({
      label: datum.label,
      cells: [formatChartValue(datum.value, valueFormat), share(datum.value)],
    })),
  };

  return (
    <ChartFrame
      {...frame}
      empty={slices.length === 0}
      table={table}
      readout={activeSlice ? sliceLabel(activeSlice) : null}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-4">
        <svg
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          role="group"
          aria-label={`${frame.title}. ${valueLabel} by ${categoryLabel}.`}
          className="block size-44 shrink-0"
        >
          {slices.map((slice, sliceIndex) => {
            const angle = angles[sliceIndex];
            if (!angle) return null;
            const isActive = active === sliceIndex;
            return (
              <g
                key={`${slice.label}-${slice.index}`}
                role="img"
                aria-label={sliceLabel(slice)}
                className="outline-hidden"
                {...getMarkProps(sliceIndex)}
              >
                <path
                  d={arcPath(SIZE / 2, SIZE / 2, OUTER, INNER, angle.start, angle.end)}
                  strokeWidth={2}
                  className={cn(
                    "motion-safe:transition-opacity motion-safe:duration-150",
                    chartColor(slice.index).fill,
                    isActive ? "stroke-ring" : "stroke-surface",
                    active !== null && !isActive && "opacity-60",
                  )}
                />
              </g>
            );
          })}
          <g aria-hidden="true" textAnchor="middle">
            <text x={SIZE / 2} y={SIZE / 2 - 2} className="fill-text text-lg font-semibold tabular-nums">
              {formatChartValue(total, valueFormat === "number" ? "compact" : valueFormat)}
            </text>
            <text x={SIZE / 2} y={SIZE / 2 + 16} className="fill-muted text-xs">
              {valueLabel}
            </text>
          </g>
        </svg>

        {/* The legend carries the names and exact values, so colour is never the only signal. */}
        <ul className="flex min-w-40 flex-1 flex-col gap-1.5 text-sm">
          {data.map((datum, index) => (
            <li key={`${datum.label}-${index}`} className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className={cn(
                  "size-2.5 shrink-0 rounded-xs",
                  isPresent(datum.value) ? chartColor(index).bg : "border border-dashed border-border-strong",
                )}
              />
              <span className="min-w-0 flex-1 truncate text-text">{datum.label}</span>
              <span className="tabular-nums text-text">{formatChartValue(datum.value, valueFormat)}</span>
              <span className="w-14 text-right tabular-nums text-muted">{share(datum.value)}</span>
            </li>
          ))}
        </ul>
      </div>
    </ChartFrame>
  );
}
