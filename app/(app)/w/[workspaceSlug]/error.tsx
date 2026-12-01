"use client";

import { ErrorState } from "@/components/ui/error-state";

export default function WorkspaceSectionError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  // Server errors arrive with a digest and a generic message; only the digest is shown.
  const digest =
    error instanceof Error && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : undefined;

  return (
    <ErrorState
      as="h1"
      title="This page could not be loaded"
      message="Something went wrong on our side. Try again; if it keeps happening, contact support with the reference below."
      digest={digest}
      onRetry={retry}
    />
  );
}
