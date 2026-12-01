import { Skeleton } from "@/components/ui/skeleton";

/** Skeleton of a page body: a title, a line of text and a content block. */
export function PageSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <span className="sr-only" role="status">
        Loading page
      </span>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-full max-w-md" />
      </div>
      <Skeleton className="h-64 rounded-card" />
    </div>
  );
}

/** Skeleton of the whole application shell, shown while the workspace is resolved. */
export function ShellSkeleton() {
  return (
    <div className="flex min-h-dvh flex-1">
      <div
        aria-hidden="true"
        className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col gap-4 border-r border-border bg-surface p-3 lg:flex"
      >
        <Skeleton className="h-10" />
        <div className="flex flex-col gap-2 pt-2">
          {Array.from({ length: 8 }, (_, index) => (
            <Skeleton key={index} className="h-8" />
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div
          aria-hidden="true"
          className="flex h-14 shrink-0 items-center justify-between border-b border-border bg-surface px-4 sm:px-6"
        >
          <Skeleton className="h-5 w-32" />
          <Skeleton className="size-8 rounded-full" />
        </div>
        <main id="main-content" className="flex-1">
          <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
            <PageSkeleton />
          </div>
        </main>
      </div>
    </div>
  );
}
