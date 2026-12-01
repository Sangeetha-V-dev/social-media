import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/shared/page-header";
import { PermissionGate } from "@/components/shared/permission-gate";
import { AnalyticsFilters } from "@/features/analytics/components/analytics-filters";
import { AnalyticsOverview, AnalyticsTopPosts } from "@/features/analytics/components/analytics-overview";
import { AnalyticsOverviewSkeleton, TopPostsSkeleton } from "@/features/analytics/components/analytics-skeleton";
import { ExportButton } from "@/features/analytics/components/export-button";
import { listAnalyticsAccounts } from "@/features/analytics/queries";
import { analyticsExportUrl, parseAnalyticsSearchParams, utcDay } from "@/features/analytics/schemas";
import { can } from "@/lib/dal/permissions";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Analytics" };

/**
 * Stored platform numbers for a date range and an account filter (both in the address).
 * The page reads `analytics_snapshots` only; it never calls a platform while it renders.
 */
export default async function AnalyticsPage({
  params,
  searchParams,
}: PageProps<"/w/[workspaceSlug]/analytics">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  const { workspace, role } = await requireWorkspacePermission(workspaceSlug, "analytics.read");

  const now = new Date();
  const filters = parseAnalyticsSearchParams(await searchParams, now);
  const accounts = await listAnalyticsAccounts(workspace.slug);
  const { range, accountIds } = filters;
  const filterKey = `${range.from}:${range.to}:${accountIds.join(",")}`;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Analytics"
        description="Numbers as each platform reported them, stored once an hour. A metric a platform does not report is shown as “—”, never as 0."
        className="pb-0"
        actions={
          <PermissionGate role={role} permission="analytics.export">
            <ExportButton
              href={analyticsExportUrl(workspace.slug, range, accountIds)}
              fileName={`analytics-${workspace.slug}-${range.from}_${range.to}.csv`}
            />
          </PermissionGate>
        }
      />

      <AnalyticsFilters
        workspaceSlug={workspace.slug}
        range={range}
        accountIds={accountIds}
        accounts={accounts}
        today={utcDay(now)}
        now={now}
      />

      {filters.corrected ? (
        <p role="status" className="rounded-control border border-warning bg-warning-soft px-3 py-2 text-sm text-text">
          The date range or account filter in the address could not be used, so the default is shown: the last 28
          days.
        </p>
      ) : null}

      <Suspense key={`overview:${filterKey}`} fallback={<AnalyticsOverviewSkeleton />}>
        <AnalyticsOverview
          workspaceSlug={workspace.slug}
          range={range}
          accountIds={accountIds}
          hasAccounts={accounts.length > 0}
          canConnect={can(role, "accounts.connect")}
        />
      </Suspense>

      <section aria-labelledby="analytics-top-posts" className="flex flex-col gap-3">
        <h2 id="analytics-top-posts" className="text-lg font-semibold text-text">
          Top posts
        </h2>
        <Suspense key={`posts:${filterKey}`} fallback={<TopPostsSkeleton />}>
          <AnalyticsTopPosts
            workspaceSlug={workspace.slug}
            range={range}
            accountIds={accountIds}
            timeZone={workspace.timezone}
          />
        </Suspense>
      </section>
    </div>
  );
}
