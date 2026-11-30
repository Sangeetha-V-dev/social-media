import { Skeleton } from "@/components/ui/skeleton";

/** Shape of the grouped comment list while it loads. */
export function CommentListSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <span className="sr-only" role="status">
        Loading comments
      </span>
      {[0, 1].map((group) => (
        <div key={group} className="overflow-hidden rounded-card border border-border">
          <div className="flex flex-col gap-2 bg-surface-2 px-4 py-3">
            <Skeleton className="h-7 w-44 rounded-full" />
            <Skeleton className="h-4 w-80 max-w-full" />
          </div>
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex gap-3 border-t border-border px-4 py-3">
              <Skeleton className="size-8 shrink-0 rounded-full" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-4 w-full max-w-lg" />
                <Skeleton className="h-5 w-24 rounded-full" />
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
