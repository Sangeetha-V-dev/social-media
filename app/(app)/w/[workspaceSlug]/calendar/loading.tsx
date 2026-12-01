import { Skeleton } from "@/components/ui/skeleton";

export default function CalendarLoading() {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <span className="sr-only" role="status">
        Loading the calendar
      </span>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-4 w-96 max-w-full" />
        </div>
        <Skeleton className="h-9 w-28" />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-7 w-44" />
        <Skeleton className="ml-auto h-8 w-48" />
      </div>
      <div className="flex flex-wrap gap-3">
        <Skeleton className="h-9 w-48" />
        <Skeleton className="h-9 w-44" />
      </div>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-7">
        {Array.from({ length: 35 }, (_, index) => (
          <Skeleton key={index} className="h-16 rounded-control md:h-28" />
        ))}
      </div>
    </div>
  );
}
