import { Skeleton } from "@/components/ui/skeleton";
import { CommentListSkeleton } from "@/features/comments/components/comments-skeleton";

export default function CommentsLoading() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="flex flex-wrap gap-3">
        <Skeleton className="h-14 w-44" />
        <Skeleton className="h-14 w-40" />
        <Skeleton className="h-14 w-36" />
      </div>
      <CommentListSkeleton />
    </div>
  );
}
