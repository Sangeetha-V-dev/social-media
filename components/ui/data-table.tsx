"use client";

import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

import { Button } from "./button";
import { Checkbox } from "./checkbox";
import { focusRing } from "./styles";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "./table";

export type SortDirection = "asc" | "desc";
export type SortState = { key: string; direction: SortDirection };

export type DataTableColumn<T> = {
  /** Stable column id. Reported in `onSortChange`. */
  key: string;
  /** Column heading text. Also the label in the stacked mobile layout. */
  header: string;
  cell: (row: T) => ReactNode;
  sortable?: boolean;
  align?: "start" | "end";
  className?: string;
};

export type DataTableProps<T> = {
  /** Names the table for screen readers (visually hidden). */
  caption: string;
  columns: readonly DataTableColumn<T>[];
  rows: readonly T[];
  getRowId: (row: T) => string;
  /** Short name of a row for its checkbox label ("Select Spring launch"). Defaults to the id. */
  getRowLabel?: (row: T) => string;
  /** Current sort. The table does not sort `rows` itself: sort where the data is loaded. */
  sort?: SortState | null;
  onSortChange?: (sort: SortState) => void;
  /** Pass both selection props to show row checkboxes. */
  selectedIds?: readonly string[];
  onSelectedIdsChange?: (ids: string[]) => void;
  /** Buttons shown in the bulk action bar while rows are selected. */
  bulkActions?: ReactNode;
  /** Rendered instead of the table when `rows` is empty. Use `EmptyState`. */
  empty?: ReactNode;
  className?: string;
};

/** Table with sortable headers, row selection and a bulk action bar. Rows become stacked cards below `md`. */
export function DataTable<T>({
  caption,
  columns,
  rows,
  getRowId,
  getRowLabel,
  sort,
  onSortChange,
  selectedIds,
  onSelectedIdsChange,
  bulkActions,
  empty,
  className,
}: DataTableProps<T>) {
  const selectable = selectedIds !== undefined && onSelectedIdsChange !== undefined;
  const selected = new Set(selectedIds ?? []);
  const rowIds = rows.map(getRowId);
  const selectedOnPage = rowIds.filter((id) => selected.has(id)).length;
  const allSelected = rows.length > 0 && selectedOnPage === rows.length;
  const someSelected = selectedOnPage > 0 && !allSelected;

  if (rows.length === 0 && empty) return <>{empty}</>;

  function toggleAll() {
    if (!onSelectedIdsChange) return;
    if (allSelected) onSelectedIdsChange([...selected].filter((id) => !rowIds.includes(id)));
    else onSelectedIdsChange([...new Set([...selected, ...rowIds])]);
  }

  function toggleRow(id: string) {
    if (!onSelectedIdsChange) return;
    if (selected.has(id)) onSelectedIdsChange([...selected].filter((other) => other !== id));
    else onSelectedIdsChange([...selected, id]);
  }

  function toggleSort(key: string) {
    const direction: SortDirection =
      sort?.key === key && sort.direction === "asc" ? "desc" : "asc";
    onSortChange?.({ key, direction });
  }

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {selectable && selected.size > 0 ? (
        <div
          role="region"
          aria-label="Bulk actions"
          className="flex flex-wrap items-center gap-2 rounded-card border border-border bg-primary-soft px-4 py-2 text-sm text-text"
        >
          <p aria-live="polite" className="mr-auto font-medium tabular-nums">
            {selected.size} selected
          </p>
          {bulkActions}
          <Button variant="ghost" size="sm" onClick={() => onSelectedIdsChange?.([])}>
            Clear selection
          </Button>
        </div>
      ) : null}
      {selectable && rows.length > 0 ? (
        // The header row is hidden in the stacked layout, so "select all" is repeated here for small screens.
        <Checkbox
          className="md:hidden"
          label="Select all rows"
          checked={allSelected}
          onChange={toggleAll}
          ref={(input) => {
            if (input) input.indeterminate = someSelected;
          }}
        />
      ) : null}
      <Table>
        <TableCaption>{caption}</TableCaption>
        <TableHeader>
          <tr role="row">
            {selectable ? (
              <TableHead className="w-10 px-2">
                <Checkbox
                  aria-label="Select all rows"
                  checked={allSelected}
                  onChange={toggleAll}
                  ref={(input) => {
                    if (input) input.indeterminate = someSelected;
                  }}
                />
              </TableHead>
            ) : null}
            {columns.map((column) => {
              const active = sort?.key === column.key;
              const SortIcon = !active ? ArrowUpDown : sort.direction === "asc" ? ArrowUp : ArrowDown;
              return (
                <TableHead
                  key={column.key}
                  sort={
                    column.sortable
                      ? active
                        ? sort.direction === "asc"
                          ? "ascending"
                          : "descending"
                        : "none"
                      : undefined
                  }
                  className={cn(column.align === "end" && "text-right", column.className)}
                >
                  {column.sortable ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(column.key)}
                      className={cn(
                        "-mx-2 inline-flex min-h-6 cursor-pointer items-center gap-1 rounded-xs px-2 font-medium hover:text-text",
                        active && "text-text",
                        focusRing,
                      )}
                    >
                      {column.header}
                      <SortIcon aria-hidden="true" className="size-3.5" />
                    </button>
                  ) : (
                    column.header
                  )}
                </TableHead>
              );
            })}
          </tr>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const id = getRowId(row);
            const isSelected = selected.has(id);
            return (
              <TableRow key={id} selected={selectable ? isSelected : undefined}>
                {selectable ? (
                  <TableCell className="md:w-10 md:px-2">
                    <Checkbox
                      aria-label={`Select ${getRowLabel?.(row) ?? id}`}
                      checked={isSelected}
                      onChange={() => toggleRow(id)}
                    />
                  </TableCell>
                ) : null}
                {columns.map((column) => (
                  <TableCell
                    key={column.key}
                    label={column.header}
                    className={cn(
                      column.align === "end" && "md:text-right md:tabular-nums",
                      column.className,
                    )}
                  >
                    {column.cell(row)}
                  </TableCell>
                ))}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
