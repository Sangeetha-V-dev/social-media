"use client";

import { ChartNoAxesColumn } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils/cn";

import { chartColor } from "./chart-utils";

export type ChartHeadingLevel = "h2" | "h3" | "h4";

/** Props every chart shares. */
export type ChartBaseProps = {
  /** Visible title of the chart. */
  title: string;
  /** One line under the title, for example the date range. */
  description?: string;
  /** Heading level of the title. Default `h3`. */
  headingLevel?: ChartHeadingLevel;
  /** Shown instead of the chart when there is nothing to draw. */
  emptyTitle?: string;
  emptyDescription?: string;
  className?: string;
};

export type ChartTableData = {
  /** Column headers; the first one names the row label. */
  columns: string[];
  /** One row per category: its label and one already formatted cell per remaining column. */
  rows: Array<{ label: string; cells: string[] }>;
};

export type ChartLegendItem = {
  label: string;
  colorIndex: number;
  /** Estimated values: dashed swatch and the word "Estimate". */
  estimate?: boolean;
};

export function ChartLegend({ items, className }: { items: ChartLegendItem[]; className?: string }) {
  if (items.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted", className)}>
      {items.map((item) => {
        const color = chartColor(item.colorIndex);
        return (
          <li key={`${item.label}-${item.colorIndex}`} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={cn(
                "inline-block w-4 shrink-0",
                item.estimate
                  ? cn("border-t-2 border-dashed", color.border)
                  : cn("h-2 rounded-xs", color.bg),
              )}
            />
            <span className="text-text">{item.label}</span>
            {item.estimate ? <span>(Estimate)</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

function ChartDataTable({ caption, data }: { caption: string; data: ChartTableData }) {
  const [rowHeader, ...valueColumns] = data.columns;
  return (
    <Table containerClassName="max-h-96">
      <TableCaption>{caption}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{rowHeader}</TableHead>
          {valueColumns.map((column) => (
            <TableHead key={column} className="text-right">
              {column}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {data.rows.map((row, rowIndex) => (
          <TableRow key={`${row.label}-${rowIndex}`}>
            <th
              role="rowheader"
              scope="row"
              className="text-left font-medium max-md:block max-md:pb-1 md:px-4 md:py-3"
            >
              {row.label}
            </th>
            {row.cells.map((cell, cellIndex) => (
              <TableCell
                key={valueColumns[cellIndex] ?? cellIndex}
                label={valueColumns[cellIndex]}
                className="tabular-nums md:text-right"
              >
                {cell}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export type ChartFrameProps = ChartBaseProps & {
  /** True when there is nothing to draw: the frame shows `EmptyState`, never a blank axis. */
  empty: boolean;
  /** The same data as the chart, for the "View as table" view. */
  table: ChartTableData;
  legend?: ReactNode;
  /** Exact value of the hovered or focused mark. */
  readout: string | null;
  /** The chart itself. */
  children: ReactNode;
};

/**
 * Title, "View as table" toggle, legend, exact-value readout and empty state
 * around a chart (docs/UI_UX_GUIDELINES.md section 9).
 */
export function ChartFrame({
  title,
  description,
  headingLevel: Heading = "h3",
  emptyTitle = "No data yet",
  emptyDescription = "There is nothing to show for this period.",
  className,
  empty,
  table,
  legend,
  readout,
  children,
}: ChartFrameProps) {
  const [showTable, setShowTable] = useState(false);

  return (
    <figure className={cn("flex min-w-0 flex-col gap-3", className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <figcaption className="min-w-0">
          <Heading className="text-sm font-medium wrap-anywhere text-text">{title}</Heading>
          {description ? <p className="text-xs text-muted">{description}</p> : null}
        </figcaption>
        {empty ? null : (
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={showTable}
            onClick={() => setShowTable((current) => !current)}
          >
            View as table
          </Button>
        )}
      </div>

      {empty ? (
        <EmptyState
          as={Heading === "h2" ? "h3" : "h4"}
          icon={<ChartNoAxesColumn />}
          title={emptyTitle}
          description={emptyDescription}
        />
      ) : showTable ? (
        <ChartDataTable caption={title} data={table} />
      ) : (
        <>
          {legend}
          {children}
          <p className="min-h-4 text-xs tabular-nums text-muted" data-chart-readout="">
            {readout ?? "Hover or focus a value to see the exact number. Use the arrow keys to move."}
          </p>
        </>
      )}
    </figure>
  );
}
