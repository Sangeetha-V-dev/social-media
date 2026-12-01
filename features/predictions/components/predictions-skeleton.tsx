import { Skeleton } from "@/components/ui/skeleton";

/** Shape of the quality panel, the heatmap and the two lower cards. */
export function PredictionsContentSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <span className="sr-only" role="status">
        Loading predictions
      </span>
      <div className="grid gap-6 xl:grid-cols-2">
        <Skeleton className="h-72 rounded-card" />
        <Skeleton className="h-72 rounded-card" />
      </div>
      <Skeleton className="h-80 rounded-card" />
      <Skeleton className="h-40 rounded-card" />
    </div>
  );
}

/** Whole page, for `loading.tsx`. */
export function PredictionsPageSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <Skeleton className="h-14 w-64" />
      <PredictionsContentSkeleton />
    </div>
  );
}
