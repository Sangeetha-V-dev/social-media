import type { PlatformId } from "@/config/platforms";

/**
 * Limits of the automation engine (docs/PROJECT_ARCHITECTURE.md section 10).
 * Plain numbers, no I/O: used by the worker, the Server Actions and the builder form.
 */
export const AUTOMATION_LIMITS = {
  /** Runs one workflow may start in any 60 minutes. Further events are recorded as skipped. */
  maxRunsPerWorkflowPerHour: 60,
  /** Runs all workflows of one workspace may start in any 24 hours. */
  maxRunsPerWorkspacePerDay: 1000,
  /** Runs claimed per database call. Every claimed run is processed, so the batch stays small. */
  claimBatchSize: 5,
  /** The worker stops claiming after this long; the cron route allows 300 seconds. */
  timeBudgetMs: 240_000,
  /** Waiting runs looked at per pass. */
  approvalBatchSize: 50,
  /** A run still `running` after this long was interrupted and is closed as failed. */
  staleRunMinutes: 15,
  /**
   * A run whose workflow has a sentiment condition waits this long (from the event) for the
   * comment to be classified. After that it is skipped as "not known yet".
   */
  sentimentWaitMinutes: 15,
  /** A waiting run is looked at again after this long (the worker runs every minute). */
  sentimentRecheckSeconds: 60,
  /** A schedule slot is enqueued only this long after its time (missed slots are not replayed). */
  scheduleGraceMinutes: 30,
  /** Upper bound of the per-day auto-send cap, the same as `enable_workflow_auto_send`. */
  maxAutoSendDailyCap: 10_000,
} as const;

export const DEFINITION_LIMITS = {
  nameChars: 120,
  descriptionChars: 500,
  maxConditions: 10,
  maxActions: 10,
  maxKeywords: 20,
  keywordChars: 80,
  maxAccounts: 20,
  notificationTitleChars: 120,
  notificationBodyChars: 500,
  replyTextChars: 2000,
  brandNotesChars: 500,
  postContentChars: 5000,
  postTitleChars: 200,
} as const;

/**
 * Platforms where a workflow may send without a person approving each reply, after the
 * audited opt-in. Deliberately short: a platform is listed only when its messaging product
 * is built for automated replies inside the reply window (Messenger Platform and Instagram
 * messaging / comment replies). LinkedIn and YouTube are left out until their policies are
 * re-checked; X is never listed (docs/PROJECT_ARCHITECTURE.md 8.4).
 */
export const AUTO_SEND_PLATFORMS: readonly PlatformId[] = ["facebook", "instagram"];

export function platformAllowsAutoSend(platform: string): boolean {
  return (AUTO_SEND_PLATFORMS as readonly string[]).includes(platform);
}
