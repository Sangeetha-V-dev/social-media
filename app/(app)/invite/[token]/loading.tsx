import { Skeleton } from "@/components/ui/skeleton";
import { StandalonePage } from "@/features/workspaces/components/standalone-page";

export default function InviteLoading() {
  return (
    <StandalonePage>
      <div aria-busy="true" className="flex flex-col gap-6">
        <span className="sr-only" role="status">
          Loading invitation
        </span>
        <div className="flex flex-col gap-2">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="h-4 w-full max-w-sm" />
        </div>
        <Skeleton className="h-48 rounded-card" />
      </div>
    </StandalonePage>
  );
}
