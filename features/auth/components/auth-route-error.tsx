"use client";

import { ErrorState } from "@/components/ui/error-state";

export type AuthRouteErrorProps = {
  error: unknown;
  retry: () => void;
};

/** Shared body of the `error.tsx` files of the auth segments. Never shows the error text. */
export function AuthRouteError({ error, retry }: AuthRouteErrorProps) {
  const digest =
    error instanceof Error && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : undefined;

  return (
    <ErrorState
      as="h1"
      title="This page could not be shown"
      message="Something went wrong on our side. Try again in a moment."
      digest={digest}
      onRetry={retry}
    />
  );
}
