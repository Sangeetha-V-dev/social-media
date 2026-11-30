import type { AttemptStatus, AttemptTrigger, JobStatus, PublishingAttemptDto, VariantPublishingDto } from "./types";

/**
 * Plain-language wording for publishing attempts and jobs. Pure and client-safe.
 * Platform codes and HTTP statuses are shown separately as a reference; these sentences are
 * what a person reads first.
 */

const CATEGORY_REASONS: Readonly<Record<string, string>> = {
  auth: "The platform no longer accepted the saved login of this account. Reconnect the account, then retry.",
  rate_limit: "The platform asked us to slow down for this account.",
  quota: "The platform's allowance for this account was used up for now.",
  validation: "The platform refused the post as it is. Change the post, then retry.",
  media: "A file of the post could not be prepared or was refused by the platform.",
  platform: "The platform had a problem on its side.",
  network: "The platform could not be reached.",
  unknown: "Something unexpected happened.",
  missed_window: "The scheduled time passed before the post could be published, so it was stopped instead of going out late.",
};

/** Why it failed, in one sentence. Unknown categories get the generic sentence. */
export function categoryReason(category: string | null): string {
  return (category && CATEGORY_REASONS[category]) || CATEGORY_REASONS.unknown || "";
}

const TRIGGER_LABELS: Readonly<Record<AttemptTrigger, string>> = {
  cron: "at the scheduled time",
  publish_now: "after “Publish now”",
  manual_retry: "after “Retry”",
};

export function triggerLabel(trigger: AttemptTrigger): string {
  return TRIGGER_LABELS[trigger];
}

export type AttemptTone = "success" | "info" | "warning" | "danger";

const ATTEMPT_HEADLINES: Readonly<Record<AttemptStatus, { label: string; tone: AttemptTone }>> = {
  started: { label: "In progress", tone: "info" },
  succeeded: { label: "Published", tone: "success" },
  continued: { label: "Step finished, more to do", tone: "info" },
  failed_retryable: { label: "Did not work, will be tried again", tone: "warning" },
  failed_permanent: { label: "Failed", tone: "danger" },
  unknown: { label: "No confirmation from the platform", tone: "warning" },
};

export function attemptHeadline(status: AttemptStatus): { label: string; tone: AttemptTone } {
  return ATTEMPT_HEADLINES[status];
}

/** The explanation under an attempt's headline. Null when the headline says it all. */
export function attemptExplanation(attempt: Pick<PublishingAttemptDto, "status" | "errorCategory">): string | null {
  switch (attempt.status) {
    case "succeeded":
      return null;
    case "started":
      return "This attempt has not reported a result yet.";
    case "continued":
      return "The platform is still processing the post (for example a video). Publishing continues by itself.";
    case "unknown":
      return "The post was sent but no answer came back, so it may or may not be on the platform.";
    default:
      return categoryReason(attempt.errorCategory);
  }
}

/** `1.2 s`, `350 ms`. Null when the duration was not recorded. */
export function formatDuration(durationMs: number | null): string | null {
  if (durationMs === null || durationMs < 0) return null;
  return durationMs < 1000 ? `${durationMs} ms` : `${(durationMs / 1000).toFixed(1)} s`;
}

/** Where the job of a target stands, as one sentence. `formatTime` renders an ISO instant. */
export function jobSummary(
  job: NonNullable<VariantPublishingDto["job"]>,
  formatTime: (iso: string) => string,
): string {
  const status: JobStatus = job.status;
  switch (status) {
    case "pending":
      return `Waiting to be published at ${formatTime(job.scheduledAt)}.`;
    case "processing":
      return "Being published right now.";
    case "retry_wait":
      return job.lastErrorCategory
        ? `${categoryReason(job.lastErrorCategory)} Next try at ${formatTime(job.nextAttemptAt)} (try ${Math.min(job.attemptCount + 1, job.maxAttempts)} of ${job.maxAttempts}).`
        : `The platform is still working on it. Next check at ${formatTime(job.nextAttemptAt)}.`;
    case "completed":
      return "Published.";
    case "failed":
      return `${categoryReason(job.lastErrorCategory)} It will not be tried again by itself.`;
    case "cancelled":
      return "The schedule was cancelled before anything was sent.";
    case "needs_verification":
      return "Sent, but the platform did not confirm it. Someone has to check the account.";
  }
}
