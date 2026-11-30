import { Skeleton } from "@/components/ui/skeleton";
import { AiStudioSkeleton } from "@/features/ai-studio/components/ai-studio-skeleton";

export default function AIStudioLoading() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <AiStudioSkeleton />
    </div>
  );
}
