import { Heatmap } from "@/components/charts/heatmap";
import { Card, CardContent } from "@/components/ui/card";
import { WEEKDAYS } from "@/lib/prediction";
import { formatNumber, formatPercent } from "@/lib/utils/format";

import { formatHour } from "../format";
import { WEEKDAY_LABELS, type BestTimesDto } from "../types";

const HOURS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));
const ROWS = WEEKDAYS.map((weekday) => WEEKDAY_LABELS[weekday].slice(0, 3));

/**
 * Best time to post. Model estimates: the heatmap draws them in the estimate style and
 * cells with too few posts as "no data". Without a model the chart's own empty state says
 * "Not enough data yet"; no cell is filled in.
 */
export function BestTimePanel({ bestTimes }: { bestTimes: BestTimesDto | null }) {
  const empty: Array<Array<number | null>> = ROWS.map(() => HOURS.map(() => null));

  return (
    <Card data-best-times={bestTimes ? "ready" : "none"}>
      <CardContent className="flex flex-col gap-4">
        <Heatmap
          title="Best time to post"
          description={
            bestTimes
              ? `Typical engagement rate by weekday and hour in ${bestTimes.timeZone}, from ${formatNumber(bestTimes.sampleSize)} of this account’s posts. A cell with fewer than ${bestTimes.minPosts} posts is “no data”.`
              : undefined
          }
          headingLevel="h2"
          xLabel="Hour of day"
          yLabel="Weekday"
          valueLabel="Typical engagement rate"
          rows={ROWS}
          columns={HOURS}
          values={bestTimes?.values ?? empty}
          counts={bestTimes?.counts}
          estimate
          valueFormat="percent"
          colorIndex={2}
          emptyTitle="Not enough data yet"
          emptyDescription="The best-time grid appears when this account has enough measured posts. No time is suggested before that."
        />

        {bestTimes && bestTimes.top.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium text-text">
              Highest cells <span className="font-normal text-muted">(Estimate)</span>
            </h3>
            <ol className="flex flex-col gap-1 text-sm text-text">
              {bestTimes.top.map((slot) => (
                <li key={`${slot.weekday}-${slot.hour}`} className="tabular-nums">
                  {WEEKDAY_LABELS[slot.weekday]} {formatHour(slot.hour)} —{" "}
                  {formatPercent(slot.estimate, { maximumFractionDigits: 2 })}{" "}
                  <span className="text-muted">
                    ({formatNumber(slot.posts)} {slot.posts === 1 ? "post" : "posts"})
                  </span>
                </li>
              ))}
            </ol>
            <p className="text-xs text-muted">
              These are patterns in past posts, not promises. They show when this account’s posts did well, not why.
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
