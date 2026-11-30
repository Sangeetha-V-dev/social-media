import { ScrollText } from "lucide-react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { routes } from "@/lib/constants/routes";
import { requireWorkspacePermission } from "@/lib/dal/workspace";
import { formatInTimeZone } from "@/lib/utils/timezone";

import { listActivityLogs, listAuditActors } from "../queries";
import { auditFiltersToQuery, hasAuditFilters, type AuditFilters } from "../schemas";
import { AuditFilterBar } from "./audit-filter-bar";
import { AuditLogTable, type AuditLogRow } from "./audit-log-table";

export type AuditLogListProps = {
  workspaceSlug: string;
  filters: AuditFilters;
  /** Raw cursor from the URL, already checked for shape. */
  cursor?: string;
};

/** Filter controls with the member list for the "Person" filter. Owners and admins only. */
export async function AuditLogFilters({ workspaceSlug, filters }: Omit<AuditLogListProps, "cursor">) {
  const { workspace } = await requireWorkspacePermission(workspaceSlug, "audit.read");
  // Without the member list the other filters still work.
  const actors = await listAuditActors(workspaceSlug).catch(() => null);

  return (
    <AuditFilterBar
      baseHref={routes.workspace(workspace.slug).settings.auditLog()}
      filters={filters}
      actors={actors}
      timeZone={workspace.timezone}
    />
  );
}

/** One page of the audit log with "Previous / Next". Owners and admins only. */
export async function AuditLogList({ workspaceSlug, filters, cursor }: AuditLogListProps) {
  const { workspace } = await requireWorkspacePermission(workspaceSlug, "audit.read");
  const page = await listActivityLogs(workspaceSlug, filters, cursor);
  const auditLog = routes.workspace(workspace.slug).settings.auditLog;

  if (page.items.length === 0) {
    const filtered = hasAuditFilters(filters);
    return (
      <EmptyState
        icon={<ScrollText />}
        title={filtered || cursor ? "No entries match" : "No activity has been recorded yet"}
        description={
          filtered
            ? "Change or clear the filters to see more of the log."
            : cursor
              ? "There is nothing on this page of the log."
              : "Changes to the workspace, its team, accounts and posts will be listed here."
        }
        action={
          filtered || cursor ? (
            <Link href={auditLog()} className={buttonVariants({ variant: "secondary" })}>
              {filtered ? "Clear filters" : "Back to the newest entries"}
            </Link>
          ) : undefined
        }
      />
    );
  }

  const rows: AuditLogRow[] = page.items.map((item) => ({
    ...item,
    createdAtLabel: formatInTimeZone(new Date(item.createdAt), workspace.timezone, {
      dateStyle: "medium",
      timeStyle: "medium",
    }),
  }));

  return (
    <div className="flex flex-col gap-4">
      <AuditLogTable rows={rows} timeZone={workspace.timezone} />
      <Pagination
        label="Audit log pages"
        summary={`${rows.length} ${rows.length === 1 ? "entry" : "entries"} on this page, newest first.`}
        previousHref={
          page.previousCursor ? auditLog(auditFiltersToQuery(filters, page.previousCursor)) : undefined
        }
        nextHref={page.nextCursor ? auditLog(auditFiltersToQuery(filters, page.nextCursor)) : undefined}
      />
    </div>
  );
}

export function AuditFiltersSkeleton() {
  return (
    <div aria-hidden="true" className="flex flex-wrap items-end gap-3">
      {Array.from({ length: 5 }, (_, index) => (
        <div key={index} className="flex w-full flex-col gap-1.5 sm:w-44">
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-9" />
        </div>
      ))}
    </div>
  );
}

export function AuditLogListSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-3">
      <span className="sr-only" role="status">
        Loading the audit log
      </span>
      <Skeleton className="h-10 rounded-card" />
      {Array.from({ length: 8 }, (_, index) => (
        <Skeleton key={index} className="h-12 rounded-card" />
      ))}
    </div>
  );
}
