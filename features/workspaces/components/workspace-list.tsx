import { ChevronRight } from "lucide-react";
import Link from "next/link";

import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { focusRing } from "@/components/ui/styles";
import { ROLE_LABELS } from "@/features/team/types";
import { routes } from "@/lib/constants/routes";
import { cn } from "@/lib/utils/cn";

import type { WorkspaceListItemDto } from "../types";

export type WorkspaceListProps = {
  workspaces: readonly WorkspaceListItemDto[];
};

/** The workspaces of the signed-in user. Each row opens the dashboard of that workspace. */
export function WorkspaceList({ workspaces }: WorkspaceListProps) {
  return (
    <ul className="flex flex-col gap-3">
      {workspaces.map((workspace) => (
        <li key={workspace.id}>
          <Link
            href={routes.workspace(workspace.slug).dashboard()}
            className={cn(
              "flex items-center gap-4 rounded-card border border-border bg-surface p-4 motion-safe:transition-colors motion-safe:duration-150 hover:bg-surface-2",
              focusRing,
            )}
          >
            <Avatar name={workspace.name} size="lg" aria-hidden="true" />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-sm font-medium wrap-anywhere text-text">{workspace.name}</span>
              <span className="font-mono text-xs wrap-anywhere text-muted">/w/{workspace.slug}</span>
            </span>
            <Badge variant={workspace.role === "owner" ? "primary" : "neutral"}>
              {ROLE_LABELS[workspace.role]}
            </Badge>
            <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
