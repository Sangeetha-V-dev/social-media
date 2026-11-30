import { ChartColumn } from "lucide-react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { routes } from "@/lib/constants/routes";

import { buildKpis } from "../mappers";
import { getAnalyticsOverview, getPlatformComparison, listTopPosts } from "../queries";
import { daysInRange, formatRangeLabel } from "../schemas";
import type { AnalyticsRange } from "../types";

import { KpiRow } from "./kpi-row";
import { PlatformComparison } from "./platform-comparison";
import { TopPostsTable } from "./top-posts-table";
import { TrendCharts } from "./trend-charts";

type SectionProps = {
  workspaceSlug: string;
  range: AnalyticsRange;
  accountIds: readonly string[];
};

/**
 * KPI row, trends and platform comparison. Reads stored snapshots only: no platform is
 * called while the page renders. With no snapshot in the range it says so and shows no number.
 */
export async function AnalyticsOverview({
  workspaceSlug,
  range,
  accountIds,
  hasAccounts,
  canConnect,
}: SectionProps & { hasAccounts: boolean; canConnect: boolean }) {
  const [overview, platforms] = await Promise.all([
    getAnalyticsOverview(workspaceSlug, range, accountIds),
    getPlatformComparison(workspaceSlug, range, accountIds),
  ]);
  const rangeLabel = formatRangeLabel(range);

  if (overview.points.length === 0) {
    return (
      <EmptyState
        icon={<ChartColumn />}
        title="No analytics for this range yet"
        description={
          hasAccounts
            ? "No numbers have been stored for the selected accounts in these days. Numbers are read from each platform about once an hour after an account is connected; an account that needs to be reconnected is skipped."
            : "Connect a social account first. Its numbers appear here after the platform has reported them."
        }
        action={
          !hasAccounts && canConnect ? (
            <Link href={routes.workspace(workspaceSlug).accounts()} className={buttonVariants({ variant: "primary" })}>
              Open accounts
            </Link>
          ) : undefined
        }
      />
    );
  }

  const days = daysInRange(range);
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="analytics-kpis" className="flex flex-col gap-3">
        <h2 id="analytics-kpis" className="text-lg font-semibold text-text">
          Overview
        </h2>
        <KpiRow kpis={buildKpis(overview.points, days)} rangeLabel={rangeLabel} days={days} />
      </section>

      <section aria-labelledby="analytics-trends" className="flex flex-col gap-3">
        <h2 id="analytics-trends" className="text-lg font-semibold text-text">
          Trends
        </h2>
        <TrendCharts points={overview.points} days={days} rangeLabel={rangeLabel} />
      </section>

      <section aria-labelledby="analytics-platforms" className="flex flex-col gap-3">
        <h2 id="analytics-platforms" className="text-lg font-semibold text-text">
          Platform comparison
        </h2>
        <PlatformComparison platforms={platforms} rangeLabel={rangeLabel} />
      </section>
    </div>
  );
}

/** Top posts of the range. */
export async function AnalyticsTopPosts({ workspaceSlug, range, accountIds, timeZone }: SectionProps & { timeZone: string }) {
  const top = await listTopPosts(workspaceSlug, range, accountIds);
  return <TopPostsTable workspaceSlug={workspaceSlug} timeZone={timeZone} top={top} rangeLabel={formatRangeLabel(range)} />;
}
