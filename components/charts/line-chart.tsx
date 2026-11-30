"use client";

import { cn } from "@/lib/utils/cn";

import { ChartAxes, plotArea, yPosition } from "./chart-axes";
import { ChartFrame, ChartLegend, type ChartBaseProps, type ChartTableData } from "./chart-frame";
import {
  bandPath,
  chartColor,
  formatChartValue,
  isPresent,
  labelStep,
  linePath,
  niceScale,
  presentRuns,
  type ChartValue,
  type ChartValueFormat,
} from "./chart-utils";
import { useChartMarks, useChartWidth } from "./use-chart-marks";

export type LineChartSeries = {
  id: string;
  label: string;
  /** One value per category. `null` = not reported: drawn as a gap, never as 0. */
  values: ChartValue[];
  /** Predicted values: dashed line, hollow points, labelled "Estimate". */
  estimate?: boolean;
  /** Confidence range per category, shaded behind an estimate. */
  range?: Array<{ low: number; high: number } | null | undefined>;
};

export type LineChartProps = ChartBaseProps & {
  /** Axis labels, always visible. */
  xLabel: string;
  yLabel: string;
  /** X-axis categories in order, for example dates. */
  categories: string[];
  /** At most six series. */
  series: LineChartSeries[];
  valueFormat?: ChartValueFormat;
  /** Height of the drawing in CSS pixels. Default 260. */
  height?: number;
};

const ESTIMATE = "Estimate";

function seriesName(series: LineChartSeries): string {
  return series.estimate ? `${series.label} (${ESTIMATE})` : series.label;
}

/** Trends over time. Real data is a solid line; estimates are dashed with a shaded range. */
export function LineChart({
  xLabel,
  yLabel,
  categories,
  series,
  valueFormat = "number",
  height = 260,
  ...frame
}: LineChartProps) {
  const [containerRef, width] = useChartWidth<HTMLDivElement>();

  const marks = series.flatMap((item, seriesIndex) =>
    categories.flatMap((category, index) => {
      const value = item.values[index];
      if (!isPresent(value)) return [];
      const range = item.range?.[index];
      const rangeText = range
        ? `, range ${formatChartValue(range.low, valueFormat)} to ${formatChartValue(range.high, valueFormat)}`
        : "";
      return [
        {
          seriesIndex,
          index,
          value,
          label: `${category}, ${seriesName(item)}: ${formatChartValue(value, valueFormat)}${rangeText}`,
        },
      ];
    }),
  );
  const { active, getMarkProps } = useChartMarks(marks.length);

  const largest = Math.max(
    0,
    ...marks.map((mark) => mark.value),
    ...series.flatMap((item) => (item.range ?? []).map((range) => range?.high ?? 0)),
  );
  const scale = niceScale(largest);
  const area = plotArea(width, height);
  const inset = 8;
  const xAt = (index: number) =>
    categories.length <= 1
      ? area.left + area.width / 2
      : area.left + inset + (index * (area.width - 2 * inset)) / (categories.length - 1);
  const yAt = (value: number) => yPosition(value, area, scale);
  const step = labelStep(categories.length, area.width);
  const showAllPoints = categories.length <= 40;

  const table: ChartTableData = {
    columns: [
      xLabel,
      ...series.flatMap((item) =>
        item.range ? [seriesName(item), `${item.label} range`] : [seriesName(item)],
      ),
    ],
    rows: categories.map((category, index) => ({
      label: category,
      cells: series.flatMap((item) => {
        const value = formatChartValue(item.values[index], valueFormat);
        if (!item.range) return [value];
        const range = item.range[index];
        return [
          value,
          range
            ? `${formatChartValue(range.low, valueFormat)} – ${formatChartValue(range.high, valueFormat)}`
            : formatChartValue(null),
        ];
      }),
    })),
  };

  const showLegend = series.length > 1 || series.some((item) => item.estimate);

  return (
    <ChartFrame
      {...frame}
      empty={marks.length === 0}
      table={table}
      readout={active === null ? null : (marks[active]?.label ?? null)}
      legend={
        showLegend ? (
          <ChartLegend
            items={series.map((item, index) => ({
              label: item.label,
              colorIndex: index,
              estimate: item.estimate,
            }))}
          />
        ) : null
      }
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
              index % step === 0 ? [{ x: xAt(index), text: category }] : [],
            )}
          />

          {series.map((item, seriesIndex) => {
            const color = chartColor(seriesIndex);
            return (
              <g key={item.id} aria-hidden="true">
                {item.range
                  ? presentRuns(item.range).map((run) => (
                      <path
                        key={`range-${run[0]?.index}`}
                        d={bandPath(
                          run.map(({ index, item: range }) => ({ x: xAt(index), y: yAt(range.high) })),
                          run.map(({ index, item: range }) => ({ x: xAt(index), y: yAt(range.low) })),
                        )}
                        className={color.fill}
                        fillOpacity={0.15}
                      />
                    ))
                  : null}
                {presentRuns(item.values.slice(0, categories.length).map((value) => (isPresent(value) ? value : null))).map(
                  (run) => (
                    <path
                      key={`line-${run[0]?.index}`}
                      d={linePath(run.map(({ index, item: value }) => ({ x: xAt(index), y: yAt(value) })))}
                      fill="none"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={item.estimate ? "6 4" : undefined}
                      className={color.stroke}
                    />
                  ),
                )}
              </g>
            );
          })}

          {marks.map((mark, markIndex) => {
            const color = chartColor(mark.seriesIndex);
            const item = series[mark.seriesIndex];
            const isActive = active === markIndex;
            const neighbours =
              isPresent(item?.values[mark.index - 1]) || isPresent(item?.values[mark.index + 1]);
            const x = xAt(mark.index);
            const y = yAt(mark.value);
            return (
              <g
                key={`${mark.seriesIndex}-${mark.index}`}
                role="img"
                aria-label={mark.label}
                className="outline-hidden"
                {...getMarkProps(markIndex)}
              >
                {/* Hit target larger than the visible point. */}
                <circle cx={x} cy={y} r={10} fill="transparent" />
                {showAllPoints || isActive || !neighbours ? (
                  <circle
                    cx={x}
                    cy={y}
                    r={isActive ? 5 : 3}
                    strokeWidth={2}
                    className={cn(
                      "motion-safe:transition-[r] motion-safe:duration-150",
                      item?.estimate ? cn("fill-surface", color.stroke) : cn("stroke-surface", color.fill),
                    )}
                  />
                ) : null}
                {isActive ? (
                  <circle cx={x} cy={y} r={8} fill="none" strokeWidth={2} className="stroke-ring" />
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>
    </ChartFrame>
  );
}
