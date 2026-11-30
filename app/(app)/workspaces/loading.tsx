import { Skeleton } from "@/components/ui/skeleton";
import { StandalonePage } from "@/features/workspaces/components/standalone-page";

export default function WorkspacesLoading() {
  return (
    <StandalonePage width="lg">
      <div aria-busy="true" className="flex flex-col gap-6">
        <span className="sr-only" role="status">
          Loading your workspaces
        </span>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-2">
            <Skeleton className="h-8 w-56" />
            <Skeleton className="h-4 w-72 max-w-full" />
          </div>
          <Skeleton className="h-9 w-40" />
        </div>
        <div className="flex flex-col gap-3">
          <Skeleton className="h-18 rounded-card" />
          <Skeleton className="h-18 rounded-card" />
        </div>
      </div>
    </StandalonePage>
  );
}
