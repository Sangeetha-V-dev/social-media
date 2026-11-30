import { Skeleton } from "@/components/ui/skeleton";

export default function SelectAccountsLoading() {
  return (
    <div aria-busy="true" className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <span className="sr-only" role="status">
        Loading the accounts to choose from
      </span>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-64 max-w-full" />
        <Skeleton className="h-4 w-full max-w-md" />
      </div>
      <Skeleton className="h-48 rounded-card" />
      <div className="flex justify-end gap-2">
        <Skeleton className="h-10 w-24" />
        <Skeleton className="h-10 w-40" />
      </div>
    </div>
  );
}
