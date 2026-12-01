import { Skeleton } from "@/components/ui/skeleton";

/** Placeholder of the AI Studio while its data loads: meter, tabs, form and results. */
export function AiStudioSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <Skeleton className="h-10 w-full max-w-md" />
      <div className="flex gap-2 border-b border-border pb-2">
        {Array.from({ length: 6 }, (_unused, index) => (
          <Skeleton key={index} className="h-7 w-20" />
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="flex flex-col gap-4">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-9 w-40" />
        </div>
        <div className="flex flex-col gap-3">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      </div>
    </div>
  );
}
