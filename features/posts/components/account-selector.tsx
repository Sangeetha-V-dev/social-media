"use client";

import Link from "next/link";

import { PlatformIcon, platformName } from "@/components/shared/platform-icon";
import { StatusBadge } from "@/components/shared/status-badge";
import { Badge } from "@/components/ui/badge";
import { focusRing } from "@/components/ui/styles";
import { routes } from "@/lib/constants/routes";
import { cn } from "@/lib/utils/cn";

import type { PublishTargetDto } from "../types";

export type AccountSelectorProps = {
  workspaceSlug: string;
  targets: readonly PublishTargetDto[];
  selectedIds: readonly string[];
  onToggle: (accountId: string) => void;
  /** A scheduled post keeps its accounts: the checkboxes are read-only. */
  locked?: boolean;
};

/** Checkbox list of the connected accounts a post can go to. */
export function AccountSelector({ workspaceSlug, targets, selectedIds, onToggle, locked = false }: AccountSelectorProps) {
  if (targets.length === 0) {
    return (
      <div className="rounded-card border border-dashed border-border-strong px-4 py-6 text-center text-sm text-muted">
        <p className="font-medium text-text">No connected accounts</p>
        <p className="mt-1">
          Connect a social account before choosing where this post goes. You can still write and save the draft.
        </p>
        <Link
          href={routes.workspace(workspaceSlug).accounts()}
          className={cn("mt-2 inline-flex min-h-6 items-center rounded-xs text-primary underline-offset-4 hover:underline", focusRing)}
        >
          Go to accounts
        </Link>
      </div>
    );
  }

  return (
    <fieldset className="flex flex-col gap-2" disabled={locked}>
      <legend className="pb-2 text-sm font-medium text-text">Accounts</legend>
      {locked ? (
        <p className="text-xs text-muted">The accounts of a scheduled post cannot be changed. Cancel the schedule first.</p>
      ) : null}
      <ul className="grid gap-2 sm:grid-cols-2">
        {targets.map((target) => {
          const selected = selectedIds.includes(target.accountId);
          const disabled = !target.available && !selected;
          return (
            <li key={target.accountId}>
              <label
                className={cn(
                  "flex min-h-11 cursor-pointer items-center gap-3 rounded-control border border-border bg-surface px-3 py-2 text-sm text-text hover:bg-surface-2",
                  "has-checked:border-primary has-checked:bg-primary-soft has-disabled:cursor-not-allowed has-disabled:opacity-60",
                  "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring",
                )}
              >
                <input
                  type="checkbox"
                  checked={selected}
                  disabled={disabled}
                  onChange={() => onToggle(target.accountId)}
                  className="size-4 shrink-0 cursor-pointer rounded-xs accent-primary outline-hidden disabled:cursor-not-allowed"
                />
                <PlatformIcon platform={target.platform} size="sm" decorative />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">{target.displayName}</span>
                  <span className="truncate text-xs text-muted">
                    {platformName(target.platform)}
                    {target.username ? ` · @${target.username.replace(/^@/, "")}` : ""}
                  </span>
                </span>
                {!target.available ? (
                  <Badge>Not available</Badge>
                ) : target.status === "active" ? null : target.status === "error" ? (
                  <Badge variant="danger">Error</Badge>
                ) : (
                  <StatusBadge domain="social_account" status={target.status} />
                )}
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
