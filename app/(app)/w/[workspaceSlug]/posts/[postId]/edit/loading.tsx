import { Skeleton } from "@/components/ui/skeleton";

export default function EditPostLoading() {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <span className="sr-only" role="status">
        Loading the composer
      </span>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-6">
          <div className="grid gap-2 sm:grid-cols-2">
            <Skeleton className="h-11" />
            <Skeleton className="h-11" />
          </div>
          <Skeleton className="h-9" />
          <Skeleton className="h-9 w-72 max-w-full" />
          <Skeleton className="h-48" />
          <Skeleton className="h-9" />
          <Skeleton className="h-24 rounded-card" />
        </div>
        <div className="flex flex-col gap-3">
          <Skeleton className="h-5 w-20" />
          <Skeleton className="h-56 rounded-card" />
        </div>
      </div>
      <Skeleton className="h-14" />
    </div>
  );
}