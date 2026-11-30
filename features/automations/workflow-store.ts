import "server-only";

import { z } from "zod";

import { isPlatformId, PLATFORMS } from "@/config/platforms";
import { resolveEngagementCapabilities } from "@/features/engagement/capabilities";
import { platformAllowsAutoSend } from "@/lib/automations/constants";
import { definitionFromColumns, isTriggerType } from "@/lib/automations/definition";
import type { WorkspaceContext } from "@/lib/dal/workspace";

import { parseSteps, RUN_STATUSES, WORKFLOW_STATUSES, type BuilderAccountDto, type RunDto, type RunStatus, type WorkflowDto, type WorkflowStatus } from "./types";

/**
 * Reads shared by the queries and the Server Actions. Everything here uses the caller's
 * session client, so Row Level Security applies, and still filters by the workspace id of
 * the verified membership.
 */

export type StoreContext = Pick<WorkspaceContext, "supabase" | "workspace" | "user">;

export const WORKFLOW_COLUMNS =
  "id, name, description, status, trigger_type, trigger_config, conditions, actions, auto_send_enabled, auto_send_daily_cap, auto_send_enabled_at, definition_version, consecutive_failures, last_run_at, created_at, updated_at";

export type WorkflowRow = {
  id: string;
  name: string;
  description: string | null;
  status: string;
  trigger_type: string;
  trigger_config: unknown;
  conditions: unknown;
  actions: unknown;
  auto_send_enabled: boolean;
  auto_send_daily_cap: number | null;
  auto_send_enabled_at: string | null;
  definition_version: number;
  consecutive_failures: number;
  last_run_at: string | null;
  created_at: string;
  updated_at: string;
};

export function isWorkflowStatus(value: string): value is WorkflowStatus {
  return (WORKFLOW_STATUSES as readonly string[]).includes(value);
}

export function toWorkflowDto(row: WorkflowRow): WorkflowDto {
  const parsed = definitionFromColumns(row);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: isWorkflowStatus(row.status) ? row.status : "draft",
    definition: parsed.ok ? parsed.definition : null,
    autoSend: { enabled: row.auto_send_enabled, dailyCap: row.auto_send_daily_cap, enabledAt: row.auto_send_enabled_at },
    consecutiveFailures: row.consecutive_failures,
    lastRunAt: row.last_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

type StoreError = { code?: string | null; message?: string | null };

/** The workflow, only when it belongs to the caller's workspace. */
export async function fetchWorkflowRow(
  ctx: StoreContext,
  workflowId: string,
): Promise<{ row: WorkflowRow | null; error: StoreError | null }> {
  const { data, error } = await ctx.supabase
    .from("automation_workflows")
    .select(WORKFLOW_COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", workflowId)
    .maybeSingle();
  return { row: data, error };
}

/** Connected accounts with what their platform lets an automation do. */
export async function fetchBuilderAccounts(ctx: StoreContext): Promise<{ accounts: BuilderAccountDto[]; error: StoreError | null }> {
  const { data, error } = await ctx.supabase
    .from("social_accounts")
    .select("id, platform, display_name, status, capabilities")
    .eq("workspace_id", ctx.workspace.id)
    .neq("status", "disconnected")
    .order("display_name");
  if (error) return { accounts: [], error };

  const accounts: BuilderAccountDto[] = [];
  for (const row of data ?? []) {
    if (!isPlatformId(row.platform)) continue;
    const capabilities = resolveEngagementCapabilities(row.platform, row.capabilities);
    accounts.push({
      id: row.id,
      platform: row.platform,
      platformLabel: PLATFORMS[row.platform].displayName,
      displayName: row.display_name,
      canReadComments: capabilities.comments.read.allowed,
      canReplyToComments: capabilities.comments.reply.allowed,
      canReadMessages: capabilities.messaging.read.allowed,
      canSendMessages: capabilities.messaging.send.allowed,
      replyReason: capabilities.comments.reply.reason,
      messageReason: capabilities.messaging.send.reason,
      allowsAutoSend: platformAllowsAutoSend(row.platform),
    });
  }
  return { accounts, error: null };
}

const TRIGGER_NOUNS: Readonly<Record<string, string>> = {
  comment_received: "A comment",
  message_received: "A direct message",
  post_published: "A published post",
  post_failed: "A failed post",
  schedule: "Schedule",
};

const triggerEventSchema = z.object({ type: z.string() }).loose();

export type RunRow = {
  id: string;
  status: string;
  trigger_event: unknown;
  steps: unknown;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

export const RUN_COLUMNS = "id, status, trigger_event, steps, error_message, created_at, started_at, finished_at";

export function toRunDto(row: RunRow): RunDto {
  const event = triggerEventSchema.safeParse(row.trigger_event);
  const type = event.success && isTriggerType(event.data.type) ? event.data.type : null;
  return {
    id: row.id,
    status: (RUN_STATUSES as readonly string[]).includes(row.status) ? (row.status as RunStatus) : "failed",
    triggerLabel: type ? (TRIGGER_NOUNS[type] ?? "Event") : "Event",
    steps: parseSteps(row.steps),
    errorMessage: row.error_message,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}
