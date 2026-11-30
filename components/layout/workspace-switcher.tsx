"use client";

import { Check, ChevronsUpDown, LayoutGrid, Plus } from "lucide-react";

import { Avatar } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuLink,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { routes } from "@/lib/constants/routes";
import { cn } from "@/lib/utils/cn";

export type WorkspaceSwitcherItem = {
  id: string;
  name: string;
  slug: string;
  /** The caller's role in that workspace, shown next to the name. */
  role: string;
};

export type WorkspaceSwitcherProps = {
  current: { name: string; slug: string };
  /** Every workspace the user is an active member of, including the current one. */
  workspaces: readonly WorkspaceSwitcherItem[];
  className?: string;
};

/**
 * Current workspace with a menu of the user's other workspaces and a link to
 * create one. Inside a collapsed `Sidebar` only the workspace initials show.
 */
export function WorkspaceSwitcher({ current, workspaces, className }: WorkspaceSwitcherProps) {
  return (
    // DropdownMenu wraps its trigger in an inline-block; the selector makes it fill the row.
    <div className={cn("min-w-0 flex-1 [&>div]:block", className)}>
      <DropdownMenu
        triggerAriaLabel={`Switch workspace. Current workspace: ${current.name}`}
        triggerVariant="ghost"
        triggerClassName="h-10 w-full justify-start gap-2 px-2 group-data-[collapsed=true]/sidebar:justify-center group-data-[collapsed=true]/sidebar:px-0"
        className="w-64 max-w-[calc(100vw-2rem)]"
        trigger={
          <>
            <Avatar name={current.name} size="sm" aria-hidden="true" className="rounded-control" />
            <span className="min-w-0 flex-1 truncate text-left group-data-[collapsed=true]/sidebar:hidden">
              {current.name}
            </span>
            <ChevronsUpDown
              aria-hidden="true"
              className="shrink-0 text-muted group-data-[collapsed=true]/sidebar:hidden"
            />
          </>
        }
      >
        {workspaces.map((workspace) => {
          const isCurrent = workspace.slug === current.slug;
          return (
            <DropdownMenuLink
              key={workspace.id}
              href={routes.workspace(workspace.slug).dashboard()}
              className="whitespace-normal"
            >
              <Avatar name={workspace.name} size="sm" aria-hidden="true" className="rounded-control" />
              <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
              <span className="sr-only">, </span>
              <span className="shrink-0 text-xs text-muted capitalize">{workspace.role}</span>
              {isCurrent ? (
                <>
                  <Check aria-hidden="true" className="text-primary" />
                  <span className="sr-only"> (current workspace)</span>
                </>
              ) : null}
            </DropdownMenuLink>
          );
        })}
        {workspaces.length > 0 ? <DropdownMenuSeparator /> : null}
        <DropdownMenuLink href={routes.workspaces()} icon={<LayoutGrid />}>
          All workspaces
        </DropdownMenuLink>
        <DropdownMenuLink href={routes.onboarding()} icon={<Plus />}>
          Create workspace
        </DropdownMenuLink>
      </DropdownMenu>
    </div>
  );
}
