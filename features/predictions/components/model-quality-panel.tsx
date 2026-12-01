import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ConfidenceLabel } from "@/lib/prediction";
import { formatNumber, formatPercent, MISSING_VALUE } from "@/lib/utils/format";

import { formatDateTime, formatTargetValue } from "../format";
import { CONFIDENCE_TEXT, TARGET_LABELS, type ModelQualityDto } from "../types";

const CONFIDENCE_VARIANT: Record<ConfidenceLabel, BadgeVariant> = {
  low: "neutral",
  medium: "info",
  high: "success",
};

/** The one sentence shown when there is too little history. It carries the two post counts and nothing else. */
export function notEnoughDataText(quality: Exclude<ModelQualityDto, { status: "ready" }>): string {
  return quality.status === "insufficient_data"
    ? `Not enough data yet — ${quality.available} of ${quality.required} measured posts`
    : "Not enough data yet";
}

function Row({ term, children, hint }: { term: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="flex flex-col gap-0.5 border-t border-border py-3 first:border-t-0 first:pt-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
      <dt className="text-sm text-muted">
        {term}
        {hint ? <span className="block text-xs text-subtle">{hint}</span> : null}
      </dt>
      <dd className="text-sm font-medium text-text tabular-nums" data-quality-number="">
        {children}
      </dd>
    </div>
  );
}

function improvementText(improvement: number | null): string {
  if (improvement === null) return MISSING_VALUE;
  const share = formatPercent(Math.abs(improvement), { maximumFractionDigits: 1 });
  if (improvement > 0) return `${share} lower error than the baseline`;
  if (improvement < 0) return `${share} higher error than the baseline`;
  return "Same error as the baseline";
}

/**
 * Model quality. Every number comes from the stored evaluation of the active model
 * (measured on held-out posts by the training job). With too little history the panel
 * says so and shows no number.
 */
export function ModelQualityPanel({ quality, timeZone }: { quality: ModelQualityDto; timeZone: string }) {
  if (quality.status !== "ready") {
    return (
      <Card data-model-quality={quality.status}>
        <CardHeader>
          <CardTitle as="h2" className="text-base font-semibold">
            Model quality
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p className="text-sm font-medium text-text">{notEnoughDataText(quality)}</p>
          <p className="text-sm text-muted">
            {quality.status === "insufficient_data"
              ? "A measured post is a published post with numbers from the platform seven days after it went out. Until there are enough of them, no estimate and no accuracy figure is shown."
              : "This account has not been checked by the nightly training yet. An estimate needs published posts with numbers from the platform seven days after they went out; until then no estimate and no accuracy figure is shown."}
          </p>
        </CardContent>
      </Card>
    );
  }

  const target = quality.primaryTarget;
  return (
    <Card data-model-quality="ready">
      <CardHeader>
        <CardTitle as="h2" className="text-base font-semibold">
          Model quality
        </CardTitle>
        <Badge variant={CONFIDENCE_VARIANT[quality.confidenceLabel]}>{CONFIDENCE_TEXT[quality.confidenceLabel]}</Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted">
          Measured by the nightly training on posts the model had not seen (the newest fifth of this account’s posts).
          Main metric: {TARGET_LABELS[target].toLowerCase()}.
        </p>
        <dl>
          <Row term="Sample size" hint="Posts with 7-day numbers used for training">
            {formatNumber(quality.trainingSampleSize)} posts
            {quality.sampleSize !== quality.trainingSampleSize
              ? ` (${formatNumber(quality.sampleSize)} with the main metric)`
              : ""}
          </Row>
          <Row term="Measured error" hint={`Mean absolute error on ${formatNumber(quality.testSize)} held-out posts`}>
            {formatTargetValue(target, quality.mae)}
          </Row>
          <Row term="Naive baseline error" hint="Always predicting this account’s median">
            {formatTargetValue(target, quality.baselineMae)}
          </Row>
          <Row term="Compared with the baseline">{improvementText(quality.improvement)}</Row>
          <Row term="Range coverage" hint="How often the real value fell inside the range (target about 80%)">
            {formatPercent(quality.intervalCoverage, { maximumFractionDigits: 0 })}
          </Row>
          <Row term="Confidence" hint="From the sample size and the measured error">
            {CONFIDENCE_TEXT[quality.confidenceLabel]}
          </Row>
          <Row
            term="Last trained"
            hint={
              quality.trainingRange
                ? `Posts published ${quality.trainingRange.from} to ${quality.trainingRange.to}`
                : undefined
            }
          >
            {formatDateTime(quality.trainedAt, timeZone)} (version {quality.version})
          </Row>
        </dl>
        {quality.showsReliableEffect ? null : (
          <p
            role="note"
            className="rounded-control border border-warning bg-warning-soft px-3 py-2 text-sm text-text"
          >
            Timing and format show no reliable effect for this account yet: on held-out posts the model was not
            measurably better than always predicting the account’s median. Estimates stay close to that median.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
