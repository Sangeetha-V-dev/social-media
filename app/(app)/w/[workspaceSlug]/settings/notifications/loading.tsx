import { Skeleton } from "@/components/ui/skeleton";

export default function NotificationSettingsLoading() {
  return (
    <div aria-busy="true" className="flex max-w-2xl flex-col gap-6">
      <span className="sr-only" role="status">
        Loading notification preferences
      </span>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-full max-w-md" />
      </div>
      <Skeleton className="h-96 rounded-card" />
    </div>
  );
}
