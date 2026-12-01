"use server";

import { revalidatePath } from "next/cache";

import { assertWithinLimit } from "@/features/billing/limits";
import {
  databaseRefusal,
  internalFailure,
  rpcErrorToResult,
  workspaceSlugOf,
  type ActionFailure,
  type RpcReasonMessage,
} from "@/features/workspaces/action-helpers";
import { definitionToColumns, type WorkflowDefinition } from "@/lib/automations/definition";
import { routes } from "@/lib/constants/routes";
import { authorizeAction, type WorkspaceContext } from "@/lib/dal/workspace";
import { rateLimit } from "@/lib/security/rate-limit";
import { fail, ok, type ActionResult } from "@/lib/utils/result";
import type { Json } from "@/types/database.types";
import type { z } from "zod";

import { checkAutoSendEligibility, checkWorkflowCapabilities } from "./capability";
import { dryRunWorkflow } from "./dry-run";
import { fetchBuilderMembers, fetchRunPage } from "./queries";
import {
  createWorkflowSchema,
  enableAutoSendSchema,
  listRunsSchema,
  pathFieldErrors,
  testWorkflowSchema,
  updateWorkflowSchema,
  workflowRefSchema,
} from "./schemas";
import type { DryRunResultDto, RunPageDto, WorkflowDto } from "./types";
import { fetchBuilderAccounts, fetchWorkflowRow, toWorkflowDto, WORKFLOW_COLUMNS, type WorkflowRow } from "./workflow-store";

/**
 * Automation Server Actions (docs/API_DOCUMENTATION.md 4.9). Every one is a public endpoint:
 * session → membership → permission → rate limit → Zod → work → audit log.
 *
 * - Managing workflows needs `automations.manage` (owner, admin); the auto-send opt-in needs
 *   `automations.enable_auto_send` and goes through the audited database functions.
 * - A workflow id from the browser is always combined with the workspace id of the verified
 *   membership, and Row Level Security applies to every statement (session client only).
 * - `requires_approval` is never taken from the browser: it stays true until the audited
 *   opt-in switches it.
 * - The database guards every write of a workflow, however it arrives (migration 18, trigger
 *   `automation_workflows_guard`): it writes the audit entries (`automation.created`,
 *   `.updated`, `.activated`, `.paused`, `.deleted`) in the same transaction, refuses an
 *   activation over the plan's number of active automations, and switches sending without
 *   approval off whenever the trigger, the conditions or the actions change. Those audit
 *   entries are therefore not written here again (they carry no IP address or user agent).
 * - The platform capability check stays here: it needs the adapters' capability data, which
 *   the database does not have.
 */

const NOT_FOUND_MESSAGE = "This workflow does not exist or you do not have access to it.";

/** Refusals of the workflow trigger. */
const WORKFLOW_REASONS: Record<string, RpcReasonMessage> = {
  max_automations:
    "This workspace already runs as many automations as its plan allows. Pause another one or upgrade the plan.",
};

async function checkWriteRate<T>(ctx: WorkspaceContext): Promise<ActionFailure<T> | null> {
  const limit = await rateLimit("automationWrite", ctx.user.id);
  if (limit.allowed) return null;
  return fail<T>("RATE_LIMITED", "You are making changes too quickly. Wait a moment and try again.", {
    retryAfterSeconds: limit.retryAfterSeconds,
  }) as ActionFailure<T>;
}

function invalid<T>(error: z.ZodError): ActionFailure<T> {
  return fail<T>("VALIDATION", "Check the highlighted steps and try again.", {
    fieldErrors: pathFieldErrors(error),
  }) as ActionFailure<T>;
}

function revalidate(ctx: WorkspaceContext, workflowId?: string): void {
  const paths = routes.workspace(ctx.workspace.slug);
  revalidatePath(paths.automations());
  if (workflowId) revalidatePath(paths.automation(workflowId));
}

async function loadWorkflow<T>(ctx: WorkspaceContext, workflowId: string): Promise<{ ok: true; row: WorkflowRow } | ActionFailure<T>> {
  const { row, error } = await fetchWorkflowRow(ctx, workflowId);
  if (error) return internalFailure<T>("Workflow lookup failed", error);
  if (!row) return fail<T>("NOT_FOUND", NOT_FOUND_MESSAGE) as ActionFailure<T>;
  return { ok: true, row };
}

/** Accounts and members the checks need, read with the caller's session. */
async function loadCapabilityInputs<T>(ctx: WorkspaceContext) {
  const [{ accounts, error }, members] = await Promise.all([fetchBuilderAccounts(ctx), fetchBuilderMembers(ctx.workspace.slug)]);
  if (error) return internalFailure<T>("Accounts lookup failed", error);
  return { ok: true as const, accounts, members };
}

/** NOT_SUPPORTED with every reason, when the definition cannot run on the targeted accounts. */
async function capabilityFailure<T>(ctx: WorkspaceContext, definition: WorkflowDefinition): Promise<ActionFailure<T> | null> {
  const inputs = await loadCapabilityInputs<T>(ctx);
  if (!inputs.ok) return inputs;
  const issues = checkWorkflowCapabilities(definition, inputs.accounts, inputs.members);
  if (issues.length === 0) return null;

  const fieldErrors: Record<string, string[]> = {};
  for (const issue of issues) {
    const key = issue.actionIndex < 0 ? "definition.trigger" : `definition.actions.${issue.actionIndex}`;
    (fieldErrors[key] ??= []).push(issue.message);
  }
  return fail<T>("NOT_SUPPORTED", issues[0]?.message ?? "This workflow cannot run on the connected accounts.", { fieldErrors }) as ActionFailure<T>;
}

async function autoSendFailure<T>(ctx: WorkspaceContext, definition: WorkflowDefinition): Promise<ActionFailure<T> | null> {
  const { accounts, error } = await fetchBuilderAccounts(ctx);
  if (error) return internalFailure<T>("Accounts lookup failed", error);
  const reasons = checkAutoSendEligibility(definition, accounts);
  return reasons.length === 0 ? null : (fail<T>("NOT_SUPPORTED", reasons[0] ?? "Sending without approval is not possible for this workflow.") as ActionFailure<T>);
}

// ---------------------------------------------------------------------------
// Create, update, delete
// ---------------------------------------------------------------------------

/** Saves a new workflow as a draft. It does nothing until it is activated. */
export async function createWorkflowAction(input: unknown): Promise<ActionResult<{ workflowId: string }>> {
  const auth = await authorizeAction<{ workflowId: string }>(workspaceSlugOf(input), "automations.manage");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<{ workflowId: string }>(ctx);
  if (limited) return limited;

  const parsed = createWorkflowSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { name, description, definition } = parsed.data;

  const limit = await assertWithinLimit(ctx, "automations");
  if (!limit.ok) return limit;

  const columns = definitionToColumns(definition);
  const { data, error } = await ctx.supabase
    .from("automation_workflows")
    .insert({
      workspace_id: ctx.workspace.id,
      name,
      description: description && description !== "" ? description : null,
      status: "draft",
      trigger_type: columns.trigger_type,
      trigger_config: columns.trigger_config as NonNullable<Json>,
      conditions: columns.conditions as NonNullable<Json>,
      actions: columns.actions as NonNullable<Json>,
      // Replies and messages wait for a person until the audited opt-in says otherwise.
      requires_approval: true,
      created_by: ctx.user.id,
    })
    .select("id")
    .single();
  if (error) return databaseRefusal(error, WORKFLOW_REASONS) ?? internalFailure("Workflow insert failed", error);
  if (!data) return internalFailure("Workflow insert failed", {});

  revalidate(ctx);
  return ok({ workflowId: data.id });
}

/**
 * Saves a new name, description or definition. Changing the trigger, the conditions or the
 * actions switches sending without approval off (the database does it in the same statement):
 * the opt-in was given for the steps of that moment and has to be given again for the new
 * ones. The returned workflow shows the new state.
 */
export async function updateWorkflowAction(input: unknown): Promise<ActionResult<WorkflowDto>> {
  const auth = await authorizeAction<WorkflowDto>(workspaceSlugOf(input), "automations.manage");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<WorkflowDto>(ctx);
  if (limited) return limited;

  const parsed = updateWorkflowSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { workflowId, name, description, definition } = parsed.data;

  const loaded = await loadWorkflow<WorkflowDto>(ctx, workflowId);
  if (!loaded.ok) return loaded;
  const { row } = loaded;

  if (definition) {
    // An active workflow keeps running, so the new steps must be possible right away.
    if (row.status === "active") {
      const failure = await capabilityFailure<WorkflowDto>(ctx, definition);
      if (failure) return failure;
    }
  }

  const columns = definition ? definitionToColumns(definition) : null;
  const { data, error } = await ctx.supabase
    .from("automation_workflows")
    .update({
      ...(name !== undefined ? { name } : {}),
      ...(description !== undefined ? { description: description === "" ? null : description } : {}),
      ...(columns
        ? {
            trigger_type: columns.trigger_type,
            trigger_config: columns.trigger_config as NonNullable<Json>,
            conditions: columns.conditions as NonNullable<Json>,
            actions: columns.actions as NonNullable<Json>,
            definition_version: row.definition_version + 1,
          }
        : {}),
    })
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", workflowId)
    .select(WORKFLOW_COLUMNS)
    .maybeSingle();
  if (error) return databaseRefusal(error, WORKFLOW_REASONS) ?? internalFailure("Workflow update failed", error);
  if (!data) return fail("NOT_FOUND", NOT_FOUND_MESSAGE);

  revalidate(ctx, workflowId);
  return ok(toWorkflowDto(data));
}

export async function deleteWorkflowAction(input: unknown): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "automations.manage");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = workflowRefSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { workflowId } = parsed.data;

  const { data, error } = await ctx.supabase
    .from("automation_workflows")
    .delete()
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", workflowId)
    .select("id, name");
  if (error) return internalFailure("Workflow delete failed", error);
  if (!data || data.length === 0) return fail("NOT_FOUND", NOT_FOUND_MESSAGE);

  revalidate(ctx, workflowId);
  return ok();
}

// ---------------------------------------------------------------------------
// Activate and pause
// ---------------------------------------------------------------------------

/**
 * Switches the workflow on. Refused when a step is not possible for a targeted account
 * (platform capability) or when the workspace is over the plan's automation limit. The
 * database checks the plan again when the status changes: the number of active workflows
 * may not pass the limit.
 */
export async function activateWorkflowAction(input: unknown): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "automations.manage");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<void>(ctx);
  if (limited) return limited;

  const parsed = workflowRefSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { workflowId } = parsed.data;

  const loaded = await loadWorkflow(ctx, workflowId);
  if (!loaded.ok) return loaded;
  const workflow = toWorkflowDto(loaded.row);
  if (workflow.status === "active") return ok();
  if (!workflow.definition) {
    return fail("VALIDATION", "The saved steps of this workflow are not valid. Open it, fix the steps and save it before activating.");
  }

  const failure = await capabilityFailure(ctx, workflow.definition);
  if (failure) return failure;

  // The workflow already counts towards the plan, so nothing is added: this only refuses
  // while the workspace is over its limit (for example after a downgrade).
  const limit = await assertWithinLimit(ctx, "automations", 0);
  if (!limit.ok) return limit;

  const { data, error } = await ctx.supabase
    .from("automation_workflows")
    .update({ status: "active" })
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", workflowId)
    .select("id");
  if (error) return databaseRefusal(error, WORKFLOW_REASONS) ?? internalFailure("Workflow activation failed", error);
  if (!data || data.length === 0) return fail("NOT_FOUND", NOT_FOUND_MESSAGE);

  revalidate(ctx, workflowId);
  return ok();
}

export async function pauseWorkflowAction(input: unknown): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "automations.manage");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = workflowRefSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { workflowId } = parsed.data;

  const loaded = await loadWorkflow(ctx, workflowId);
  if (!loaded.ok) return loaded;
  if (loaded.row.status === "paused") return ok();
  if (loaded.row.status === "draft") return fail("CONFLICT", "This workflow has not been activated yet, so there is nothing to pause.");

  const { data, error } = await ctx.supabase
    .from("automation_workflows")
    .update({ status: "paused" })
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", workflowId)
    .select("id");
  if (error) return internalFailure("Workflow pause failed", error);
  if (!data || data.length === 0) return fail("NOT_FOUND", NOT_FOUND_MESSAGE);

  revalidate(ctx, workflowId);
  return ok();
}

// ---------------------------------------------------------------------------
// Test run
// ---------------------------------------------------------------------------

/** Dry run: shows what each step would do for a sample or a recent event. Sends and changes nothing. */
export async function testWorkflowAction(input: unknown): Promise<ActionResult<DryRunResultDto>> {
  const auth = await authorizeAction<DryRunResultDto>(workspaceSlugOf(input), "automations.manage");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = testWorkflowSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { workflowId, event } = parsed.data;

  const loaded = await loadWorkflow<DryRunResultDto>(ctx, workflowId);
  if (!loaded.ok) return loaded;
  const workflow = toWorkflowDto(loaded.row);
  const { definition } = workflow;
  if (!definition) {
    return fail("VALIDATION", "The saved steps of this workflow are not valid. Open it, fix the steps and save it before testing.");
  }

  const { accounts, error } = await fetchBuilderAccounts(ctx);
  if (error) return internalFailure("Accounts lookup failed", error);

  const outcome = await dryRunWorkflow(ctx, { ...workflow, definition }, event, accounts, new Date());
  if (!outcome.ok) return fail(outcome.code, outcome.message);
  return ok(outcome.result);
}

// ---------------------------------------------------------------------------
// Auto-send opt-in
// ---------------------------------------------------------------------------

const AUTO_SEND_REASONS = {
  workflow_not_found: NOT_FOUND_MESSAGE,
  role_not_allowed: "Only owners and admins can change sending without approval.",
  daily_cap_range: { message: "The daily limit must be between 1 and 10,000.", field: "dailyCap" },
} as const;

/**
 * Lets the workflow send its replies without a person approving each one. Owners and admins
 * only; only for platforms that allow automated replies (never X); a daily limit is required.
 * The database function writes the audit entry.
 */
export async function enableAutoSendAction(input: unknown): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "automations.enable_auto_send");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = enableAutoSendSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { workflowId, dailyCap } = parsed.data;

  // Also proves the workflow belongs to this workspace before the function is called.
  const loaded = await loadWorkflow(ctx, workflowId);
  if (!loaded.ok) return loaded;
  const { definition } = toWorkflowDto(loaded.row);
  if (!definition) return fail("VALIDATION", "The saved steps of this workflow are not valid. Fix and save them first.");

  const failure = await autoSendFailure(ctx, definition);
  if (failure) return failure;

  const { error } = await ctx.supabase.rpc("enable_workflow_auto_send", { p_workflow_id: workflowId, p_daily_cap: dailyCap });
  if (error) return rpcErrorToResult(error, AUTO_SEND_REASONS);

  revalidate(ctx, workflowId);
  return ok();
}

export async function disableAutoSendAction(input: unknown): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "automations.enable_auto_send");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = workflowRefSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { workflowId } = parsed.data;

  const loaded = await loadWorkflow(ctx, workflowId);
  if (!loaded.ok) return loaded;

  const { error } = await ctx.supabase.rpc("disable_workflow_auto_send", { p_workflow_id: workflowId });
  if (error) return rpcErrorToResult(error, AUTO_SEND_REASONS);

  revalidate(ctx, workflowId);
  return ok();
}

// ---------------------------------------------------------------------------
// Run history (older pages)
// ---------------------------------------------------------------------------

/** The next page of the run history, for the "Older runs" button. */
export async function listRunsAction(input: unknown): Promise<ActionResult<RunPageDto>> {
  const auth = await authorizeAction<RunPageDto>(workspaceSlugOf(input), "automations.manage");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = listRunsSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  try {
    return ok(await fetchRunPage(ctx, parsed.data.workflowId, parsed.data.cursor));
  } catch {
    return fail("INTERNAL", "The run history could not be loaded. Try again in a moment.");
  }
}
