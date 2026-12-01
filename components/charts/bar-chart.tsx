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

export type BarChartDatum = {
  label: string;
  /** `null` = not reported: no bar and a "—", never a bar of height 0. */
  value: ChartValue;
  /** Predicted value: dashed outline, light fill, labelled "Estimate". */
  estimate?: boolean;
  /** Confidence range of an estimate, shaded. */
  range?: { low: number; high: number } | null;
};

export type BarChartProps = ChartBaseProps & {
  /** Axis labels, always visible. */
  xLabel: string;
  yLabel: string;
  data: BarChartDatum[];
  valueFormat?: ChartValueFormat;
  /** Which chart colour (0–5) the bars use. Default 0. */
  colorIndex?: number;
  /** Height of the drawing in CSS pixels. Default 260. */
  height?: number;
};

const NO_DATA = "no data";

/** Comparison of one measure across categories (platform, weekday, post type). */
export function BarChart({
  xLabel,
  yLabel,
  data,
  valueFormat = "number",
  colorIndex = 0,
  height = 260,
  ...frame
}: BarChartProps) {
  const [containerRef, width] = useChartWidth<HTMLDivElement>();
  const { active, getMarkProps } = useChartMarks(data.length);

  const labels = data.map((datum) => {
    if (!isPresent(datum.value)) return `${datum.label}: ${NO_DATA}`;
    const estimate = datum.estimate ? " (Estimate)" : "";
    const range = datum.range
      ? `, range ${formatChartValue(datum.range.low, valueFormat)} to ${formatChartValue(datum.range.high, valueFormat)}`
      : "";
    return `${datum.label}${estimate}: ${formatChartValue(datum.value, valueFormat)}${range}`;
  });

  const hasEstimate = data.some((datum) => datum.estimate);
  const hasRange = data.some((datum) => datum.range);
  const scale = niceScale(
    Math.max(0, ...data.map((datum) => Math.max(isPresent(datum.value) ? datum.value : 0, datum.range?.high ?? 0))),
  );
  const area = plotArea(width, height);
  const band = area.width / Math.max(1, data.length);
  const barWidth = Math.max(2, Math.min(48, band - 2, band * 0.7));
  const baseline = area.top + area.height;
  const step = labelStep(data.length, area.width);
  const color = chartColor(colorIndex);

  const table: ChartTableData = {
    columns: [xLabel, yLabel, ...(hasEstimate ? ["Type"] : []), ...(hasRange ? ["Range"] : [])],
    rows: data.map((datum) => ({
      label: datum.label,
      cells: [
        formatChartValue(datum.value, valueFormat),
        ...(hasEstimate ? [datum.estimate ? "Estimate" : "Measured"] : []),
        ...(hasRange
          ? [
              datum.range
                ? `${formatChartValue(datum.range.low, valueFormat)} – ${formatChartValue(datum.range.high, valueFormat)}`
                : MISSING_VALUE,
            ]
          : []),
      ],
    })),
  };

  return (
    <ChartFrame
      {...frame}
      empty={!data.some((datum) => isPresent(datum.value))}
      table={table}
      readout={active === null ? null : (labels[active] ?? null)}
      legend={
        hasEstimate ? (
          <ChartLegend
            items={[
              ...(data.some((datum) => !datum.estimate) ? [{ label: "Measured", colorIndex }] : []),
              { label: "Predicted", colorIndex, estimate: true },
            ]}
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
            xTicks={data.flatMap((datum, index) =>
              index % step === 0 ? [{ x: area.left + band * (index + 0.5), text: datum.label }] : [],
            )}
          />
          {data.map((datum, index) => {
            const centre = area.left + band * (index + 0.5);
            const isActive = active === index;
            const value = isPresent(datum.value) ? datum.value : null;
            const present = value !== null;
            const top = value !== null ? yPosition(value, area, scale) : baseline;
            return (
              <g
                key={`${datum.label}-${index}`}
                role="img"
                aria-label={labels[index]}
                className="outline-hidden"
                {...getMarkProps(index)}
              >
                {/* Hit target: the whole column. */}
                <rect x={area.left + band * index} y={area.top} width={band} height={area.height} fill="transparent" />
                {datum.range ? (
                  <rect
                    data-chart-range=""
                    x={centre - barWidth / 2 - 3}
                    width={barWidth + 6}
                    y={yPosition(datum.range.high, area, scale)}
                    height={Math.max(
                      1,
                      yPosition(datum.range.low, area, scale) - yPosition(datum.range.high, area, scale),
                    )}
                    rx={2}
                    className={color.fill}
                    fillOpacity={0.15}
                  />
                ) : null}
                {present ? (
                  <rect
                    data-chart-bar=""
                    x={centre - barWidth / 2}
                    y={top}
                    width={barWidth}
                    height={Math.max(1, baseline - top)}
                    rx={2}
                    strokeWidth={datum.estimate ? 2 : 0}
                    strokeDasharray={datum.estimate ? "5 3" : undefined}
                    fillOpacity={datum.estimate ? 0.25 : 1}
                    className={cn(
                      "motion-safe:transition-opacity motion-safe:duration-150",
                      color.fill,
                      datum.estimate && color.stroke,
                      active !== null && !isActive && "opacity-60",
                    )}
                  />
                ) : (
                  <text
                    x={centre}
                    y={baseline - 6}
                    textAnchor="middle"
                    aria-hidden="true"
                    className="fill-subtle text-xs"
                  >
                    {MISSING_VALUE}
                  </text>
                )}
                {isActive ? (
                  <rect
                    x={centre - barWidth / 2 - 3}
                    y={Math.min(top, baseline - 16) - 3}
                    width={barWidth + 6}
                    height={baseline - Math.min(top, baseline - 16) + 3}
                    rx={4}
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
