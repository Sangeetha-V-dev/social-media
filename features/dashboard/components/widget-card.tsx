import type { ReactNode } from "react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export type WidgetCardProps = {
  title: string;
  /** Link on the right of the title, for example "Open calendar". */
  action?: ReactNode;
  children: ReactNode;
};

/** Frame shared by the dashboard widgets: a card with an `h2` title. */
export function WidgetCard({ title, action, children }: WidgetCardProps) {
  return (
    <Card>
      <CardHeader className="items-center">
        <CardTitle as="h2" className="text-base font-semibold">
          {title}
        </CardTitle>
        {action}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

export type WidgetEmptyProps = {
  /** A lucide icon element. Decorative. */
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
};

/** Empty state sized for a widget (the page-level `EmptyState` is too tall for a card). */
export function WidgetEmpty({ icon, title, description, action }: WidgetEmptyProps) {
  return (
    <div className="flex flex-col items-center gap-2 py-4 text-center">
      <span
        aria-hidden="true"
        className="flex size-9 items-center justify-center rounded-full bg-surface-2 text-muted [&_svg]:size-4"
      >
        {icon}
      </span>
      <h3 className="text-sm font-medium text-text">{title}</h3>
      <p className="max-w-xs text-sm text-muted">{description}</p>
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}

/** Loading placeholder of a list widget: a title and `rows` lines. */
export function WidgetSkeleton({ title, rows = 3 }: { title: string; rows?: number }) {
  return (
    <Card aria-busy="true">
      <span className="sr-only" role="status">
        Loading {title.toLowerCase()}
      </span>
      <CardHeader>
        <Skeleton className="h-6 w-36" />
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/3" />
            </div>
            <Skeleton className="h-5 w-16 shrink-0" />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
