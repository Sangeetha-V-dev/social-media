"use client";

import { useCallback } from "react";

import { cn } from "@/lib/utils/cn";

import { ChartFrame, type ChartBaseProps, type ChartTableData } from "./chart-frame";
import {
  chartColor,
  formatChartValue,
  isPresent,
  type ChartValue,
  type ChartValueFormat,
} from "./chart-utils";
import { useChartMarks, useChartWidth } from "./use-chart-marks";

export type HeatmapProps = ChartBaseProps & {
  /** Axis labels, always visible (for example "Hour of day" and "Weekday"). */
  xLabel: string;
  yLabel: string;
  /** What a cell measures, for example "Engagement rate". */
  valueLabel: string;
  /** Row labels, top to bottom (7 weekdays). */
  rows: string[];
  /** Column labels, left to right (24 hours). */
  columns: string[];
  /** `values[row][column]`. `null` = no data: hatched cell and "—", never the colour of 0. */
  values: ChartValue[][];
  /** Posts behind each cell, added to the exact-value text when given. */
  counts?: number[][];
  /** The values are model estimates: cells get a dashed outline and the chart says "Estimate". */
  estimate?: boolean;
  valueFormat?: ChartValueFormat;
  /** Which chart colour (0–5) the ramp uses. Default 0. */
  colorIndex?: number;
};

const NO_DATA = "no data";
const LABEL_WIDTH = 40;
const HEADER_HEIGHT = 44;
const FOOTER_HEIGHT = 8;
const CELL_GAP = 2;
const RAMP_STEPS = [0.15, 0.36, 0.58, 0.79, 1];

/** Best time to post: a weekday × hour grid, darker = higher. */
export function Heatmap({
  xLabel,
  yLabel,
  valueLabel,
  rows,
  columns,
  values,
  counts,
  estimate = false,
  valueFormat = "number",
  colorIndex = 0,
  ...frame
}: HeatmapProps) {
  const [containerRef, width] = useChartWidth<HTMLDivElement>();
  const columnCount = Math.max(1, columns.length);
  const cellCount = rows.length * columns.length;

  const navigate = useCallback(
    (index: number, key: string): number | null => {
      const column = index % columnCount;
      switch (key) {
        case "ArrowRight":
          return column < columnCount - 1 ? index + 1 : index;
        case "ArrowLeft":
          return column > 0 ? index - 1 : index;
        case "ArrowDown":
          return index + columnCount < cellCount ? index + columnCount : index;
        case "ArrowUp":
          return index - columnCount >= 0 ? index - columnCount : index;
        case "Home":
          return index - column;
        case "End":
          return index - column + columnCount - 1;
        default:
          return null;
      }
    },
    [cellCount, columnCount],
  );
  const { active, getMarkProps } = useChartMarks(cellCount, navigate);

  const present = values.flat().filter(isPresent);
  const lowest = present.length > 0 ? Math.min(...present) : 0;
  const highest = present.length > 0 ? Math.max(...present) : 0;
  const intensity = (value: number) =>
    highest === lowest ? 1 : 0.15 + 0.85 * ((value - lowest) / (highest - lowest));

  const cellLabel = (rowIndex: number, columnIndex: number) => {
    const value = values[rowIndex]?.[columnIndex];
    const count = counts?.[rowIndex]?.[columnIndex];
    const countText = count === undefined ? "" : ` (${count} ${count === 1 ? "post" : "posts"})`;
    const text = isPresent(value)
      ? `${formatChartValue(value, valueFormat)}${estimate ? " (Estimate)" : ""}`
      : NO_DATA;
    return `${rows[rowIndex] ?? ""} ${columns[columnIndex] ?? ""}: ${text}${countText}`;
  };

  const cellWidth = (width - LABEL_WIDTH) / columnCount;
  const cellHeight = Math.min(28, Math.max(14, cellWidth));
  const height = HEADER_HEIGHT + rows.length * cellHeight + FOOTER_HEIGHT;
  const columnStep = Math.max(1, Math.ceil(26 / cellWidth));
  const color = chartColor(colorIndex);

  const table: ChartTableData = {
    columns: [yLabel, ...columns],
    rows: rows.map((row, rowIndex) => ({
      label: row,
      cells: columns.map((_, columnIndex) => formatChartValue(values[rowIndex]?.[columnIndex], valueFormat)),
    })),
  };

  const activeRow = active === null ? 0 : Math.floor(active / columnCount);
  const activeColumn = active === null ? 0 : active % columnCount;

  return (
    <ChartFrame
      {...frame}
      empty={present.length === 0}
      table={table}
      readout={active === null ? null : cellLabel(activeRow, activeColumn)}
      legend={
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
          <span className="text-text">
            {valueLabel}
            {estimate ? <span className="text-muted"> (Estimate)</span> : null}
          </span>
          <span className="flex items-center gap-1.5 tabular-nums">
            {formatChartValue(lowest, valueFormat)}
            <svg viewBox="0 0 70 10" aria-hidden="true" className="h-2.5 w-17.5">
              {RAMP_STEPS.map((opacity, index) => (
                <rect key={opacity} x={index * 14} width={13} height={10} rx={2} className={color.fill} fillOpacity={opacity} />
              ))}
            </svg>
            {formatChartValue(highest, valueFormat)}
          </span>
          <span className="flex items-center gap-1.5">
            <svg viewBox="0 0 14 10" aria-hidden="true" className="h-2.5 w-3.5">
              <rect width={14} height={10} rx={2} className="fill-surface-2 stroke-border-strong" strokeWidth={1} />
              <line x1={2} y1={8} x2={12} y2={2} className="stroke-border-strong" strokeWidth={1} />
            </svg>
            No data
          </span>
        </div>
      }
    >
      <div ref={containerRef} className="min-w-0">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="group"
          aria-label={`${frame.title}. ${valueLabel} by ${yLabel} and ${xLabel}.`}
          className="block h-auto w-full overflow-visible"
        >
          <g aria-hidden="true" className="text-xs tabular-nums">
            <text x={0} y={12} className="fill-muted">
              {yLabel}
            </text>
            <text x={LABEL_WIDTH + (width - LABEL_WIDTH) / 2} y={12} textAnchor="middle" className="fill-muted">
              {xLabel}
            </text>
            {columns.map((column, columnIndex) =>
              columnIndex % columnStep === 0 ? (
                <text
                  key={`${column}-${columnIndex}`}
                  x={LABEL_WIDTH + cellWidth * (columnIndex + 0.5)}
                  y={HEADER_HEIGHT - 8}
                  textAnchor="middle"
                  className="fill-muted"
                >
                  {column}
                </text>
              ) : null,
            )}
            {rows.map((row, rowIndex) => (
              <text
                key={`${row}-${rowIndex}`}
                x={0}
                y={HEADER_HEIGHT + cellHeight * (rowIndex + 0.5)}
                dominantBaseline="middle"
                className="fill-muted"
              >
                {row}
              </text>
            ))}
          </g>

          {rows.map((row, rowIndex) =>
            columns.map((column, columnIndex) => {
              const index = rowIndex * columnCount + columnIndex;
              const value = values[rowIndex]?.[columnIndex];
              const x = LABEL_WIDTH + cellWidth * columnIndex + CELL_GAP / 2;
              const y = HEADER_HEIGHT + cellHeight * rowIndex + CELL_GAP / 2;
              const w = Math.max(1, cellWidth - CELL_GAP);
              const h = cellHeight - CELL_GAP;
              const isActive = active === index;
              return (
                <g
                  key={`${row}-${column}-${index}`}
                  role="img"
                  aria-label={cellLabel(rowIndex, columnIndex)}
                  className="outline-hidden"
                  {...getMarkProps(index)}
                >
                  {isPresent(value) ? (
                    <rect
                      data-chart-cell="value"
                      x={x}
                      y={y}
                      width={w}
                      height={h}
                      rx={2}
                      fillOpacity={intensity(value)}
                      strokeWidth={estimate ? 1 : 0}
                      strokeDasharray={estimate ? "3 2" : undefined}
                      className={cn(color.fill, estimate && color.stroke)}
                    />
                  ) : (
                    <>
                      <rect
                        data-chart-cell="no-data"
                        x={x}
                        y={y}
                        width={w}
                        height={h}
                        rx={2}
                        className="fill-surface-2"
                      />
                      <line
                        x1={x + 2}
                        y1={y + h - 2}
                        x2={x + w - 2}
                        y2={y + 2}
                        strokeWidth={1}
                        className="stroke-border-strong"
                      />
                    </>
                  )}
                  {isActive ? (
                    <rect
                      x={x - 1}
                      y={y - 1}
                      width={w + 2}
                      height={h + 2}
                      rx={3}
                      fill="none"
                      strokeWidth={2}
                      className="stroke-text"
                    />
                  ) : null}
                </g>
              );
            }),
          )}
        </svg>
      </div>
    </ChartFrame>
  );
}
