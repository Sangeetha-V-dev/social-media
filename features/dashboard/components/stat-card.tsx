import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { focusRing } from "@/components/ui/styles";
import { cn } from "@/lib/utils/cn";
import { MISSING_VALUE } from "@/lib/utils/format";

export type StatCardProps = {
  label: string;
  /** Formatted value, or null when there is no measurement. */
  value: string | null;
  /** Exact value for the tooltip when `value` is compacted (12.4K). */
  exactValue?: string;
  /** One short line under the value: the period, or why the value is missing. */
  note: string;
  /** A lucide icon element. Decorative. */
  icon: ReactNode;
  /** The page with the detail behind the number. */
  href: Route;
  /** What the link opens, for example "Open scheduled posts". */
  linkLabel: string;
};

/**
 * One dashboard number. A missing value is shown as "—" with the reason, never as 0.
 * The whole card is one link, named by the label, the value and the note.
 */
export function StatCard({ label, value, exactValue, note, icon, href, linkLabel }: StatCardProps) {
  return (
    <Card className="relative flex flex-col gap-2 p-4 hover:border-border-strong sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-muted">
          <Link
            href={href}
            title={linkLabel}
            className={cn("rounded-control after:absolute after:inset-0 after:rounded-card", focusRing)}
          >
            {label}
          </Link>
        </h2>
        <span aria-hidden="true" className="text-subtle [&_svg]:size-4">
          {icon}
        </span>
      </div>
      {value === null ? (
        <p className="text-2xl font-semibold text-muted tabular-nums">
          <span aria-hidden="true">{MISSING_VALUE}</span>
          <span className="sr-only">No data</span>
        </p>
      ) : (
        <p className="text-2xl font-semibold text-text tabular-nums" title={exactValue}>
          {value}
        </p>
      )}
      <p className="text-xs text-muted">{note}</p>
    </Card>
  );
}

export function StatCardSkeleton() {
  return (
    <Card className="flex flex-col gap-2 p-4 sm:p-5">
      <Skeleton className="h-5 w-28" />
      <Skeleton className="h-8 w-16" />
      <Skeleton className="h-4 w-36" />
    </Card>
  );
}
