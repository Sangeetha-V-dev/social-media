"use client";

import { Ellipsis } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { getMobileTabs, isNavItemActive, MOBILE_PRIMARY_TAB_ID } from "@/config/navigation";
import { routes } from "@/lib/constants/routes";
import type { Role } from "@/lib/dal/permissions";
import { cn } from "@/lib/utils/cn";

import { useNavDrawer } from "./nav-drawer";

const TAB_CLASSES =
  "flex min-h-14 w-full cursor-pointer flex-col items-center justify-center gap-0.5 rounded-control text-xs font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

const ICON_SLOT = "flex h-7 w-12 items-center justify-center rounded-full [&_svg]:size-5";

export type MobileNavProps = {
  workspaceSlug: string;
  role: Role;
  className?: string;
};

/**
 * Bottom tab bar below `md`: Dashboard, Calendar, Create (primary), Inbox, More.
 * "More" opens the navigation drawer. Tabs the role cannot use are left out.
 * Must be rendered inside `NavDrawerProvider`.
 */
export function MobileNav({ workspaceSlug, role, className }: MobileNavProps) {
  const pathname = usePathname();
  const { open, openDrawer } = useNavDrawer();
  const workspaceRoutes = routes.workspace(workspaceSlug);
  const tabs = getMobileTabs(role);

  return (
    <nav
      aria-label="Quick navigation"
      className={cn(
        "fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden",
        className,
      )}
    >
      <ul className="mx-auto flex max-w-md items-stretch px-1">
        {tabs.map((tab) => {
          const active = isNavItemActive(pathname, workspaceSlug, tab.id);
          const primary = tab.id === MOBILE_PRIMARY_TAB_ID;
          const Icon = tab.icon;
          return (
            <li key={tab.id} className="min-w-0 flex-1">
              <Link
                href={tab.href(workspaceRoutes)}
                aria-current={active ? "page" : undefined}
                className={cn(TAB_CLASSES, active ? "text-primary" : "text-muted")}
              >
                <span
                  className={cn(
                    ICON_SLOT,
                    primary && "bg-primary text-primary-fg",
                    !primary && active && "bg-primary-soft",
                  )}
                >
                  <Icon aria-hidden="true" />
                </span>
                <span className="max-w-full truncate px-1">{tab.label}</span>
              </Link>
            </li>
          );
        })}
        <li className="min-w-0 flex-1">
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={openDrawer}
            className={cn(TAB_CLASSES, "text-muted")}
          >
            <span className={ICON_SLOT}>
              <Ellipsis aria-hidden="true" />
            </span>
            <span className="max-w-full truncate px-1">More</span>
          </button>
        </li>
      </ul>
    </nav>
  );
}
