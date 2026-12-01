import type { ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

export type PageHeaderProps = {
  /** Rendered as the page's only `<h1>`. */
  title: string;
  description?: ReactNode;
  /** Buttons on the right. One primary action per page. */
  actions?: ReactNode;
  className?: string;
};

export function PageHeader({ title, description, actions, className }: PageHeaderProps) {
  return (
    <header
      className={cn("flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pb-6", className)}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere text-text">{title}</h1>
        {description ? <p className="max-w-2xl text-sm text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
