import { LineChart } from "@/components/charts/line-chart";
import { Card, CardContent } from "@/components/ui/card";

import { buildTrendSeries } from "../mappers";
import type { MetricKey, TimeseriesPointDto } from "../types";

const AUDIENCE: readonly MetricKey[] = ["impressions", "views", "reach"];
const INTERACTIONS: readonly MetricKey[] = ["likes", "comments_count", "shares", "saves"];

export type TrendChartsProps = {
  points: readonly TimeseriesPointDto[];
  /** Every day of the range, so days without a snapshot are drawn as gaps. */
  days: readonly string[];
  rangeLabel: string;
};

/**
 * Daily trends. Measured data only: solid lines. A day or a metric without a value is a gap
 * in the line and "—" in the table view, never 0.
 */
export function TrendCharts({ points, days, rangeLabel }: TrendChartsProps) {
  const categories = [...days];
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card>
        <CardContent>
          <LineChart
            title="Audience per day"
            description={`${rangeLabel}. Platforms report impressions, views or reach; not all report each one.`}
            headingLevel="h3"
            xLabel="Day (UTC)"
            yLabel="Count"
            categories={categories}
            series={buildTrendSeries(points, days, AUDIENCE)}
            emptyTitle="No audience numbers in this range"
            emptyDescription="None of the selected accounts reported impressions, views or reach for these days."
          />
        </CardContent>
      </Card>
      <Card>
        <CardContent>
          <LineChart
            title="Interactions per day"
            description={`${rangeLabel}. Likes, comments, shares and saves as each platform reported them.`}
            headingLevel="h3"
            xLabel="Day (UTC)"
            yLabel="Count"
            categories={categories}
            series={buildTrendSeries(points, days, INTERACTIONS)}
            emptyTitle="No interaction numbers in this range"
            emptyDescription="None of the selected accounts reported likes, comments, shares or saves for these days."
          />
        </CardContent>
      </Card>
    </div>
  );
}
