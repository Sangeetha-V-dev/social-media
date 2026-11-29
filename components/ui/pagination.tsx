import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

import { buttonVariants } from "./button";

export type PaginationProps = {
  /** Link to the previous page (server-rendered lists keep the cursor in the URL). */
  previousHref?: Route;
  nextHref?: Route;
  /** Handlers for client-side lists. Used when no href is given. */
  onPrevious?: () => void;
  onNext?: () => void;
  /** Optional text on the left, for example "Showing 25 posts". */
  summary?: ReactNode;
  /** Accessible name of the navigation landmark. */
  label?: string;
  className?: string;
};

type PageControlProps = {
  href?: Route;
  onClick?: () => void;
  rel: "prev" | "next";
  children: ReactNode;
};

function PageControl({ href, onClick, rel, children }: PageControlProps) {
  const className = buttonVariants({ variant: "secondary", size: "sm" });
  if (href) {
    return (
      <Link href={href} rel={rel} className={className}>
        {children}
      </Link>
    );
  }
  return (
    <button type="button" disabled={!onClick} onClick={onClick} className={className}>
      {children}
    </button>
  );
}

/** Cursor-based "Previous / Next". A side with neither an href nor a handler is disabled. */
export function Pagination({
  previousHref,
  nextHref,
  onPrevious,
  onNext,
  summary,
  label = "Pagination",
  className,
}: PaginationProps) {
  return (
    <nav
      aria-label={label}
      className={cn("flex flex-wrap items-center justify-between gap-3", className)}
    >
      <p className="text-xs text-muted">{summary}</p>
      <div className="flex items-center gap-2">
        <PageControl href={previousHref} onClick={onPrevious} rel="prev">
          <ChevronLeft aria-hidden="true" className="size-4" />
          Previous
        </PageControl>
        <PageControl href={nextHref} onClick={onNext} rel="next">
          Next
          <ChevronRight aria-hidden="true" className="size-4" />
        </PageControl>
      </div>
    </nav>
  );
}
