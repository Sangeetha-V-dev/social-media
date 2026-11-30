"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId } from "react";

import { focusRing } from "@/components/ui/styles";
import { getVisibleNavigation, isNavItemActive, type NavItemId } from "@/config/navigation";
import { routes } from "@/lib/constants/routes";
import type { Role } from "@/lib/dal/permissions";
import { cn } from "@/lib/utils/cn";

export type NavListProps = {
  workspaceSlug: string;
  /** Items the role cannot use are left out (UI convenience; pages re-check on the server). */
  role: Role;
  /** Icons only. Labels stay available to screen readers and as a hover title. */
  collapsed?: boolean;
  /** Real counts to show after a label, for example unread inbox items. Omit when unknown. */
  badges?: Partial<Record<NavItemId, number>>;
  /** Called when a link is followed, for example to close the drawer. */
  onNavigate?: () => void;
  /** Accessible name of the `<nav>` landmark. */
  label?: string;
  className?: string;
};

/** The grouped workspace links, used by the sidebar and by the mobile drawer. */
export function NavList({
  workspaceSlug,
  role,
  collapsed = false,
  badges,
  onNavigate,
  label = "Workspace",
  className,
}: NavListProps) {
  const pathname = usePathname();
  // The sidebar and the drawer can be in the document together, so ids must not repeat.
  const listId = useId();
  const workspaceRoutes = routes.workspace(workspaceSlug);
  const groups = getVisibleNavigation(role);

  return (
    <nav aria-label={label} className={cn("flex flex-col gap-4", className)}>
      {groups.map((group) => {
        const headingId = `${listId}-${group.id}`;
        return (
          <div key={group.id} className="flex flex-col gap-1">
            {group.label ? (
              <p
                id={headingId}
                className={cn(
                  "px-3 text-xs font-medium text-muted",
                  // Collapsed: the name stays for screen readers and a rule separates the groups.
                  collapsed && "sr-only",
                )}
              >
                {group.label}
              </p>
            ) : null}
            {group.label && collapsed ? (
              <div aria-hidden="true" className="mx-2 mb-1 h-px bg-border" />
            ) : null}
            <ul aria-labelledby={group.label ? headingId : undefined} className="flex flex-col gap-0.5">
              {group.items.map((item) => {
                const active = isNavItemActive(pathname, workspaceSlug, item.id);
                const count = badges?.[item.id];
                const Icon = item.icon;
                return (
                  <li key={item.id}>
                    <Link
                      href={item.href(workspaceRoutes)}
                      aria-current={active ? "page" : undefined}
                      title={collapsed ? item.label : undefined}
                      onClick={onNavigate}
                      className={cn(
                        "flex min-h-10 items-center gap-3 rounded-control px-3 text-sm font-medium motion-safe:transition-colors motion-safe:duration-150",
                        focusRing,
                        collapsed && "justify-center px-0",
                        active
                          ? "bg-primary-soft text-primary"
                          : "text-muted hover:bg-surface-2 hover:text-text",
                      )}
                    >
                      <Icon aria-hidden="true" className="size-4 shrink-0" />
                      <span className={cn("min-w-0 flex-1 truncate", collapsed && "sr-only")}>
                        {item.label}
                      </span>
                      {count !== undefined && count > 0 ? (
                        <>
                          {/* Read as "Inbox (3)"; adjacent inline text would run together. */}
                          <span className="sr-only"> ({count})</span>
                          {collapsed ? null : (
                            <span
                              aria-hidden="true"
                              className="rounded-full border border-border bg-surface-2 px-1.5 text-xs text-muted tabular-nums"
                            >
                              {count}
                            </span>
                          )}
                        </>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
