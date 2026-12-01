import { AUTOMATION_LIMITS } from "@/lib/automations/constants";
import { evaluateConditions, type ConditionFacts } from "@/lib/automations/conditions";
import type { WorkflowDefinition } from "@/lib/automations/definition";
import { findDueSlot, type ScheduleTrigger } from "@/lib/automations/schedule";
import type { AutomationEventPayload, AutomationTriggerType, Sentiment, StoredAutomationEvent } from "@/lib/automations/types";
import { routes } from "@/lib/constants/routes";
import { utcToZonedDateTime } from "@/lib/utils/timezone";

import { executeAction, describeError, type ActionAccount, type ActionContext, type ActionTarget, type ExecutorDeps } from "./executors";
import { parseSteps, type RunStatus, type StepResult } from "./types";

/**
 * The automation engine, without any I/O of its own: the database is behind
 * `AutomationStore`, everything that sends or writes for an action is behind `ExecutorDeps`.
 * `worker.ts` supplies the Supabase implementations; the unit tests supply an in-memory store.
 *
 * One pass (`runAutomationPass`):
 *   1. enqueue due schedule slots (idempotent: the dedupe key is the local day and time)
 *   2. close runs that were interrupted while running
 *   3. finish runs whose approval was decided
 *   4. claim queued runs in small batches and process each one, until the queue is empty or
 *      the time budget is used
 * An error in one run never stops the pass.
 *
 * A run whose workflow asks for the sentiment of a comment that is not classified yet is not
 * decided at once: it goes back to the queue (`deferRun`) and is looked at again on a later
 * pass, until the sentiment is known or `sentimentWaitMinutes` have passed since the event.
 */

export type EngineRun = {
  id: string;
  workspaceId: string;
  workflowId: string;
  /** `automation_runs.trigger_event`, not yet validated. */
  triggerEvent: unknown;
  /** `automation_runs.steps`, not yet validated. */
  steps: unknown;
};

export type EngineWorkflow = {
  id: string;
  workspaceId: string;
  workspaceSlug: string;
  timezone: string;
  name: string;
  /** `automation_workflows.status` when the row was read. */
  status: string;
  /** Null when the stored definition does not validate. */
  definition: WorkflowDefinition | null;
  autoSendEnabled: boolean;
  autoSendDailyCap: number | null;
};

export type ScheduleWorkflow = { id: string; workspaceId: string; timezone: string; trigger: ScheduleTrigger };

export type LoadedEvent =
  | { found: false; reason: string }
  | {
      found: true;
      /** False when the stored row is the account's own activity: never acted on. */
      inbound: boolean;
      account: ActionAccount | null;
      target: ActionTarget | null;
      facts: { platform: string | null; accountId: string | null; text: string | null; sentiment: Sentiment | null };
    };

export type SuggestionState = { id: string; status: string };

export interface AutomationStore {
  listActiveScheduleWorkflows(): Promise<ScheduleWorkflow[]>;
  /** Inserts a queued run. False when a run with this dedupe key already exists. */
  enqueueRun(input: { workspaceId: string; workflowId: string; dedupeKey: string; triggerEvent: StoredAutomationEvent }): Promise<boolean>;
  listStaleRunningRuns(startedBefore: Date, limit: number): Promise<EngineRun[]>;
  listWaitingRuns(limit: number): Promise<EngineRun[]>;
  listSuggestions(workspaceId: string, runId: string): Promise<SuggestionState[]>;
  /** `claim_automation_runs`: each queued run is handed to exactly one worker. */
  claimRuns(batchSize: number, workerId: string): Promise<EngineRun[]>;
  /**
   * `defer_automation_run`: puts a claimed run back in the queue, not to be claimed again
   * before `until`. Only called before any action of the run was executed.
   */
  deferRun(runId: string, until: Date): Promise<void>;
  /** `finish_automation_run`. Returns the workflow's status afterwards. */
  finishRun(runId: string, status: Exclude<RunStatus, "queued" | "running">, steps: StepResult[], errorMessage: string | null): Promise<string>;
  getWorkflow(workspaceId: string, workflowId: string): Promise<EngineWorkflow | null>;
  /** Runs started since `since`, without `excludeRunId`. With `workflowId`: of that workflow only. */
  countRunsStartedSince(input: { workspaceId: string; workflowId?: string; since: Date; excludeRunId: string }): Promise<number>;
  loadEvent(event: StoredAutomationEvent): Promise<LoadedEvent>;
  /** Whether the author of the event's comment or message has written before. Null when unknown. */
  isAuthorNew(event: StoredAutomationEvent): Promise<boolean | null>;
  recordAutoPause(workflow: EngineWorkflow): Promise<void>;
}

export type EngineContext = {
  /** The cron run id: the worker id that claims runs. */
  runId: string;
  elapsedMs: () => number;
};

export type EngineOptions = {
  now?: () => Date;
  timeBudgetMs?: number;
  claimBatchSize?: number;
  maxRunsPerWorkflowPerHour?: number;
  maxRunsPerWorkspacePerDay?: number;
  /** How long a run waits for the sentiment of its comment, counted from the event. */
  sentimentWaitMinutes?: number;
  /** How long a waiting run stays out of the queue before it is looked at again. */
  sentimentRecheckSeconds?: number;
  logError?: (message: string, fields: Record<string, unknown>) => void;
};

export type EngineStats = {
  scheduled: number;
  interrupted: number;
  approvalsResolved: number;
  claimed: number;
  succeeded: number;
  failed: number;
  skipped: number;
  waitingApproval: number;
  /** Runs put back in the queue to wait for a fact that is not known yet. */
  deferred: number;
  workflowsPaused: number;
  stoppedForTime: boolean;
};

type Settings = Required<Omit<EngineOptions, "logError">> & { logError: NonNullable<EngineOptions["logError"]> };

const storedEventSchemaKeys = ["type", "workspaceId", "entityId", "occurredAt"] as const;

const MAX_PAYLOAD_KEYS = 20;
const MAX_PAYLOAD_KEY_LENGTH = 60;
const MAX_PAYLOAD_TEXT_LENGTH = 300;

/**
 * The stored `payload` (for example `{ errorCode }` of a failed post), with the same bounds
 * as `enqueueAutomationEvent` writes it: short keys, and only text, numbers, booleans or
 * null as values. Anything else is left out; a payload that is not an object is empty.
 */
export function readStoredPayload(value: unknown): AutomationEventPayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const payload: Record<string, string | number | boolean | null> = {};
  for (const [key, item] of Object.entries(value).slice(0, MAX_PAYLOAD_KEYS)) {
    if (key.length === 0 || key.length > MAX_PAYLOAD_KEY_LENGTH) continue;
    if (typeof item === "string") payload[key] = item.slice(0, MAX_PAYLOAD_TEXT_LENGTH);
    else if (typeof item === "boolean" || item === null) payload[key] = item;
    else if (typeof item === "number" && Number.isFinite(item)) payload[key] = item;
  }
  return payload;
}

/** Reads `trigger_event` leniently: it was written by this code, but it is still stored JSON. */
export function readStoredEvent(value: unknown): StoredAutomationEvent | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  for (const key of storedEventSchemaKeys) {
    if (typeof record[key] !== "string") return null;
  }
  const type = record.type as string;
  if (!["comment_received", "message_received", "post_published", "post_failed", "schedule"].includes(type)) return null;
  if (Number.isNaN(Date.parse(record.occurredAt as string))) return null;
  return {
    type: type as AutomationTriggerType,
    workspaceId: record.workspaceId as string,
    socialAccountId: typeof record.socialAccountId === "string" ? record.socialAccountId : null,
    entityId: record.entityId as string,
    occurredAt: record.occurredAt as string,
    origin: typeof record.origin === "string" ? (record.origin as StoredAutomationEvent["origin"]) : "contact",
    payload: readStoredPayload(record.payload),
  };
}

function localTimeOf(iso: string, timeZone: string): string | null {
  try {
    return utcToZonedDateTime(new Date(iso), timeZone).time;
  } catch {
    return null;
  }
}

function runStatusOf(steps: readonly StepResult[]): "succeeded" | "failed" | "waiting_approval" {
  if (steps.some((step) => step.status === "failed")) return "failed";
  if (steps.some((step) => step.status === "waiting_approval")) return "waiting_approval";
  return "succeeded";
}

// ---------------------------------------------------------------------------
// 1. Schedules
// ---------------------------------------------------------------------------

async function enqueueDueSchedules(store: AutomationStore, settings: Settings): Promise<number> {
  const now = settings.now();
  let enqueued = 0;
  for (const workflow of await store.listActiveScheduleWorkflows()) {
    try {
      const slot = findDueSlot(workflow.trigger, workflow.timezone, now, AUTOMATION_LIMITS.scheduleGraceMinutes);
      if (!slot) continue;
      const created = await store.enqueueRun({
        workspaceId: workflow.workspaceId,
        workflowId: workflow.id,
        dedupeKey: slot.dedupeKey,
        triggerEvent: {
          type: "schedule",
          workspaceId: workflow.workspaceId,
          socialAccountId: null,
          entityId: workflow.id,
          occurredAt: slot.slotAt.toISOString(),
          origin: "clock",
          payload: {},
        },
      });
      if (created) enqueued += 1;
    } catch (error) {
      settings.logError("Schedule slot could not be enqueued", { workflowId: workflow.id, reason: describeError(error) });
    }
  }
  return enqueued;
}

// ---------------------------------------------------------------------------
// After a run is closed
// ---------------------------------------------------------------------------

type Tally = Pick<EngineStats, "succeeded" | "failed" | "skipped" | "waitingApproval" | "deferred" | "workflowsPaused">;

async function closeRun(
  store: AutomationStore,
  deps: ExecutorDeps,
  settings: Settings,
  run: EngineRun,
  workflow: EngineWorkflow | null,
  status: Exclude<RunStatus, "queued" | "running">,
  steps: StepResult[],
  errorMessage: string | null,
  tally: Tally,
): Promise<void> {
  const workflowStatus = await store.finishRun(run.id, status, steps, errorMessage);
  if (status === "succeeded") tally.succeeded += 1;
  else if (status === "failed") tally.failed += 1;
  else if (status === "skipped") tally.skipped += 1;
  else if (status === "waiting_approval") tally.waitingApproval += 1;

  // Five failures in a row: the database moved the workflow to `error`. Announced by the run
  // that caused the change (the workflow was still active when this run read it).
  if (status !== "failed" || workflowStatus !== "error" || !workflow || workflow.status !== "active") return;
  tally.workflowsPaused += 1;
  try {
    await store.recordAutoPause(workflow);
    const managers = await deps.listRecipients(workflow.workspaceId, "admins");
    await deps.notify(managers, {
      workspaceId: workflow.workspaceId,
      type: "automation.paused",
      severity: "error",
      title: `The automation "${workflow.name}" was stopped`,
      body: "It failed five times in a row and no longer runs. Open it to see the run history, fix the cause and activate it again.",
      entityType: "automation_workflow",
      entityId: workflow.id,
      actionUrl: routes.workspace(workflow.workspaceSlug).automation(workflow.id),
      // At most one notification per workflow and day, even when several failing runs close together.
      dedupeKey: `automation.paused:${workflow.id}:${settings.now().toISOString().slice(0, 10)}`,
    });
  } catch (error) {
    settings.logError("Auto-pause could not be announced", { workflowId: workflow.id, reason: describeError(error) });
  }
}

// ---------------------------------------------------------------------------
// 2. Interrupted runs
// ---------------------------------------------------------------------------

async function closeInterruptedRuns(store: AutomationStore, deps: ExecutorDeps, settings: Settings, tally: Tally): Promise<number> {
  const before = new Date(settings.now().getTime() - AUTOMATION_LIMITS.staleRunMinutes * 60_000);
  let closed = 0;
  for (const run of await store.listStaleRunningRuns(before, AUTOMATION_LIMITS.approvalBatchSize)) {
    try {
      const workflow = await store.getWorkflow(run.workspaceId, run.workflowId);
      await closeRun(
        store, deps, settings, run, workflow, "failed", parseSteps(run.steps),
        "The run was interrupted before it finished. It is not repeated, because a step may already have happened.",
        tally,
      );
      closed += 1;
    } catch (error) {
      settings.logError("Interrupted run could not be closed", { runId: run.id, reason: describeError(error) });
    }
  }
  return closed;
}

// ---------------------------------------------------------------------------
// 3. Approvals
// ---------------------------------------------------------------------------

/** The step after its suggestion was decided, or the unchanged step while it still waits. */
export function resolveWaitingStep(step: StepResult, suggestion: SuggestionState | undefined, at: string): StepResult {
  if (step.status !== "waiting_approval") return step;
  if (!suggestion) {
    return { ...step, status: "skipped", message: "The draft was removed from the approval queue. Nothing was sent.", at };
  }
  switch (suggestion.status) {
    case "sent":
      return { ...step, status: "succeeded", message: "Approved by a reviewer and sent.", at };
    case "rejected":
      return { ...step, status: "skipped", message: "Rejected by a reviewer. Nothing was sent.", at };
    case "expired":
      return { ...step, status: "skipped", message: "Not approved before the platform's reply window closed. Nothing was sent.", at };
    case "failed":
      return { ...step, status: "failed", message: "Approved, but the platform did not accept it. Nothing was sent.", at };
    default:
      // pending_approval, approved (the send is in progress).
      return step;
  }
}

async function resolveApprovals(store: AutomationStore, deps: ExecutorDeps, settings: Settings, tally: Tally): Promise<number> {
  let resolved = 0;
  for (const run of await store.listWaitingRuns(AUTOMATION_LIMITS.approvalBatchSize)) {
    try {
      const steps = parseSteps(run.steps);
      const suggestions = new Map((await store.listSuggestions(run.workspaceId, run.id)).map((item) => [item.id, item]));
      const at = settings.now().toISOString();
      const next = steps.map((step) =>
        step.status === "waiting_approval"
          ? resolveWaitingStep(step, step.suggestionId ? suggestions.get(step.suggestionId) : undefined, at)
          : step,
      );
      if (next.some((step) => step.status === "waiting_approval")) continue;

      const status = runStatusOf(next) === "failed" ? "failed" : "succeeded";
      const workflow = status === "failed" ? await store.getWorkflow(run.workspaceId, run.workflowId) : null;
      // Counted as resolved, not again as succeeded or failed.
      const local: Tally = { succeeded: 0, failed: 0, skipped: 0, waitingApproval: 0, deferred: 0, workflowsPaused: 0 };
      await closeRun(
        store, deps, settings, run, workflow, status, next,
        status === "failed" ? "An approved reply could not be sent." : null,
        local,
      );
      tally.workflowsPaused += local.workflowsPaused;
      resolved += 1;
    } catch (error) {
      settings.logError("Waiting run could not be resolved", { runId: run.id, reason: describeError(error) });
    }
  }
  return resolved;
}

// ---------------------------------------------------------------------------
// 4. One run
// ---------------------------------------------------------------------------

function conditionStep(status: StepResult["status"], message: string, at: string): StepResult {
  return { kind: "conditions", index: -1, type: "conditions", status, message, at };
}

async function processRun(
  run: EngineRun,
  store: AutomationStore,
  deps: ExecutorDeps,
  settings: Settings,
  tally: Tally,
): Promise<void> {
  const now = settings.now();
  const at = now.toISOString();
  const skip = (workflow: EngineWorkflow | null, reason: string, steps: StepResult[] = []) =>
    closeRun(store, deps, settings, run, workflow, "skipped", steps, reason, tally);

  const event = readStoredEvent(run.triggerEvent);
  if (!event || event.workspaceId !== run.workspaceId) {
    return closeRun(store, deps, settings, run, null, "failed", [], "The stored event of this run cannot be read.", tally);
  }

  const workflow = await store.getWorkflow(run.workspaceId, run.workflowId);
  if (!workflow) return skip(null, "The workflow no longer exists.");
  if (workflow.status !== "active") return skip(workflow, "Not run: the workflow was paused or stopped before this run started.");
  if (!workflow.definition) {
    return closeRun(store, deps, settings, run, workflow, "failed", [], "The saved workflow is not valid. Open it and save it again.", tally);
  }
  const definition = workflow.definition;
  if (definition.trigger.type !== event.type) return skip(workflow, "The workflow's trigger was changed after this event arrived.");

  // Caps (section 10): further events are recorded, not run.
  const hourAgo = new Date(now.getTime() - 3_600_000);
  const dayAgo = new Date(now.getTime() - 86_400_000);
  const perWorkflow = await store.countRunsStartedSince({ workspaceId: run.workspaceId, workflowId: workflow.id, since: hourAgo, excludeRunId: run.id });
  if (perWorkflow >= settings.maxRunsPerWorkflowPerHour) {
    return skip(workflow, `Not run: this workflow already ran ${settings.maxRunsPerWorkflowPerHour} times in the last hour, which is the limit.`);
  }
  const perWorkspace = await store.countRunsStartedSince({ workspaceId: run.workspaceId, since: dayAgo, excludeRunId: run.id });
  if (perWorkspace >= settings.maxRunsPerWorkspacePerDay) {
    return skip(workflow, `Not run: this workspace already ran ${settings.maxRunsPerWorkspacePerDay} automations in the last 24 hours, which is the limit.`);
  }

  let account: ActionAccount | null = null;
  let target: ActionTarget | null = null;
  const facts: ConditionFacts = {
    platform: null,
    accountId: null,
    text: null,
    sentiment: null,
    authorIsNew: null,
    localTime: localTimeOf(event.occurredAt, workflow.timezone),
  };

  if (event.type !== "schedule") {
    const loaded = await store.loadEvent(event);
    if (!loaded.found) return skip(workflow, loaded.reason);
    // Second line of the loop protection: the stored row itself says who wrote it.
    if (!loaded.inbound) return skip(workflow, "Not run: this was written by the workspace's own account, and automations never react to their own activity.");
    account = loaded.account;
    target = loaded.target;
    Object.assign(facts, loaded.facts);
    // The sentiment of a comment is written a little after the comment itself. A workflow
    // that asks for it waits for it instead of deciding "not known yet" at once: the run goes
    // back to the queue and a later pass looks again. After `sentimentWaitMinutes` (counted
    // from the event) it is decided with what is known, which skips it with that reason.
    if (
      event.type === "comment_received" &&
      facts.sentiment === null &&
      definition.conditions.some((condition) => condition.type === "sentiment")
    ) {
      const deadline = Date.parse(event.occurredAt) + settings.sentimentWaitMinutes * 60_000;
      if (now.getTime() < deadline) {
        const until = new Date(Math.min(now.getTime() + settings.sentimentRecheckSeconds * 1000, deadline));
        await store.deferRun(run.id, until);
        tally.deferred += 1;
        return;
      }
    }

    if (definition.conditions.some((condition) => condition.type === "author_is_new")) {
      facts.authorIsNew = await store.isAuthorNew(event);
    }
  }

  const outcome = evaluateConditions(definition.conditions, facts);
  if (!outcome.matched) {
    const reason = outcome.firstFailure ?? "A condition did not match.";
    return skip(workflow, `Conditions not met: ${reason}`, [conditionStep("skipped", reason, at)]);
  }

  const steps: StepResult[] = [
    conditionStep(
      "succeeded",
      definition.conditions.length === 0 ? "No conditions: every event runs the actions." : "All conditions matched.",
      at,
    ),
  ];
  const context: ActionContext = {
    runId: run.id,
    workflowId: workflow.id,
    workflowName: workflow.name,
    workspaceId: workflow.workspaceId,
    workspaceSlug: workflow.workspaceSlug,
    trigger: event.type,
    account,
    target,
    autoSend: { enabled: workflow.autoSendEnabled, dailyCap: workflow.autoSendDailyCap },
    now,
    dryRun: false,
  };

  let stopped = false;
  for (const [index, action] of definition.actions.entries()) {
    if (stopped) {
      steps.push({ kind: "action", index, type: action.type, status: "skipped", message: "Not run, because an earlier step failed.", at });
      continue;
    }
    const step = await executeAction(action, index, { ...context, now: settings.now() }, deps);
    steps.push(step);
    if (step.status === "failed") stopped = true;
  }

  const status = runStatusOf(steps);
  const failure = steps.find((step) => step.status === "failed");
  await closeRun(store, deps, settings, run, workflow, status, steps, failure ? failure.message : null, tally);
}

// ---------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------

export async function runAutomationPass(
  ctx: EngineContext,
  store: AutomationStore,
  deps: ExecutorDeps,
  options: EngineOptions = {},
): Promise<EngineStats> {
  const settings: Settings = {
    now: options.now ?? (() => new Date()),
    timeBudgetMs: options.timeBudgetMs ?? AUTOMATION_LIMITS.timeBudgetMs,
    claimBatchSize: options.claimBatchSize ?? AUTOMATION_LIMITS.claimBatchSize,
    maxRunsPerWorkflowPerHour: options.maxRunsPerWorkflowPerHour ?? AUTOMATION_LIMITS.maxRunsPerWorkflowPerHour,
    maxRunsPerWorkspacePerDay: options.maxRunsPerWorkspacePerDay ?? AUTOMATION_LIMITS.maxRunsPerWorkspacePerDay,
    sentimentWaitMinutes: options.sentimentWaitMinutes ?? AUTOMATION_LIMITS.sentimentWaitMinutes,
    sentimentRecheckSeconds: options.sentimentRecheckSeconds ?? AUTOMATION_LIMITS.sentimentRecheckSeconds,
    logError: options.logError ?? (() => undefined),
  };
  const tally: Tally = { succeeded: 0, failed: 0, skipped: 0, waitingApproval: 0, deferred: 0, workflowsPaused: 0 };
  const stats: EngineStats = {
    scheduled: 0, interrupted: 0, approvalsResolved: 0, claimed: 0,
    succeeded: 0, failed: 0, skipped: 0, waitingApproval: 0, deferred: 0, workflowsPaused: 0, stoppedForTime: false,
  };

  const guarded = async (label: string, work: () => Promise<number>): Promise<number> => {
    try {
      return await work();
    } catch (error) {
      settings.logError(label, { reason: describeError(error) });
      return 0;
    }
  };

  stats.scheduled = await guarded("Schedules could not be read", () => enqueueDueSchedules(store, settings));
  stats.interrupted = await guarded("Interrupted runs could not be read", () => closeInterruptedRuns(store, deps, settings, tally));
  stats.approvalsResolved = await guarded("Waiting runs could not be read", () => resolveApprovals(store, deps, settings, tally));

  for (;;) {
    // Checked before claiming: a claimed run is always processed, so none is left `running`.
    if (ctx.elapsedMs() >= settings.timeBudgetMs) {
      stats.stoppedForTime = true;
      break;
    }
    const runs = await store.claimRuns(settings.claimBatchSize, ctx.runId);
    if (runs.length === 0) break;
    stats.claimed += runs.length;

    for (const run of runs) {
      try {
        await processRun(run, store, deps, settings, tally);
      } catch (error) {
        // One broken run never stops the batch.
        settings.logError("Automation run failed unexpectedly", { runId: run.id, reason: describeError(error) });
        try {
          const workflow = await store.getWorkflow(run.workspaceId, run.workflowId).catch(() => null);
          await closeRun(store, deps, settings, run, workflow, "failed", [], `The run stopped with an error (${describeError(error)}).`, tally);
        } catch (closeError) {
          settings.logError("Failed run could not be closed", { runId: run.id, reason: describeError(closeError) });
          tally.failed += 1;
        }
      }
    }
  }

  return { ...stats, ...tally };
}
