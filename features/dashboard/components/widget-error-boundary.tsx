"use client";

import { catchError, type ErrorInfo } from "next/error";

import { ErrorState } from "@/components/ui/error-state";
import { cn } from "@/lib/utils/cn";

type WidgetErrorProps = {
  /** Name of the widget, for example "Upcoming posts". */
  title: string;
  className?: string;
};

function WidgetError({ title, className }: WidgetErrorProps, { error, retry }: ErrorInfo) {
  // Server errors arrive with a digest and a generic message; only the digest is shown.
  const digest =
    error instanceof Error && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : undefined;

  return (
    <ErrorState
      as="h2"
      title={`${title} could not be loaded`}
      message="The rest of the dashboard is not affected. Try again in a moment."
      digest={digest}
      onRetry={retry}
      className={cn("px-4 py-6", className)}
    />
  );
}

/**
 * Error boundary of one dashboard widget: a widget that fails shows this panel in its own
 * place and the other widgets keep working. "Try again" re-fetches only this widget.
 */
export const WidgetErrorBoundary = catchError(WidgetError);
