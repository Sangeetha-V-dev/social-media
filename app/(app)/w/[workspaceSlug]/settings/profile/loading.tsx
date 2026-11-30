import { Skeleton } from "@/components/ui/skeleton";

export default function ProfileSettingsLoading() {
  return (
    <div aria-busy="true" className="flex max-w-2xl flex-col gap-6">
      <span className="sr-only" role="status">
        Loading profile settings
      </span>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-4 w-full max-w-md" />
      </div>
      <Skeleton className="h-112 rounded-card" />
    </div>
  );
}
