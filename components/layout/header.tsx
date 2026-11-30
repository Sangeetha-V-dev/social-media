import type { ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

export type HeaderProps = {
  /** Left of the title: the drawer button on small screens. */
  leading?: ReactNode;
  /** Page title or breadcrumb. Not a heading: the page's own `PageHeader` renders the `<h1>`. */
  title?: ReactNode;
  /** Right side: notifications bell, user menu. */
  children?: ReactNode;
  className?: string;
};

/** Top bar of the application shell (h-14, sticky). */
export function Header({ leading, title, children, className }: HeaderProps) {
  return (
    <header
      className={cn(
        "sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-surface px-4 sm:px-6",
        className,
      )}
    >
      {leading}
      <div className="min-w-0 flex-1">{title}</div>
      {children ? <div className="flex shrink-0 items-center gap-1">{children}</div> : null}
    </header>
  );
}
