import { useId } from "react";

import { PlatformIcon, platformName } from "@/components/shared/platform-icon";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatInTimeZone } from "@/lib/utils/timezone";

import {
  attemptExplanation,
  attemptHeadline,
  formatDuration,
  jobSummary,
  triggerLabel,
  type AttemptTone,
} from "../attempt-text";
import type { VariantPublishingDto } from "../types";
import { RetryVariantButton, VerificationPanel } from "./publishing-controls";

export type AttemptHistoryProps = {
  workspaceSlug: string;
  /** Workspace time zone: every time is shown in it. */
  timezone: string;
  variants: VariantPublishingDto[];
  /** The role holds `posts.publish`: Retry and the verification choices are shown. */
  canPublish: boolean;
};

const TONE_VARIANTS: Record<AttemptTone, BadgeVariant> = {
  success: "success",
  info: "info",
  warning: "warning",
  danger: "danger",
};

/**
 * Publishing history of a post, one card per target: where its job stands, what a person can
 * do now (retry, or settle an unknown outcome), and every attempt in plain language.
 * Messages that came from a platform are untrusted and rendered as text only.
 */
export function AttemptHistory({ workspaceSlug, timezone, variants, canPublish }: AttemptHistoryProps) {
  // Next.js keeps the previous page in the document: a fixed id would not be unique.
  const headingId = useId();
  const formatTime = (iso: string) => formatInTimeZone(new Date(iso), timezone);
  const active = variants.filter((variant) => variant.job !== null || variant.attempts.length > 0);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div>
        <h2 id={headingId} className="text-lg font-semibold text-text">
          Publishing history
        </h2>
        <p className="text-sm text-muted">Every try to publish this post, newest first. Times are in {timezone}.</p>
      </div>

      {active.length === 0 ? (
        <p className="rounded-card border border-dashed border-border-strong px-4 py-8 text-center text-sm text-muted">
          This post has not been scheduled or published yet, so there is nothing to show.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {active.map((variant) => {
            const targetName = `${platformName(variant.platform)} (${variant.accountName ?? "account no longer available"})`;
            return (
              <li key={variant.variantId}>
                <Card>
                  <CardHeader>
                    <div className="flex min-w-0 items-center gap-2">
                      <PlatformIcon platform={variant.platform} decorative />
                      <CardTitle as="h3" className="min-w-0 truncate">
                        {targetName}
                      </CardTitle>
                    </div>
                    {canPublish && variant.status === "failed" ? (
                      <RetryVariantButton workspaceSlug={workspaceSlug} variantId={variant.variantId} targetName={targetName} />
                    ) : null}
                  </CardHeader>
                  <CardContent className="flex flex-col gap-3">
                    {variant.job ? <p className="text-sm text-text">{jobSummary(variant.job, formatTime)}</p> : null}

                    {variant.status === "needs_verification" ? (
                      canPublish ? (
                        <VerificationPanel workspaceSlug={workspaceSlug} variantId={variant.variantId} targetName={targetName} />
                      ) : (
                        <p className="rounded-control border border-warning bg-warning-soft px-3 py-2 text-sm text-text">
                          An editor has to check the account and say whether the post is there.
                        </p>
                      )
                    ) : null}

                    {variant.attempts.length === 0 ? (
                      <p className="text-sm text-muted">Nothing has been sent to the platform yet.</p>
                    ) : (
                      <ol className="flex flex-col divide-y divide-border border-t border-border" aria-label={`Attempts for ${targetName}`}>
                        {variant.attempts.map((attempt) => {
                          const headline = attemptHeadline(attempt.status);
                          const explanation = attemptExplanation(attempt);
                          const duration = formatDuration(attempt.durationMs);
                          const reference = [
                            attempt.httpStatus !== null ? `HTTP ${attempt.httpStatus}` : null,
                            attempt.errorCode ? `code ${attempt.errorCode}` : null,
                          ].filter((part) => part !== null);
                          return (
                            <li key={attempt.id} className="flex flex-col gap-1 py-3">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                <Badge variant={TONE_VARIANTS[headline.tone]}>{headline.label}</Badge>
                                <span className="text-sm text-text">
                                  {formatTime(attempt.startedAt)}, {triggerLabel(attempt.trigger)}
                                </span>
                                {duration ? <span className="text-xs text-muted tabular-nums">took {duration}</span> : null}
                              </div>
                              {explanation ? <p className="text-sm text-text">{explanation}</p> : null}
                              {attempt.errorMessage && attempt.status !== "succeeded" ? (
                                <p className="text-sm wrap-anywhere text-muted">
                                  <span className="font-medium">The platform said: </span>
                                  {attempt.errorMessage}
                                </p>
                              ) : null}
                              {reference.length > 0 ? (
                                <p className="text-xs text-muted">Reference for support: {reference.join(", ")}</p>
                              ) : null}
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
