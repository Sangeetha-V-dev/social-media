"use client";

import { MISSING_VALUE } from "@/lib/utils/format";
import { cn } from "@/lib/utils/cn";

import { ChartAxes, plotArea, yPosition } from "./chart-axes";
import { ChartFrame, ChartLegend, type ChartBaseProps, type ChartTableData } from "./chart-frame";
import {
  chartColor,
  formatChartValue,
  isPresent,
  labelStep,
  niceScale,
  type ChartValue,
  type ChartValueFormat,
} from "./chart-utils";
import { useChartMarks, useChartWidth } from "./use-chart-marks";

export type StackedBarSeries = {
  id: string;
  label: string;
  /** One value per category. `null` = not reported: no segment, "—" in the table. */
  values: ChartValue[];
};

export type StackedBarChartProps = ChartBaseProps & {
  /** Axis labels, always visible. */
  xLabel: string;
  yLabel: string;
  categories: string[];
  /** At most six series, stacked bottom to top in this order. */
  series: StackedBarSeries[];
  valueFormat?: ChartValueFormat;
  /** Height of the drawing in CSS pixels. Default 260. */
  height?: number;
};

const SEGMENT_GAP = 2;

/** Parts of a whole per category, for example likes, comments and shares per day. */
export function StackedBarChart({
  xLabel,
  yLabel,
  categories,
  series,
  valueFormat = "number",
  height = 260,
  ...frame
}: StackedBarChartProps) {
  const [containerRef, width] = useChartWidth<HTMLDivElement>();

  // One mark per reported segment, category by category, bottom to top.
  const marks = categories.flatMap((category, categoryIndex) => {
    let stackedBelow = 0;
    return series.flatMap((item, seriesIndex) => {
      const value = item.values[categoryIndex];
      if (!isPresent(value)) return [];
      const from = stackedBelow;
      stackedBelow += Math.max(0, value);
      return [
        {
          categoryIndex,
          seriesIndex,
          from,
          to: stackedBelow,
          label: `${category}, ${item.label}: ${formatChartValue(value, valueFormat)}`,
        },
      ];
    });
  });
  const { active, getMarkProps } = useChartMarks(marks.length);

  const totals = categories.map((_, categoryIndex) => {
    const present = series.map((item) => item.values[categoryIndex]).filter(isPresent);
    return present.length === 0 ? null : present.reduce((total, value) => total + Math.max(0, value), 0);
  });
  const scale = niceScale(Math.max(0, ...totals.map((total) => total ?? 0)));
  const area = plotArea(width, height);
  const band = area.width / Math.max(1, categories.length);
  const barWidth = Math.max(2, Math.min(48, band - 2, band * 0.7));
  const baseline = area.top + area.height;
  const step = labelStep(categories.length, area.width);

  const table: ChartTableData = {
    columns: [xLabel, ...series.map((item) => item.label), "Total"],
    rows: categories.map((category, categoryIndex) => ({
      label: category,
      cells: [
        ...series.map((item) => formatChartValue(item.values[categoryIndex], valueFormat)),
        formatChartValue(totals[categoryIndex], valueFormat),
      ],
    })),
  };

  return (
    <ChartFrame
      {...frame}
      empty={marks.length === 0}
      table={table}
      readout={active === null ? null : (marks[active]?.label ?? null)}
      legend={<ChartLegend items={series.map((item, index) => ({ label: item.label, colorIndex: index }))} />}
    >
      <div ref={containerRef} className="min-w-0">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="group"
          aria-label={`${frame.title}. ${yLabel} by ${xLabel}.`}
          className="block h-auto w-full overflow-visible"
        >
          <ChartAxes
            area={area}
            scale={scale}
            valueFormat={valueFormat}
            xLabel={xLabel}
            yLabel={yLabel}
            xTicks={categories.flatMap((category, index) =>
              index % step === 0 ? [{ x: area.left + band * (index + 0.5), text: category }] : [],
            )}
          />
          {totals.map((total, categoryIndex) =>
            total === null ? (
              <text
                key={`missing-${categoryIndex}`}
                x={area.left + band * (categoryIndex + 0.5)}
                y={baseline - 6}
                textAnchor="middle"
                aria-hidden="true"
                className="fill-subtle text-xs"
              >
                {MISSING_VALUE}
              </text>
            ) : null,
          )}
          {marks.map((mark, markIndex) => {
            const x = area.left + band * (mark.categoryIndex + 0.5) - barWidth / 2;
            const top = yPosition(mark.to, area, scale);
            const bottom = yPosition(mark.from, area, scale);
            const fullHeight = bottom - top;
            // A surface-coloured gap separates segments; tiny segments keep their full height.
            const gap = mark.from > 0 && fullHeight > SEGMENT_GAP * 2 ? SEGMENT_GAP : 0;
            const isActive = active === markIndex;
            return (
              <g
                key={`${mark.categoryIndex}-${mark.seriesIndex}`}
                role="img"
                aria-label={mark.label}
                className="outline-hidden"
                {...getMarkProps(markIndex)}
              >
                <rect
                  data-chart-segment=""
                  x={x}
                  y={top}
                  width={barWidth}
                  height={Math.max(1, fullHeight - gap)}
                  rx={1}
                  className={cn(
                    "motion-safe:transition-opacity motion-safe:duration-150",
                    chartColor(mark.seriesIndex).fill,
                    active !== null && !isActive && "opacity-60",
                  )}
                />
                {isActive ? (
                  <rect
                    x={x - 2}
                    y={top - 2}
                    width={barWidth + 4}
                    height={Math.max(1, fullHeight - gap) + 4}
                    rx={3}
                    fill="none"
                    strokeWidth={2}
                    className="stroke-ring"
                  />
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>
    </ChartFrame>
  );
}
