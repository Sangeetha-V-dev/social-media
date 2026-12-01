import type { ComponentProps } from "react";

import { cn } from "@/lib/utils/cn";

/*
 * Table primitives. They work in Server Components. `DataTable` builds
 * sorting, selection and the stacked mobile layout on top of them.
 *
 * Roles are written out because the stacked layout below `md` changes
 * `display`, and some browsers drop table semantics when that happens.
 */

export type TableProps = ComponentProps<"table"> & {
  /** Class for the scroll container. Give it a max height (`max-h-96`) to get a sticky header. */
  containerClassName?: string;
};

export function Table({ className, containerClassName, ...props }: TableProps) {
  return (
    <div
      className={cn(
        // `relative` so absolutely positioned (sr-only) content inside is clipped too.
        "relative w-full overflow-auto md:rounded-card md:border md:border-border md:bg-surface",
        containerClassName,
      )}
    >
      <table
        role="table"
        className={cn("w-full border-collapse text-left text-sm text-text max-md:block", className)}
        {...props}
      />
    </div>
  );
}

export function TableCaption({ className, ...props }: ComponentProps<"caption">) {
  return <caption className={cn("sr-only", className)} {...props} />;
}

export function TableHeader({ className, ...props }: ComponentProps<"thead">) {
  return <thead role="rowgroup" className={cn("max-md:hidden", className)} {...props} />;
}

export function TableBody({ className, ...props }: ComponentProps<"tbody">) {
  return (
    <tbody
      role="rowgroup"
      className={cn("max-md:flex max-md:flex-col max-md:gap-3", className)}
      {...props}
    />
  );
}

export type TableRowProps = ComponentProps<"tr"> & {
  selected?: boolean;
};

export function TableRow({ selected, className, ...props }: TableRowProps) {
  return (
    <tr
      role="row"
      aria-selected={selected}
      className={cn(
        "border-border md:border-b md:last:border-b-0 md:hover:bg-surface-2",
        "max-md:block max-md:rounded-card max-md:border max-md:bg-surface max-md:p-3",
        selected && "bg-primary-soft md:hover:bg-primary-soft",
        className,
      )}
      {...props}
    />
  );
}

export type TableSort = "ascending" | "descending" | "none";

export type TableHeadProps = ComponentProps<"th"> & {
  /** Sets `aria-sort`. Pass it only on sortable columns. */
  sort?: TableSort;
};

export function TableHead({ sort, className, ...props }: TableHeadProps) {
  return (
    <th
      role="columnheader"
      scope="col"
      aria-sort={sort}
      className={cn(
        "sticky top-0 z-10 h-10 border-b border-border bg-surface-2 px-4 text-xs font-medium whitespace-nowrap text-muted",
        className,
      )}
      {...props}
    />
  );
}

export type TableCellProps = ComponentProps<"td"> & {
  /** Column name shown beside the value in the stacked layout below `md`. */
  label?: string;
};

export function TableCell({ label, className, children, ...props }: TableCellProps) {
  return (
    <td
      role="cell"
      className={cn(
        "md:px-4 md:py-3",
        "max-md:flex max-md:items-start max-md:justify-between max-md:gap-4 max-md:py-1",
        className,
      )}
      {...props}
    >
      {label ? <span className="shrink-0 text-xs text-muted md:hidden">{label}</span> : null}
      {children}
    </td>
  );
}
