import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TARGET_KEYS } from "@/lib/prediction";
import { formatNumber } from "@/lib/utils/format";

import { formatDateTime, formatTargetValue } from "../format";
import { CONFIDENCE_TEXT, TARGET_LABELS, type LiveErrorDto, type RecentPredictionDto } from "../types";

export type RecentPredictionsProps = {
  predictions: readonly RecentPredictionDto[];
  liveError: LiveErrorDto;
  timeZone: string;
};

/**
 * Stored estimates next to the real result, once the job has filled it in (seven days after
 * the post was published). Estimates and real values are in separate, labelled columns.
 */
export function RecentPredictions({ predictions, liveError, timeZone }: RecentPredictionsProps) {
  const measured = TARGET_KEYS.flatMap((key) => {
    const error = liveError.mae[key];
    return error ? [{ key, ...error }] : [];
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="text-base font-semibold">
          Past estimates and real results
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {predictions.length === 0 ? (
          <p className="text-sm text-muted">
            No estimate has been stored for this account yet. Estimates made with “Predict” are listed here, and
            their real result is added seven days after the post is published.
          </p>
        ) : (
          <>
            {measured.length === 0 ? (
              <p className="text-sm text-muted">
                None of the listed estimates has a real result yet, so no real-world error can be shown. A real
                result is added seven days after a predicted post is published.
              </p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm text-text">
                {measured.map((item) => (
                  <li key={item.key} className="tabular-nums">
                    {TARGET_LABELS[item.key]}: mean error {formatTargetValue(item.key, item.value)} over{" "}
                    {formatNumber(item.count)} {item.count === 1 ? "estimate" : "estimates"} with a real result
                  </li>
                ))}
              </ul>
            )}
            <Table>
              <TableCaption>Stored estimates and real results</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Made</TableHead>
                  <TableHead>Confidence</TableHead>
                  <TableHead className="text-right">Engagement rate (Estimate)</TableHead>
                  <TableHead className="text-right">Engagement rate (Real)</TableHead>
                  <TableHead className="text-right">Impressions or views (Estimate)</TableHead>
                  <TableHead className="text-right">Impressions or views (Real)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {predictions.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell label="Made" className="whitespace-nowrap">
                      {formatDateTime(row.createdAt, timeZone)}
                    </TableCell>
                    <TableCell label="Confidence">{CONFIDENCE_TEXT[row.confidenceLabel]}</TableCell>
                    <TableCell label="Engagement rate (Estimate)" className="text-muted tabular-nums italic md:text-right">
                      {formatTargetValue("engagement_rate", row.expected.engagement_rate)}
                    </TableCell>
                    <TableCell label="Engagement rate (Real)" className="tabular-nums md:text-right">
                      {row.actual ? formatTargetValue("engagement_rate", row.actual.engagement_rate) : "Not known yet"}
                    </TableCell>
                    <TableCell label="Impressions or views (Estimate)" className="text-muted tabular-nums italic md:text-right">
                      {formatTargetValue("impressions", row.expected.impressions)}
                    </TableCell>
                    <TableCell label="Impressions or views (Real)" className="tabular-nums md:text-right">
                      {row.actual ? formatTargetValue("impressions", row.actual.impressions) : "Not known yet"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </>
        )}
      </CardContent>
    </Card>
  );
}
