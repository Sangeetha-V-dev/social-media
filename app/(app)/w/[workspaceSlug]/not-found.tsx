import { SearchX } from "lucide-react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { routes } from "@/lib/constants/routes";

/**
 * Shown inside the shell when a page below this segment calls `notFound()`:
 * the item does not exist, or the caller's role may not open the section.
 * (A workspace the caller is not a member of never gets this far; the layout
 * answers with the application's not-found page.)
 */
export default function WorkspaceSectionNotFound() {
  return (
    <div className="flex flex-col items-center gap-3 rounded-card border border-border bg-surface px-6 py-12 text-center">
      <span
        aria-hidden="true"
        className="flex size-10 items-center justify-center rounded-full bg-surface-2 text-muted"
      >
        <SearchX className="size-5" />
      </span>
      <div className="flex max-w-md flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight text-text">Page not found</h1>
        <p className="text-sm text-muted">
          This page does not exist in this workspace, or your role does not have access to it. Ask a
          workspace owner or admin if you think you should see it.
        </p>
      </div>
      <Link href={routes.workspaces()} className={buttonVariants({ variant: "secondary" })}>
        Go to your workspaces
      </Link>
    </div>
  );
}
