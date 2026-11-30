import Link from "next/link";

import { routes } from "@/lib/constants/routes";
import { cn } from "@/lib/utils/cn";

import { POST_TAB_LABELS, POST_TABS, type PostCountsDto, type PostFilters, type PostTab } from "../types";

export type PostStatusTabsProps = {
  workspaceSlug: string;
  active: PostTab;
  counts: PostCountsDto;
  /** The other filters, kept when the tab changes. */
  filters: Omit<PostFilters, "tab">;
};

/**
 * Page-level tabs as links: the tab is in the URL (`?tab=`), so it is shareable and
 * server-rendered. The current one carries `aria-current="page"`.
 */
export function PostStatusTabs({ workspaceSlug, active, counts, filters }: PostStatusTabsProps) {
  const workspaceRoutes = routes.workspace(workspaceSlug);

  return (
    // `relative` matters: the visually hidden count labels are absolutely positioned,
    // and a scroll container only clips absolute children when it is positioned.
    // Without it they widen the whole page on a phone.
    <nav aria-label="Posts by status" className="relative overflow-x-auto border-b border-border">
      <ul className="flex gap-1">
        {POST_TABS.map((tab) => {
          const current = tab === active;
          return (
            <li key={tab} className="shrink-0">
              <Link
                href={workspaceRoutes.posts({ ...filters, tab: tab === "all" ? undefined : tab })}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "-mb-px inline-flex h-9 items-center gap-2 border-b-2 px-3 text-sm font-medium whitespace-nowrap motion-safe:transition-colors motion-safe:duration-150",
                  "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                  current
                    ? "border-primary text-primary"
                    : "border-transparent text-muted hover:border-border-strong hover:text-text",
                )}
              >
                {POST_TAB_LABELS[tab]}
                <span
                  className={cn(
                    "rounded-full px-1.5 text-xs tabular-nums",
                    current ? "bg-primary-soft text-primary" : "bg-surface-2 text-muted",
                  )}
                >
                  {counts[tab]}
                  <span className="sr-only"> {counts[tab] === 1 ? "post" : "posts"}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
