import "server-only";

import { decodeCursor, encodeCursor, keysetAfter } from "@/features/engagement/cursor";
import { listWorkspaceMembers } from "@/features/team/queries";
import { getAIAvailability } from "@/lib/ai/registry";
import { isTriggerType } from "@/lib/automations/definition";
import type { AutomationTriggerType } from "@/lib/automations/types";
import { requireWorkspacePermission, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { uuidSchema } from "@/lib/validations/common";

import type {
  BuilderMemberDto,
  BuilderOptionsDto,
  RecentEventDto,
  RunPageDto,
  WorkflowDto,
  WorkflowListItemDto,
} from "./types";
import {
  fetchBuilderAccounts,
  fetchWorkflowRow,
  isWorkflowStatus,
  RUN_COLUMNS,
  toRunDto,
  toWorkflowDto,
  type StoreContext,
} from "./workflow-store";

/**
 * Reads for the automation pages. Owners and admins only (`automations.manage`); a missing
 * permission gives the not-found page. Row Level Security applies to every query.
 */

const RUN_PAGE_SIZE = 20;
const RECENT_EVENT_COUNT = 10;
const PREVIEW_CHARS = 160;

function fail(event: string, error: { code?: string | null; message?: string | null }): never {
  logger.error(event, { code: error.code ?? null, reason: error.message ?? null });
  throw new Error(event);
}

export async function listWorkflows(workspaceSlug: string): Promise<WorkflowListItemDto[]> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "automations.manage");
  const { data, error } = await ctx.supabase
    .from("automation_workflows")
    .select("id, name, description, status, trigger_type, actions, auto_send_enabled, last_run_at, updated_at")
    .eq("workspace_id", ctx.workspace.id)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) fail("Workflows could not be loaded", error);

  return (data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    status: isWorkflowStatus(row.status) ? row.status : "draft",
    triggerType: isTriggerType(row.trigger_type) ? row.trigger_type : "comment_received",
    actionCount: Array.isArray(row.actions) ? row.actions.length : 0,
    autoSendEnabled: row.auto_send_enabled,
    lastRunAt: row.last_run_at,
    updatedAt: row.updated_at,
  }));
}

/** Null for an id that is not a workflow of this workspace. */
export async function getWorkflow(workspaceSlug: string, workflowId: string): Promise<WorkflowDto | null> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "automations.manage");
  if (!uuidSchema.safeParse(workflowId).success) return null;
  const { row, error } = await fetchWorkflowRow(ctx, workflowId);
  if (error) fail("Workflow could not be loaded", error);
  return row ? toWorkflowDto(row) : null;
}

/** Run history of one workflow, newest first, with a keyset cursor. */
export async function fetchRunPage(ctx: StoreContext, workflowId: string, cursor: string | null | undefined): Promise<RunPageDto> {
  let query = ctx.supabase
    .from("automation_runs")
    .select(RUN_COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .eq("workflow_id", workflowId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(RUN_PAGE_SIZE + 1);
  const decoded = decodeCursor(cursor);
  if (decoded) query = query.or(keysetAfter("created_at", decoded));

  const { data, error } = await query;
  if (error) fail("Run history could not be loaded", error);

  const rows = data ?? [];
  const page = rows.slice(0, RUN_PAGE_SIZE);
  const last = page[page.length - 1];
  return {
    items: page.map(toRunDto),
    nextCursor: rows.length > RUN_PAGE_SIZE && last ? encodeCursor(last.created_at, last.id) : null,
  };
}

export async function listRuns(workspaceSlug: string, workflowId: string, cursor?: string | null): Promise<RunPageDto> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "automations.manage");
  if (!uuidSchema.safeParse(workflowId).success) return { items: [], nextCursor: null };
  return fetchRunPage(ctx, workflowId, cursor);
}

export async function fetchBuilderMembers(workspaceSlug: string): Promise<BuilderMemberDto[]> {
  const members = await listWorkspaceMembers(workspaceSlug);
  return members
    .filter((member) => member.status === "active")
    .map((member) => ({ userId: member.userId, name: member.fullName ?? "Member without a name", isSelf: member.isSelf }));
}

/** Everything the builder form offers: accounts with their capabilities, members, AI state. */
export async function getBuilderOptions(workspaceSlug: string): Promise<BuilderOptionsDto> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "automations.manage");
  const [{ accounts, error }, members] = await Promise.all([fetchBuilderAccounts(ctx), fetchBuilderMembers(workspaceSlug)]);
  if (error) fail("Accounts could not be loaded", error);
  return { timezone: ctx.workspace.timezone, accounts, members, aiAvailable: getAIAvailability().available };
}

function preview(text: string | null): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  const points = Array.from(clean);
  return points.length <= PREVIEW_CHARS ? clean : `${points.slice(0, PREVIEW_CHARS - 1).join("")}…`;
}

async function accountNames(ctx: WorkspaceContext, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await ctx.supabase
    .from("social_accounts")
    .select("id, display_name")
    .eq("workspace_id", ctx.workspace.id)
    .in("id", [...new Set(ids)]);
  if (error) fail("Accounts could not be loaded", error);
  return new Map((data ?? []).map((row) => [row.id, row.display_name]));
}

/** The latest inbound comments or messages, to choose one for a test run. Empty for other triggers. */
export async function listRecentEvents(workspaceSlug: string, trigger: AutomationTriggerType): Promise<RecentEventDto[]> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "automations.manage");

  if (trigger === "comment_received") {
    const { data, error } = await ctx.supabase
      .from("comments")
      .select("id, body, author_name, social_account_id, platform_created_at")
      .eq("workspace_id", ctx.workspace.id)
      .eq("direction", "inbound")
      .neq("status", "deleted")
      .order("platform_created_at", { ascending: false })
      .limit(RECENT_EVENT_COUNT);
    if (error) fail("Recent comments could not be loaded", error);
    const names = await accountNames(ctx, (data ?? []).map((row) => row.social_account_id));
    return (data ?? []).map((row) => ({
      entityId: row.id,
      preview: preview(row.body),
      authorName: row.author_name,
      accountName: names.get(row.social_account_id) ?? null,
      occurredAt: row.platform_created_at,
    }));
  }

  if (trigger === "message_received") {
    const { data, error } = await ctx.supabase
      .from("messages")
      .select("id, body, created_at, platform_created_at")
      .eq("workspace_id", ctx.workspace.id)
      .eq("direction", "inbound")
      .order("created_at", { ascending: false })
      .limit(RECENT_EVENT_COUNT);
    if (error) fail("Recent messages could not be loaded", error);
    return (data ?? []).map((row) => ({
      entityId: row.id,
      preview: preview(row.body) || "[No text]",
      authorName: null,
      accountName: null,
      occurredAt: row.platform_created_at ?? row.created_at,
    }));
  }

  return [];
}
