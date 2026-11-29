import type { ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

export type FilterBarProps = {
  /** Accessible name of the group, for example "Filter posts". */
  label?: string;
  /** Right-aligned slot, for example a "Clear filters" button or link. */
  actions?: ReactNode;
  className?: string;
  /** Filter controls. Each needs its own visible label or `aria-label`. */
  children: ReactNode;
};

/** Row of filter controls above a list or table. Wraps on small screens. */
export function FilterBar({ label = "Filters", actions, className, children }: FilterBarProps) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn("flex flex-wrap items-end gap-3", className)}
    >
      {children}
      {actions ? <div className="ml-auto flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}
