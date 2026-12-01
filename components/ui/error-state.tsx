import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

import { Button } from "./button";

export type ErrorStateProps = {
  title?: string;
  /** What happened and what to do next, in plain words. Never a stack trace. */
  message?: ReactNode;
  /** Error digest from Next.js, shown as a support reference. */
  digest?: string;
  /** Shows the retry button. In `error.tsx` pass the retry function Next.js gives the boundary. */
  onRetry?: () => void;
  retryLabel?: string;
  /** Extra action next to the retry button, for example a link back. */
  action?: ReactNode;
  /** Heading level of the title. */
  as?: "h1" | "h2" | "h3";
  className?: string;
};

export function ErrorState({
  title = "Something went wrong",
  message = "The page could not be loaded. Try again in a moment.",
  digest,
  onRetry,
  retryLabel = "Try again",
  action,
  as: Heading = "h2",
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-center gap-3 rounded-card border border-border bg-surface px-6 py-12 text-center",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="flex size-10 items-center justify-center rounded-full bg-danger-soft text-danger"
      >
        <CircleAlert className="size-5" />
      </span>
      <div className="flex max-w-md flex-col gap-1">
        <Heading className="text-sm font-medium text-text">{title}</Heading>
        <p className="text-sm text-muted">{message}</p>
      </div>
      {onRetry || action ? (
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          {onRetry ? (
            <Button variant="primary" onClick={onRetry}>
              {retryLabel}
            </Button>
          ) : null}
          {action}
        </div>
      ) : null}
      {digest ? (
        <p className="text-xs text-muted">
          Support reference: <span className="font-mono break-all">{digest}</span>
        </p>
      ) : null}
    </div>
  );
}
