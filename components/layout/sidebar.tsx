"use client";

import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { IconButton } from "@/components/ui/icon-button";
import type { NavItemId } from "@/config/navigation";
import type { Role } from "@/lib/dal/permissions";
import { cn } from "@/lib/utils/cn";

import { NavList } from "./nav-list";
import { serializeSidebarCollapsed } from "./sidebar-state";

export type SidebarProps = {
  workspaceSlug: string;
  role: Role;
  /** Value of the sidebar cookie read on the server, so the first paint has the right width. */
  defaultCollapsed?: boolean;
  /** Top slot: the workspace switcher. It can react to `group-data-[collapsed=true]/sidebar:`. */
  switcher?: ReactNode;
  /** Bottom slot shown only when expanded, for example the plan usage bar. */
  footer?: ReactNode;
  badges?: Partial<Record<NavItemId, number>>;
  className?: string;
};

/** Fixed navigation at `lg` and above. Below `lg` the same links are in `NavDrawer`. */
export function Sidebar({
  workspaceSlug,
  role,
  defaultCollapsed = false,
  switcher,
  footer,
  badges,
  className,
}: SidebarProps) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const navId = useId();

  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    document.cookie = serializeSidebarCollapsed(next);
  }

  return (
    <div
      data-collapsed={collapsed}
      className={cn(
        "group/sidebar sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-border bg-surface motion-safe:transition-[width] motion-safe:duration-200 lg:flex",
        collapsed ? "w-16" : "w-64",
        className,
      )}
    >
      {switcher ? (
        <div className="flex h-14 shrink-0 items-center border-b border-border px-3">{switcher}</div>
      ) : null}
      <div id={navId} className="min-h-0 flex-1 overflow-y-auto p-3">
        <NavList
          workspaceSlug={workspaceSlug}
          role={role}
          collapsed={collapsed}
          badges={badges}
        />
      </div>
      {footer && !collapsed ? (
        <div className="shrink-0 border-t border-border p-3">{footer}</div>
      ) : null}
      <div
        className={cn(
          "flex shrink-0 border-t border-border p-3",
          collapsed ? "justify-center" : "justify-end",
        )}
      >
        <IconButton
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          aria-controls={navId}
          onClick={toggle}
        >
          {collapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
        </IconButton>
      </div>
    </div>
  );
}
