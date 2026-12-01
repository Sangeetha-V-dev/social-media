import { z } from "zod";

import type { PlatformId } from "@/config/platforms";
import type { WorkflowDefinition } from "@/lib/automations/definition";
import type { AutomationTriggerType } from "@/lib/automations/types";

/** Same values as the `automation_workflows.status` check constraint. */
export const WORKFLOW_STATUSES = ["draft", "active", "paused", "error"] as const;
export type WorkflowStatus = (typeof WORKFLOW_STATUSES)[number];

/** Same values as the `automation_runs.status` check constraint. */
export const RUN_STATUSES = ["queued", "running", "waiting_approval", "succeeded", "failed", "skipped", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const RUN_STATUS_LABELS: Readonly<Record<RunStatus, string>> = {
  queued: "Queued",
  running: "Running",
  waiting_approval: "Waiting for approval",
  succeeded: "Succeeded",
  failed: "Failed",
  skipped: "Skipped",
  cancelled: "Cancelled",
};

// ---------------------------------------------------------------------------
// Step results (stored in `automation_runs.steps`)
// ---------------------------------------------------------------------------

export const STEP_STATUSES = ["succeeded", "failed", "skipped", "waiting_approval"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

/**
 * The result of one step of a run. `message` is written by the engine in plain language and
 * never contains comment or message text.
 */
export const stepResultSchema = z.object({
  kind: z.enum(["conditions", "action"]),
  /** Position in the action list; -1 for the conditions step. */
  index: z.int().min(-1),
  /** Action type, or `conditions`. */
  type: z.string().max(60),
  status: z.enum(STEP_STATUSES),
  message: z.string().max(600),
  /** The approval-queue row this step waits for. */
  suggestionId: z.uuid().optional(),
  /** True when the step sent a reply without approval (audited opt-in). */
  autoSent: z.boolean().optional(),
  /** ISO time the step finished. */
  at: z.string().max(40),
});
export type StepResult = z.infer<typeof stepResultSchema>;

export const stepResultsSchema = z.array(stepResultSchema).max(50);

/** Stored steps, or an empty list when the stored value does not have the expected shape. */
export function parseSteps(value: unknown): StepResult[] {
  const parsed = stepResultsSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export type AutoSendDto = {
  enabled: boolean;
  dailyCap: number | null;
  /** ISO time. */
  enabledAt: string | null;
};

export type WorkflowListItemDto = {
  id: string;
  name: string;
  description: string | null;
  status: WorkflowStatus;
  triggerType: AutomationTriggerType;
  actionCount: number;
  autoSendEnabled: boolean;
  /** ISO time of the last run, or null when it never ran. */
  lastRunAt: string | null;
  updatedAt: string;
};

export type WorkflowDto = {
  id: string;
  name: string;
  description: string | null;
  status: WorkflowStatus;
  /** Null when the stored definition cannot be read; the workflow then cannot run. */
  definition: WorkflowDefinition | null;
  autoSend: AutoSendDto;
  consecutiveFailures: number;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type RunDto = {
  id: string;
  status: RunStatus;
  /** What started the run, in plain words ("A comment", "Schedule"). */
  triggerLabel: string;
  steps: StepResult[];
  /** Written by the engine. Plain text. */
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type RunPageDto = { items: RunDto[]; nextCursor: string | null };

/** An account in the builder, with what its platform lets an automation do. */
export type BuilderAccountDto = {
  id: string;
  platform: PlatformId;
  platformLabel: string;
  displayName: string;
  canReadComments: boolean;
  canReplyToComments: boolean;
  canReadMessages: boolean;
  canSendMessages: boolean;
  /** Why replies or messages are not possible, in plain language. */
  replyReason: string | null;
  messageReason: string | null;
  allowsAutoSend: boolean;
};

export type BuilderMemberDto = { userId: string; name: string; isSelf: boolean };

export type BuilderOptionsDto = {
  timezone: string;
  accounts: BuilderAccountDto[];
  members: BuilderMemberDto[];
  /** False when no AI provider is configured: the AI draft action is then skipped at run time. */
  aiAvailable: boolean;
};

/** A recent event the test run can use. `preview` is untrusted text: render as text only. */
export type RecentEventDto = {
  entityId: string;
  preview: string;
  authorName: string | null;
  accountName: string | null;
  occurredAt: string;
};

export type DryRunStepDto = {
  kind: "conditions" | "action";
  index: number;
  type: string;
  /** What would happen. `would_wait` = it would stop in the approval queue. */
  outcome: "would_run" | "would_skip" | "would_wait" | "would_fail" | "matched" | "not_matched";
  message: string;
};

export type DryRunResultDto = {
  /** False when the conditions do not match: the actions would not run. */
  conditionsMatched: boolean;
  steps: DryRunStepDto[];
  /** Always true: a test run sends and changes nothing. */
  nothingSent: true;
};

export type CapabilityIssue = {
  /** Index in the action list, or -1 for the trigger. */
  actionIndex: number;
  accountId: string | null;
  message: string;
};
