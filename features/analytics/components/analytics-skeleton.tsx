import { Skeleton } from "@/components/ui/skeleton";

/** Shape of the KPI row, the two trend charts and the platform comparison. */
export function AnalyticsOverviewSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <span className="sr-only" role="status">
        Loading analytics
      </span>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-32 rounded-card" />
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Skeleton className="h-80 rounded-card" />
        <Skeleton className="h-80 rounded-card" />
      </div>
      <Skeleton className="h-96 rounded-card" />
    </div>
  );
}

export function TopPostsSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-2">
      <span className="sr-only" role="status">
        Loading top posts
      </span>
      <Skeleton className="h-10 rounded-card" />
      <Skeleton className="h-12 rounded-card" />
      <Skeleton className="h-12 rounded-card" />
      <Skeleton className="h-12 rounded-card" />
    </div>
  );
}

/** Whole page, for `loading.tsx`. */
export function AnalyticsPageSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-4 w-96 max-w-full" />
        </div>
        <Skeleton className="h-9 w-32" />
      </div>
      <div className="flex flex-wrap gap-3">
        <Skeleton className="h-14 w-40" />
        <Skeleton className="h-14 w-40" />
        <Skeleton className="h-14 w-48" />
      </div>
      <AnalyticsOverviewSkeleton />
    </div>
  );
}
