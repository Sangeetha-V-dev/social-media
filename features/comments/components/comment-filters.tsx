"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useTransition } from "react";

import { FilterBar } from "@/components/shared/filter-bar";
import { platformName } from "@/components/shared/platform-icon";
import { buttonVariants } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { routes } from "@/lib/constants/routes";

import {
  COMMENT_SENTIMENTS,
  COMMENT_SENTIMENT_LABELS,
  SENTIMENT_UNLABELLED,
  type CommentAccountDto,
  type CommentFilters,
  type CommentStatusFilter,
} from "../types";

const STATUS_OPTIONS: ReadonlyArray<{ value: CommentStatusFilter; label: string }> = [
  { value: "active", label: "All open" },
  { value: "new", label: "New" },
  { value: "read", label: "Read" },
  { value: "replied", label: "Replied" },
  { value: "archived", label: "Archived" },
];

export type CommentFiltersBarProps = {
  workspaceSlug: string;
  accounts: readonly CommentAccountDto[];
  filters: CommentFilters;
};

/** Account, sentiment and status filters. The choice lives in the URL, so it can be shared and reloaded. */
export function CommentFiltersBar({ workspaceSlug, accounts, filters }: CommentFiltersBarProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const accountId = useId();
  const sentimentId = useId();
  const statusId = useId();

  const hasFilters = Boolean(filters.accountId || filters.sentiment || (filters.status && filters.status !== "active"));

  function apply(next: CommentFilters) {
    const href = routes.workspace(workspaceSlug).comments({
      account: next.accountId,
      sentiment: next.sentiment,
      status: next.status === "active" ? undefined : next.status,
    });
    // A new filter starts from the first page and closes an open comment.
    startTransition(() => router.push(href));
  }

  return (
    <FilterBar
      label="Filter comments"
      className={pending ? "opacity-70" : undefined}
      actions={
        hasFilters ? (
          <Link href={routes.workspace(workspaceSlug).comments()} className={buttonVariants({ variant: "ghost", size: "sm" })}>
            Clear filters
          </Link>
        ) : null
      }
    >
      <div className="flex min-w-44 flex-col gap-1.5">
        <label htmlFor={accountId} className="text-xs font-medium text-muted">
          Account
        </label>
        <Select
          id={accountId}
          value={filters.accountId ?? ""}
          onChange={(event) => apply({ ...filters, accountId: event.target.value || undefined })}
        >
          <option value="">All accounts</option>
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {`${account.displayName} (${platformName(account.platform)})`}
            </option>
          ))}
        </Select>
      </div>

      <div className="flex min-w-40 flex-col gap-1.5">
        <label htmlFor={sentimentId} className="text-xs font-medium text-muted">
          Sentiment
        </label>
        <Select
          id={sentimentId}
          value={filters.sentiment ?? ""}
          onChange={(event) => {
            const value = event.target.value;
            const sentiment =
              value === SENTIMENT_UNLABELLED
                ? SENTIMENT_UNLABELLED
                : COMMENT_SENTIMENTS.find((option) => option === value);
            apply({ ...filters, sentiment });
          }}
        >
          <option value="">Any sentiment</option>
          {COMMENT_SENTIMENTS.map((sentiment) => (
            <option key={sentiment} value={sentiment}>
              {COMMENT_SENTIMENT_LABELS[sentiment]}
            </option>
          ))}
          <option value={SENTIMENT_UNLABELLED}>Not labelled yet</option>
        </Select>
      </div>

      <div className="flex min-w-36 flex-col gap-1.5">
        <label htmlFor={statusId} className="text-xs font-medium text-muted">
          Status
        </label>
        <Select
          id={statusId}
          value={filters.status ?? "active"}
          onChange={(event) => {
            const status = STATUS_OPTIONS.find((option) => option.value === event.target.value)?.value;
            apply({ ...filters, status });
          }}
        >
          {STATUS_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>
    </FilterBar>
  );
}
