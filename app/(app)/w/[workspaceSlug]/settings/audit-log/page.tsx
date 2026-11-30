import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/shared/page-header";
import {
  AuditFiltersSkeleton,
  AuditLogFilters,
  AuditLogList,
  AuditLogListSkeleton,
} from "@/features/audit/components/audit-log-list";
import { parseAuditCursor, parseAuditFilters } from "@/features/audit/schemas";
import { WidgetErrorBoundary } from "@/features/dashboard/components/widget-error-boundary";
import { JobHealthPanel, JobHealthSkeleton } from "@/features/settings/components/job-health-panel";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Audit log" };

/**
 * Who did what in this workspace, newest first, with filters and cursor pagination.
 * Owners and admins only: every other role gets the not-found page.
 */
export default async function AuditLogPage({
  params,
  searchParams,
}: PageProps<"/w/[workspaceSlug]/settings/audit-log">) {
  const { workspaceSlug } = await params;
  const { workspace } = await requireWorkspacePermission(workspaceSlug, "audit.read");
  const query = await searchParams;
  const filters = parseAuditFilters(query);
  const cursor = parseAuditCursor(query);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Audit log"
        description="A record of changes to this workspace. Entries cannot be edited or deleted, and are kept for 24 months."
        className="pb-0"
      />
      <Suspense fallback={<AuditFiltersSkeleton />}>
        <AuditLogFilters workspaceSlug={workspace.slug} filters={filters} />
      </Suspense>
      {/* The key shows the skeleton again while another page or filter loads. */}
      <Suspense key={JSON.stringify([filters, cursor])} fallback={<AuditLogListSkeleton />}>
        <AuditLogList workspaceSlug={workspace.slug} filters={filters} cursor={cursor} />
      </Suspense>
      <WidgetErrorBoundary title="Background jobs">
        <Suspense fallback={<JobHealthSkeleton />}>
          <JobHealthPanel workspaceSlug={workspace.slug} />
        </Suspense>
      </WidgetErrorBoundary>
    </div>
  );
}
