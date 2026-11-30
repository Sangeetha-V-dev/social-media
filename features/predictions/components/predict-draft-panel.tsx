"use client";

import { useState, useTransition, type FormEvent } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { MEDIA_TYPES, type MediaType } from "@/lib/prediction/types";
import { formatNumber, formatPercent } from "@/lib/utils/format";

import { predictDraftAction } from "../actions";
import { formatTargetRange, formatTargetValue } from "../format";
import { DRAFT_TEXT_MAX } from "../schemas";
import { CONFIDENCE_TEXT, TARGET_LABELS, type DraftPredictionDto, type PredictionDto } from "../types";

const MEDIA_LABELS: Record<MediaType, string> = {
  none: "Text only",
  image: "One image",
  video: "Video",
  carousel: "Several images",
};

export type PredictDraftPanelProps = {
  workspaceSlug: string;
  account: { id: string; displayName: string };
  /** Workspace time zone the planned time is read in. */
  timeZone: string;
};

/** The one sentence for "no estimate": the two post counts when they are known, nothing else. */
export function insufficientText(result: Extract<DraftPredictionDto, { status: "insufficient_data" }>): string {
  return result.available === null
    ? "Not enough data yet"
    : `Not enough data yet — ${result.available} of ${result.required} measured posts`;
}

function Estimate({ prediction }: { prediction: PredictionDto }) {
  return (
    <div className="flex flex-col gap-3 rounded-card border border-dashed border-border-strong p-4" data-prediction="ready">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="info">Estimate</Badge>
        <Badge variant="neutral">{CONFIDENCE_TEXT[prediction.confidenceLabel]}</Badge>
        <span className="text-xs text-muted">
          Based on {formatNumber(prediction.sampleSize)} of this account’s posts
        </span>
      </div>
      <dl className="grid gap-3 sm:grid-cols-2">
        {prediction.metrics.map((metric) => (
          <div key={metric.key} className="flex flex-col gap-0.5">
            <dt className="text-sm text-muted">{TARGET_LABELS[metric.key]}</dt>
            <dd className="text-lg font-semibold text-text tabular-nums">
              {formatTargetValue(metric.key, metric.value)}
            </dd>
            <dd className="text-xs text-muted tabular-nums">
              {metric.value === null
                ? "Too few posts reported this metric"
                : metric.low === null || metric.high === null
                  ? "No measured range"
                  : `Likely range ${formatTargetRange(metric.key, metric.low, metric.high)}`}
            </dd>
          </div>
        ))}
      </dl>
      {prediction.highEngagementProbability !== null ? (
        <p className="text-sm text-text tabular-nums">
          Chance of landing in this account’s top quarter:{" "}
          {formatPercent(prediction.highEngagementProbability, { maximumFractionDigits: 0 })}{" "}
          <span className="text-muted">(Estimate)</span>
        </p>
      ) : null}
      {prediction.showsReliableEffect ? null : (
        <p className="text-sm text-muted">
          Timing and format show no reliable effect for this account yet, so this is close to its typical result.
        </p>
      )}
      <p className="text-xs text-muted">
        The range comes from the model’s errors on posts it had not seen; how often real results fell inside it is
        the “Range coverage” figure in the model quality panel. An estimate describes past patterns; it is not a
        promise.
      </p>
    </div>
  );
}

/**
 * "Predict" for a draft: asks the server for an estimate from the account's active model.
 * The answer is either an estimate (middle value, range, sample size, confidence label) or
 * "Not enough data yet" with no numbers.
 */
export function PredictDraftPanel({ workspaceSlug, account, timeZone }: PredictDraftPanelProps) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<DraftPredictionDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = String(form.get("text") ?? "");
    const mediaType = String(form.get("mediaType") ?? "none");
    const localDateTime = String(form.get("localDateTime") ?? "");

    startTransition(async () => {
      setError(null);
      setFieldErrors({});
      const response = await predictDraftAction(workspaceSlug, {
        socialAccountId: account.id,
        text,
        mediaType,
        ...(localDateTime ? { localDateTime: localDateTime.slice(0, 16) } : {}),
      });
      if (response.ok) {
        setResult(response.data);
      } else {
        setResult(null);
        setError(response.error.message);
        setFieldErrors(response.error.fieldErrors ?? {});
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="text-base font-semibold">
          Predict a draft
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted">
          An estimate for {account.displayName}, from this account’s own past posts only.
        </p>
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Field label="Post text" error={fieldErrors.text?.[0]} hint="Length, links and hashtags are read from the text.">
            <Textarea name="text" rows={4} maxLength={DRAFT_TEXT_MAX} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Media" error={fieldErrors.mediaType?.[0]}>
              <Select name="mediaType" defaultValue="none">
                {MEDIA_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {MEDIA_LABELS[type]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Planned time"
              hint={`In ${timeZone}. Leave empty for now.`}
              error={fieldErrors.localDateTime?.[0] ?? fieldErrors.publishAt?.[0]}
            >
              <Input type="datetime-local" name="localDateTime" />
            </Field>
          </div>
          <div>
            <Button type="submit" variant="primary" loading={pending}>
              Predict
            </Button>
          </div>
        </form>

        <div aria-live="polite" className="flex flex-col gap-3">
          {error ? (
            <p role="alert" className="rounded-control border border-danger bg-danger-soft px-3 py-2 text-sm text-text">
              {error}
            </p>
          ) : null}
          {result?.status === "insufficient_data" ? (
            <p className="rounded-control border border-border bg-surface-2 px-3 py-2 text-sm text-text" data-prediction="insufficient">
              {insufficientText(result)}. No estimate is shown until this account has enough measured posts.
            </p>
          ) : null}
          {result?.status === "ready" ? <Estimate prediction={result.prediction} /> : null}
        </div>
      </CardContent>
    </Card>
  );
}
