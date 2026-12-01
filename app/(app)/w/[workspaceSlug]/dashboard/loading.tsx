import { Skeleton } from "@/components/ui/skeleton";
import { DashboardSkeleton } from "@/features/dashboard/components/dashboard-content";

export default function DashboardLoading() {
  return (
    <div className="flex flex-col gap-6">
      <div aria-hidden="true" className="flex flex-col gap-2">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-full max-w-sm" />
      </div>
      <DashboardSkeleton />
    </div>
  );
}
