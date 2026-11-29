import type { ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

export type EmptyStateProps = {
  /** A lucide icon element, for example `<Inbox />`. Decorative. */
  icon?: ReactNode;
  title: string;
  /** One sentence that says why it is empty and what to do next. */
  description?: ReactNode;
  /** One primary action: a `Button` or a link styled with `buttonVariants`. */
  action?: ReactNode;
  /** Heading level of the title. */
  as?: "h2" | "h3" | "h4";
  className?: string;
};

export function EmptyState({
  icon,
  title,
  description,
  action,
  as: Heading = "h2",
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-3 rounded-card border border-dashed border-border-strong px-6 py-12 text-center",
        className,
      )}
    >
      {icon ? (
        <span
          aria-hidden="true"
          className="flex size-10 items-center justify-center rounded-full bg-surface-2 text-muted [&_svg]:size-5"
        >
          {icon}
        </span>
      ) : null}
      <div className="flex max-w-sm flex-col gap-1">
        <Heading className="text-sm font-medium text-text">{title}</Heading>
        {description ? <p className="text-sm text-muted">{description}</p> : null}
      </div>
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
