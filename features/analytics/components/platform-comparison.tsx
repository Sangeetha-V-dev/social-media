import { BarChart } from "@/components/charts/bar-chart";
import { PlatformIcon, platformName } from "@/components/shared/platform-icon";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatNumber, formatPercent } from "@/lib/utils/format";

import type { PlatformComparisonDto } from "../types";

/**
 * One row per platform in the selection. Interactions are compared in the chart because
 * every platform reports at least one of them; the table underneath has each metric as the
 * platform reported it, with "—" where it reported nothing.
 */
export function PlatformComparison({ platforms, rangeLabel }: { platforms: readonly PlatformComparisonDto[]; rangeLabel: string }) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-6">
        <BarChart
          title="Interactions by platform"
          description={`${rangeLabel}. Likes + comments + shares + saves that each platform reported.`}
          headingLevel="h3"
          xLabel="Platform"
          yLabel="Interactions"
          data={platforms.map((item) => ({ label: platformName(item.platform), value: item.interactions }))}
          colorIndex={1}
          emptyTitle="No interactions to compare"
          emptyDescription="None of the platforms in the selection reported interactions for these days."
        />

        <Table>
          <TableCaption>Metrics by platform, {rangeLabel}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Platform</TableHead>
              <TableHead className="text-right">Accounts</TableHead>
              <TableHead className="text-right">Days with data</TableHead>
              <TableHead className="text-right">Impressions</TableHead>
              <TableHead className="text-right">Views</TableHead>
              <TableHead className="text-right">Reach</TableHead>
              <TableHead className="text-right">Interactions</TableHead>
              <TableHead className="text-right">Engagement rate</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {platforms.map((item) => (
              <TableRow key={item.platform}>
                <TableCell label="Platform">
                  <span className="inline-flex items-center gap-2">
                    <PlatformIcon platform={item.platform} size="sm" decorative />
                    {platformName(item.platform)}
                  </span>
                </TableCell>
                <TableCell label="Accounts" className="tabular-nums md:text-right">
                  {formatNumber(item.accountCount)}
                </TableCell>
                <TableCell label="Days with data" className="tabular-nums md:text-right">
                  {formatNumber(item.daysReporting)}
                </TableCell>
                <TableCell label="Impressions" className="tabular-nums md:text-right">
                  {formatNumber(item.totals.impressions)}
                </TableCell>
                <TableCell label="Views" className="tabular-nums md:text-right">
                  {formatNumber(item.totals.views)}
                </TableCell>
                <TableCell label="Reach" className="tabular-nums md:text-right">
                  {formatNumber(item.totals.reach)}
                </TableCell>
                <TableCell label="Interactions" className="tabular-nums md:text-right">
                  {formatNumber(item.interactions)}
                </TableCell>
                <TableCell label="Engagement rate" className="tabular-nums md:text-right">
                  {formatPercent(item.engagementRate, { maximumFractionDigits: 2 })}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="text-xs text-muted">“—” means the platform did not report the metric. It does not mean zero.</p>
      </CardContent>
    </Card>
  );
}
