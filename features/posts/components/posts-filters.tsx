import Link from "next/link";

import { FilterBar } from "@/components/shared/filter-bar";
import { platformName } from "@/components/shared/platform-icon";
import { buttonVariants } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { routes } from "@/lib/constants/routes";

import type { PostAuthorDto, PostFilters, PublishTargetDto } from "../types";

export type PostsFiltersFormProps = {
  workspaceSlug: string;
  filters: PostFilters;
  accounts: readonly PublishTargetDto[];
  authors: readonly PostAuthorDto[];
  /** Shown next to the date fields: dates are days in the workspace's time zone. */
  timezone: string;
};

/** Search, account, author and date filters as a GET form: the filters live in the URL. */
export function PostsFiltersForm({ workspaceSlug, filters, accounts, authors, timezone }: PostsFiltersFormProps) {
  const workspaceRoutes = routes.workspace(workspaceSlug);
  const active = Boolean(filters.search || filters.accountId || filters.authorId || filters.from || filters.to);

  return (
    <form action={workspaceRoutes.posts()} method="get" role="search" aria-label="Search posts">
      {filters.tab && filters.tab !== "all" ? <input type="hidden" name="tab" value={filters.tab} /> : null}
      <FilterBar
        label="Filter posts"
        actions={
          <>
            {active ? (
              <Link
                href={workspaceRoutes.posts({ tab: filters.tab === "all" ? undefined : filters.tab })}
                className={buttonVariants({ variant: "ghost", size: "md" })}
              >
                Clear filters
              </Link>
            ) : null}
            <button type="submit" className={buttonVariants({ variant: "secondary", size: "md" })}>
              Apply filters
            </button>
          </>
        }
      >
        <Field label="Search title and text" className="w-full sm:w-56">
          <Input type="search" name="search" defaultValue={filters.search ?? ""} maxLength={100} />
        </Field>
        <Field label="Account" className="w-full sm:w-48">
          <Select name="accountId" defaultValue={filters.accountId ?? ""}>
            <option value="">All accounts</option>
            {accounts.map((account) => (
              <option key={account.accountId} value={account.accountId}>
                {platformName(account.platform)} · {account.displayName}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Author" className="w-full sm:w-44">
          <Select name="authorId" defaultValue={filters.authorId ?? ""}>
            <option value="">Everyone</option>
            {authors.map((author) => (
              <option key={author.id} value={author.id}>
                {author.name ?? "Unnamed member"}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Created from" hint={timezone} className="w-full sm:w-40">
          <Input type="date" name="from" defaultValue={filters.from ?? ""} />
        </Field>
        <Field label="Created to" hint={timezone} className="w-full sm:w-40">
          <Input type="date" name="to" defaultValue={filters.to ?? ""} />
        </Field>
      </FilterBar>
    </form>
  );
}
