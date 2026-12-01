/**
 * Shared types of the automation engine (docs/PROJECT_ARCHITECTURE.md section 10).
 * No imports with side effects: this file is used by the server and by the builder form.
 */

export const AUTOMATION_TRIGGER_TYPES = [
  "comment_received",
  "message_received",
  "post_published",
  "post_failed",
  "schedule",
] as const;
export type AutomationTriggerType = (typeof AUTOMATION_TRIGGER_TYPES)[number];

/** Triggers that are fired by `enqueueAutomationEvent`. `schedule` is fired by the worker's clock. */
export type AutomationEventType = Exclude<AutomationTriggerType, "schedule">;

/**
 * Who caused an event. This is the loop protection (section 10: "events caused by the
 * workspace's own outbound activity never trigger workflows"):
 *
 * - `contact`    a person outside the workspace wrote the comment or the message
 * - `publisher`  the scheduler published (or failed to publish) a post
 * - `own`        the connected account's own comment or message: a reply sent by a member,
 *                a reply written on the platform itself, or the platform's echo of either
 * - `automation` an automation caused it (a reply it sent, and the echo of that reply)
 *
 * Only `contact` (comments, messages) and `publisher` (posts) ever create a run.
 */
export const AUTOMATION_EVENT_ORIGINS = ["contact", "publisher", "own", "automation"] as const;
export type AutomationEventOrigin = (typeof AUTOMATION_EVENT_ORIGINS)[number];

export type AutomationEventPayload = Readonly<Record<string, string | number | boolean | null>>;

/**
 * One thing that happened. `entityId` is the id of the row it is about:
 * `comments.id`, `messages.id`, or `post_variants.id` for the two post events.
 * Together with `type` it is the dedupe key, so the same event never runs a workflow twice.
 */
export type AutomationEvent = {
  type: AutomationEventType;
  /** From a trusted row (the account or the job), never from request input. */
  workspaceId: string;
  socialAccountId?: string | null;
  entityId: string;
  occurredAt: Date | string;
  origin: AutomationEventOrigin;
  /** Small extra facts for the run history (for example an error code). Never message text. */
  payload?: AutomationEventPayload;
};

/** What is stored in `automation_runs.trigger_event`. */
export type StoredAutomationEvent = {
  type: AutomationTriggerType;
  workspaceId: string;
  socialAccountId: string | null;
  entityId: string;
  /** ISO time. */
  occurredAt: string;
  origin: AutomationEventOrigin | "clock";
  payload: AutomationEventPayload;
};

export type EnqueueResult = {
  /** Runs created by this call. */
  enqueued: number;
  /** Active workflows with this trigger in the workspace. */
  matched: number;
  /** Why nothing was enqueued, when that was decided before looking at workflows. */
  ignored: "own_activity" | "invalid_event" | "error" | null;
};

export const SENTIMENTS = ["positive", "neutral", "negative"] as const;
export type Sentiment = (typeof SENTIMENTS)[number];
