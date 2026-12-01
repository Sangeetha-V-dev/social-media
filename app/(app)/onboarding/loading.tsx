import { Skeleton } from "@/components/ui/skeleton";
import { StandalonePage } from "@/features/workspaces/components/standalone-page";

export default function OnboardingLoading() {
  return (
    <StandalonePage>
      <div aria-busy="true" className="flex flex-col gap-6">
        <span className="sr-only" role="status">
          Loading workspace setup
        </span>
        <div className="flex flex-col gap-2">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-4 w-full max-w-sm" />
        </div>
        <div className="flex gap-6">
          <Skeleton className="h-6 w-36" />
          <Skeleton className="h-6 w-36" />
          <Skeleton className="h-6 w-36" />
        </div>
        <Skeleton className="h-80 rounded-card" />
      </div>
    </StandalonePage>
  );
}
