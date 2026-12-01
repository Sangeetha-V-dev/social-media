"use client";

import "./globals.css";

// Replaces the root layout when it fails, so it renders its own <html> and <body>.
export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <html lang="en">
      <body className="flex min-h-screen items-center justify-center bg-bg px-4 text-text">
        <main role="alert" className="max-w-sm text-center">
          <h1 className="text-2xl font-semibold tracking-tight">Something went wrong</h1>
          <p className="mt-2 text-sm text-muted">
            The application could not load. Try again, and if it keeps happening, contact support
            with the reference below.
          </p>
          {error.digest ? (
            <p className="mt-3 font-mono text-xs text-muted">Reference: {error.digest}</p>
          ) : null}
          <button
            type="button"
            onClick={() => retry()}
            className="mt-6 inline-flex h-9 cursor-pointer items-center rounded-control bg-primary px-3 text-sm font-medium text-primary-fg hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
