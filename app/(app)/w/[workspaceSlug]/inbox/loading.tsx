import { Skeleton } from "@/components/ui/skeleton";
import { InboxSkeleton } from "@/features/inbox/components/conversation-panes";

export default function InboxLoading() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-28" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <InboxSkeleton />
    </div>
  );
}
