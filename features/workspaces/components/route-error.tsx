"use client";

import { ErrorState } from "@/components/ui/error-state";

export type RouteErrorProps = {
  /** The value Next.js passes to `error.tsx`. Only its digest is shown, never its message. */
  error: unknown;
  /** The `retry` function Next.js passes to `error.tsx`. */
  retry: () => void;
  title: string;
  /** `main` adds the `<main>` landmark, for pages outside the application shell. */
  frame?: "none" | "main";
};

/** Body of the `error.tsx` files of the workspace, team and profile routes. */
export function RouteError({ error, retry, title, frame = "none" }: RouteErrorProps) {
  // Server errors arrive with a digest and a generic message; only the digest is shown.
  const digest =
    error instanceof Error && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : undefined;

  const state = (
    <ErrorState
      as="h1"
      title={title}
      message="Something went wrong on our side. Try again; if it keeps happening, contact support with the reference below."
      digest={digest}
      onRetry={retry}
    />
  );

  if (frame === "none") return state;
  return (
    <main id="main-content" className="mx-auto flex w-full max-w-xl flex-1 flex-col px-4 py-10 sm:py-16">
      {state}
    </main>
  );
}
