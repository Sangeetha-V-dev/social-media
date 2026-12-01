import "server-only";

import { isPlatformId, type PlatformId } from "@/config/platforms";
import { resolveEngagementCapabilities } from "@/features/engagement/capabilities";
import { ingestComment, ingestMessage, markCommentReplied, type IngestAccount } from "@/features/engagement/ingest";
import { isAIError } from "@/lib/ai/errors";
import { draftReply } from "@/lib/ai/features";
import { getAIAvailability } from "@/lib/ai/registry";
import { AI_CREDIT_COSTS, type AIProvider } from "@/lib/ai/types";
import {
  generationRecordFromError,
  generationRecordFromResult,
  parsePlanCreditLimits,
  recordGeneration,
  refundCredits,
  tryConsumeCredits,
} from "@/lib/ai/usage";
import { logActivity } from "@/lib/audit/log";
import { definitionFromColumns, triggerSchema } from "@/lib/automations/definition";
import type { ScheduleTrigger } from "@/lib/automations/schedule";
import type { StoredAutomationEvent } from "@/lib/automations/types";
import type { CronJobContext, CronJobStats } from "@/lib/cron/run-job";
import { logger } from "@/lib/logger";
import { notify } from "@/lib/notifications/notify";
import { getAdapterContext } from "@/lib/social/oauth/tokens";
import { getAdapter } from "@/lib/social/registry";
import type { AdapterContext, SocialAdapter } from "@/lib/social/types";
import { createAdminClient, type AdminSupabaseClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database.types";

import {
  runAutomationPass,
  type AutomationStore,
  type EngineOptions,
  type EngineRun,
  type EngineWorkflow,
  type LoadedEvent,
  type ScheduleWorkflow,
} from "./engine";
import type { ActionAccount, ActionContext, CommentTarget, ConversationTarget, ExecutorDeps } from "./executors";
import type { StepResult } from "./types";

/**
 * The automation worker (docs/PROJECT_ARCHITECTURE.md section 10), called by
 * `/api/cron/run-automations`. This file holds the Supabase and platform side of the engine;
 * the decisions are in `engine.ts` and `executors.ts`.
 *
 * The admin client bypasses Row Level Security. Every workspace id used here comes from a
 * row the job itself read (`automation_runs`, `automation_workflows`), never from a request,
 * and every statement is filtered by it.
 *
 * Nothing is sent to a platform except through an adapter method, and only from
 * `executeOutbound` after the checks described there.
 */

class StoreError extends Error {
  constructor(step: string, code: string | null | undefined) {
    super(`Automation store failed: ${step}${code ? ` (${code})` : ""}`);
    this.name = "AutomationStoreError";
  }
}

type DbError = { code?: string | null } | null;

function check(step: string, error: DbError): void {
  if (error) throw new StoreError(step, error.code);
}

const RUN_COLUMNS = "id, workspace_id, workflow_id, trigger_event, steps";

type RunRow = { id: string; workspace_id: string; workflow_id: string; trigger_event: unknown; steps: unknown };

function toEngineRun(row: RunRow): EngineRun {
  return { id: row.id, workspaceId: row.workspace_id, workflowId: row.workflow_id, triggerEvent: row.trigger_event, steps: row.steps };
}

const DECIDED_SUGGESTION_STATUSES = ["sent", "rejected", "expired", "failed"];
/** Runs counted against the caps: the ones that really started. */
const STARTED_RUN_STATUSES = ["running", "waiting_approval", "succeeded", "failed"];

type AccountRow = {
  id: string;
  workspace_id: string;
  platform: string;
  display_name: string;
  external_account_id: string;
  status: string;
  capabilities: unknown;
};

function toActionAccount(row: AccountRow | null): ActionAccount | null {
  if (!row || !isPlatformId(row.platform)) return null;
  const usable = row.status !== "disconnected";
  const capabilities = resolveEngagementCapabilities(row.platform, row.capabilities);
  return {
    id: row.id,
    platform: row.platform,
    displayName: row.display_name,
    externalAccountId: row.external_account_id,
    canReplyToComments: usable && capabilities.comments.reply.allowed,
    canSendMessages: usable && capabilities.messaging.send.allowed,
  };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export function createSupabaseAutomationStore(admin: AdminSupabaseClient): AutomationStore {
  async function loadAccount(workspaceId: string, accountId: string): Promise<AccountRow | null> {
    const { data, error } = await admin
      .from("social_accounts")
      .select("id, workspace_id, platform, display_name, external_account_id, status, capabilities")
      .eq("workspace_id", workspaceId)
      .eq("id", accountId)
      .maybeSingle();
    check("social_accounts.load", error);
    return data;
  }

  async function loadComment(workspaceId: string, commentId: string) {
    const { data, error } = await admin
      .from("comments")
      .select(
        "id, social_account_id, post_variant_id, external_comment_id, external_post_id, parent_comment_id, direction, author_external_id, author_name, body, status, sentiment, platform_created_at",
      )
      .eq("workspace_id", workspaceId)
      .eq("id", commentId)
      .maybeSingle();
    check("comments.load", error);
    return data;
  }

  async function loadMessage(workspaceId: string, messageId: string) {
    const { data, error } = await admin
      .from("messages")
      .select("id, conversation_id, direction, sender_type, body, platform_created_at, created_at")
      .eq("workspace_id", workspaceId)
      .eq("id", messageId)
      .maybeSingle();
    check("messages.load", error);
    return data;
  }

  async function loadPostText(workspaceId: string, postVariantId: string | null): Promise<string | null> {
    if (!postVariantId) return null;
    const { data: variant, error } = await admin
      .from("post_variants")
      .select("content, post_id")
      .eq("workspace_id", workspaceId)
      .eq("id", postVariantId)
      .maybeSingle();
    check("post_variants.load", error);
    if (!variant) return null;
    if (variant.content && variant.content.trim() !== "") return variant.content;
    const { data: post, error: postError } = await admin
      .from("posts")
      .select("content")
      .eq("workspace_id", workspaceId)
      .eq("id", variant.post_id)
      .maybeSingle();
    check("posts.load", postError);
    return post?.content && post.content.trim() !== "" ? post.content : null;
  }

  async function loadCommentEvent(event: StoredAutomationEvent): Promise<LoadedEvent> {
    const comment = await loadComment(event.workspaceId, event.entityId);
    if (!comment) return { found: false, reason: "The comment no longer exists." };
    if (comment.status === "deleted") return { found: false, reason: "The comment was deleted on the platform." };

    let threadExternalCommentId = comment.external_comment_id;
    if (comment.parent_comment_id) {
      const { data: parent, error } = await admin
        .from("comments")
        .select("external_comment_id")
        .eq("workspace_id", event.workspaceId)
        .eq("id", comment.parent_comment_id)
        .maybeSingle();
      check("comments.load_parent", error);
      if (parent) threadExternalCommentId = parent.external_comment_id;
    }

    const account = await loadAccount(event.workspaceId, comment.social_account_id);
    const sentiment = comment.sentiment === "positive" || comment.sentiment === "neutral" || comment.sentiment === "negative" ? comment.sentiment : null;
    return {
      found: true,
      inbound: comment.direction === "inbound",
      account: toActionAccount(account),
      target: {
        kind: "comment",
        id: comment.id,
        externalCommentId: comment.external_comment_id,
        externalPostId: comment.external_post_id,
        threadExternalCommentId,
        body: comment.body,
        authorName: comment.author_name,
        postText: await loadPostText(event.workspaceId, comment.post_variant_id),
      },
      facts: { platform: account?.platform ?? null, accountId: comment.social_account_id, text: comment.body, sentiment },
    };
  }

  async function loadMessageEvent(event: StoredAutomationEvent): Promise<LoadedEvent> {
    const message = await loadMessage(event.workspaceId, event.entityId);
    if (!message) return { found: false, reason: "The message no longer exists." };

    const { data: conversation, error } = await admin
      .from("conversations")
      .select("id, social_account_id, participant_external_id, participant_name, last_inbound_at")
      .eq("workspace_id", event.workspaceId)
      .eq("id", message.conversation_id)
      .maybeSingle();
    check("conversations.load", error);
    if (!conversation) return { found: false, reason: "The conversation no longer exists." };

    const account = await loadAccount(event.workspaceId, conversation.social_account_id);
    return {
      found: true,
      inbound: message.direction === "inbound" && message.sender_type === "contact",
      account: toActionAccount(account),
      target: {
        kind: "conversation",
        id: conversation.id,
        messageId: message.id,
        body: message.body,
        participantExternalId: conversation.participant_external_id,
        participantName: conversation.participant_name,
        lastInboundAt: conversation.last_inbound_at,
      },
      facts: { platform: account?.platform ?? null, accountId: conversation.social_account_id, text: message.body, sentiment: null },
    };
  }

  async function loadPostEvent(event: StoredAutomationEvent): Promise<LoadedEvent> {
    const { data: variant, error } = await admin
      .from("post_variants")
      .select("id, social_account_id, platform")
      .eq("workspace_id", event.workspaceId)
      .eq("id", event.entityId)
      .maybeSingle();
    check("post_variants.load_event", error);
    if (!variant) return { found: false, reason: "The post no longer exists." };
    return {
      found: true,
      inbound: true,
      account: null,
      target: null,
      facts: { platform: variant.platform, accountId: variant.social_account_id, text: null, sentiment: null },
    };
  }

  return {
    async listActiveScheduleWorkflows(): Promise<ScheduleWorkflow[]> {
      const { data, error } = await admin
        .from("automation_workflows")
        .select("id, workspace_id, trigger_config")
        .eq("status", "active")
        .eq("trigger_type", "schedule")
        .order("id")
        .limit(500);
      check("automation_workflows.list_schedules", error);
      const rows = data ?? [];
      if (rows.length === 0) return [];

      const { data: workspaces, error: workspaceError } = await admin
        .from("workspaces")
        .select("id, timezone")
        .in("id", [...new Set(rows.map((row) => row.workspace_id))])
        .is("deleted_at", null);
      check("workspaces.list_timezones", workspaceError);
      const timezones = new Map((workspaces ?? []).map((workspace) => [workspace.id, workspace.timezone]));

      const result: ScheduleWorkflow[] = [];
      for (const row of rows) {
        const timezone = timezones.get(row.workspace_id);
        const config = typeof row.trigger_config === "object" && row.trigger_config !== null && !Array.isArray(row.trigger_config) ? row.trigger_config : {};
        const trigger = triggerSchema.safeParse({ ...config, type: "schedule" });
        if (!timezone || !trigger.success || trigger.data.type !== "schedule") continue;
        result.push({ id: row.id, workspaceId: row.workspace_id, timezone, trigger: trigger.data as ScheduleTrigger });
      }
      return result;
    },

    async enqueueRun(input) {
      const { data, error } = await admin
        .from("automation_runs")
        .upsert(
          {
            workspace_id: input.workspaceId,
            workflow_id: input.workflowId,
            dedupe_key: input.dedupeKey,
            trigger_event: input.triggerEvent,
          },
          { onConflict: "workflow_id,dedupe_key", ignoreDuplicates: true },
        )
        .select("id");
      check("automation_runs.enqueue", error);
      return (data?.length ?? 0) > 0;
    },

    async listStaleRunningRuns(startedBefore, limit) {
      const { data, error } = await admin
        .from("automation_runs")
        .select(RUN_COLUMNS)
        .eq("status", "running")
        .lt("started_at", startedBefore.toISOString())
        .order("started_at")
        .limit(limit);
      check("automation_runs.list_stale", error);
      return (data ?? []).map(toEngineRun);
    },

    async listWaitingRuns(limit) {
      // Runs with a decided suggestion first, so a long approval queue never hides them.
      const { data: decided, error: decidedError } = await admin
        .from("ai_reply_suggestions")
        .select("automation_run_id")
        .not("automation_run_id", "is", null)
        .in("status", DECIDED_SUGGESTION_STATUSES)
        .order("updated_at", { ascending: false })
        .limit(limit * 4);
      check("ai_reply_suggestions.list_decided", decidedError);
      const decidedIds = [...new Set((decided ?? []).map((row) => row.automation_run_id).filter((id): id is string => id !== null))];

      const runs = new Map<string, EngineRun>();
      if (decidedIds.length > 0) {
        const { data, error } = await admin
          .from("automation_runs")
          .select(RUN_COLUMNS)
          .eq("status", "waiting_approval")
          .in("id", decidedIds)
          .limit(limit);
        check("automation_runs.list_decided", error);
        for (const row of data ?? []) runs.set(row.id, toEngineRun(row));
      }

      // And the longest-waiting runs: their suggestion may have been removed with its comment.
      const { data: oldest, error: oldestError } = await admin
        .from("automation_runs")
        .select(RUN_COLUMNS)
        .eq("status", "waiting_approval")
        .order("updated_at")
        .limit(limit);
      check("automation_runs.list_waiting", oldestError);
      for (const row of oldest ?? []) runs.set(row.id, toEngineRun(row));
      return [...runs.values()];
    },

    async listSuggestions(workspaceId, runId) {
      const { data, error } = await admin
        .from("ai_reply_suggestions")
        .select("id, status")
        .eq("workspace_id", workspaceId)
        .eq("automation_run_id", runId);
      check("ai_reply_suggestions.list_for_run", error);
      return data ?? [];
    },

    async deferRun(runId, until) {
      const { error } = await admin.rpc("defer_automation_run", { p_run_id: runId, p_until: until.toISOString() });
      check("defer_automation_run", error);
    },

    async claimRuns(batchSize, workerId) {
      const { data, error } = await admin.rpc("claim_automation_runs", { p_batch_size: batchSize, p_worker_id: workerId });
      check("claim_automation_runs", error);
      return (data ?? []).map(toEngineRun);
    },

    async finishRun(runId, status, steps: StepResult[], errorMessage) {
      const { data, error } = await admin.rpc("finish_automation_run", {
        p_run_id: runId,
        p_status: status,
        p_steps: steps as unknown as Json,
        ...(errorMessage ? { p_error_message: errorMessage } : {}),
      });
      check("finish_automation_run", error);
      return typeof data === "string" ? data : "";
    },

    async getWorkflow(workspaceId, workflowId): Promise<EngineWorkflow | null> {
      const { data, error } = await admin
        .from("automation_workflows")
        .select("id, workspace_id, name, status, trigger_type, trigger_config, conditions, actions, auto_send_enabled, auto_send_daily_cap")
        .eq("workspace_id", workspaceId)
        .eq("id", workflowId)
        .maybeSingle();
      check("automation_workflows.load", error);
      if (!data) return null;

      const { data: workspace, error: workspaceError } = await admin
        .from("workspaces")
        .select("slug, timezone")
        .eq("id", workspaceId)
        .maybeSingle();
      check("workspaces.load", workspaceError);
      if (!workspace) return null;

      const parsed = definitionFromColumns(data);
      return {
        id: data.id,
        workspaceId: data.workspace_id,
        workspaceSlug: workspace.slug,
        timezone: workspace.timezone,
        name: data.name,
        status: data.status,
        definition: parsed.ok ? parsed.definition : null,
        autoSendEnabled: data.auto_send_enabled,
        autoSendDailyCap: data.auto_send_daily_cap,
      };
    },

    async countRunsStartedSince({ workspaceId, workflowId, since, excludeRunId }) {
      let query = admin
        .from("automation_runs")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId)
        .gte("started_at", since.toISOString())
        .neq("id", excludeRunId)
        .in("status", STARTED_RUN_STATUSES);
      if (workflowId) query = query.eq("workflow_id", workflowId);
      const { count, error } = await query;
      check("automation_runs.count_recent", error);
      return count ?? 0;
    },

    async loadEvent(event) {
      if (event.type === "comment_received") return loadCommentEvent(event);
      if (event.type === "message_received") return loadMessageEvent(event);
      if (event.type === "post_published" || event.type === "post_failed") return loadPostEvent(event);
      return { found: false, reason: "This trigger has no stored event." };
    },

    async isAuthorNew(event) {
      if (event.type === "comment_received") {
        const comment = await loadComment(event.workspaceId, event.entityId);
        if (!comment || !comment.author_external_id) return null;
        const { count, error } = await admin
          .from("comments")
          .select("id", { count: "exact", head: true })
          .eq("workspace_id", event.workspaceId)
          .eq("social_account_id", comment.social_account_id)
          .eq("author_external_id", comment.author_external_id)
          .eq("direction", "inbound")
          .lt("platform_created_at", comment.platform_created_at)
          .neq("id", comment.id);
        check("comments.count_author", error);
        return (count ?? 0) === 0;
      }
      if (event.type === "message_received") {
        const message = await loadMessage(event.workspaceId, event.entityId);
        if (!message) return null;
        const { count, error } = await admin
          .from("messages")
          .select("id", { count: "exact", head: true })
          .eq("workspace_id", event.workspaceId)
          .eq("conversation_id", message.conversation_id)
          .eq("direction", "inbound")
          .lt("created_at", message.created_at)
          .neq("id", message.id);
        check("messages.count_author", error);
        return (count ?? 0) === 0;
      }
      return null;
    },

    async recordAutoPause(workflow) {
      await logActivity(
        { workspaceId: workflow.workspaceId, actorId: null, actorType: "automation" },
        "automation.auto_paused",
        { type: "automation_workflow", id: workflow.id },
        { reason: "five_consecutive_failures" },
      );
    },
  };
}

// ---------------------------------------------------------------------------
// Dependencies of the actions
// ---------------------------------------------------------------------------

export type AutomationWorkerDeps = {
  admin?: AdminSupabaseClient;
  now?: () => Date;
  /** Adapter lookup, for tests. Defaults to the registry. */
  getAdapter?: (platform: PlatformId) => SocialAdapter;
  /** Token lookup, for tests. Defaults to `getAdapterContext`. */
  getAdapterContext?: (ref: { socialAccountId: string; workspaceId: string }) => Promise<AdapterContext>;
  /** AI provider, for tests (the fake provider). Defaults to the configured provider. */
  aiProvider?: AIProvider;
  engine?: EngineOptions;
};

function ingestAccount(ctx: ActionContext, account: ActionAccount): IngestAccount {
  return { id: account.id, workspaceId: ctx.workspaceId, platform: account.platform, externalAccountId: account.externalAccountId };
}

export function createExecutorDeps(admin: AdminSupabaseClient, deps: AutomationWorkerDeps = {}): ExecutorDeps {
  const adapterFor = deps.getAdapter ?? ((platform: PlatformId) => getAdapter(platform));
  const contextFor = deps.getAdapterContext ?? ((ref: { socialAccountId: string; workspaceId: string }) => getAdapterContext(ref));
  const automationActor = (workspaceId: string) => ({ workspaceId, actorId: null, actorType: "automation" as const });

  return {
    async listRecipients(workspaceId, group) {
      let query = admin.from("workspace_members").select("user_id").eq("workspace_id", workspaceId).eq("status", "active");
      if (group === "admins") query = query.in("role", ["owner", "admin"]);
      const { data, error } = await query;
      check("workspace_members.list_recipients", error);
      return (data ?? []).map((row) => row.user_id);
    },

    async notify(userIds, payload) {
      const result = await notify(userIds, payload);
      return { ok: result.ok, recipients: result.recipients };
    },

    async isActiveMember(workspaceId, userId) {
      const { data, error } = await admin
        .from("workspace_members")
        .select("id")
        .eq("workspace_id", workspaceId)
        .eq("user_id", userId)
        .eq("status", "active")
        .maybeSingle();
      check("workspace_members.find", error);
      return data !== null;
    },

    async assign(workspaceId, target, userId) {
      const { error } =
        target.kind === "comment"
          ? await admin.from("comments").update({ assigned_to: userId }).eq("workspace_id", workspaceId).eq("id", target.id)
          : await admin.from("conversations").update({ assigned_to: userId }).eq("workspace_id", workspaceId).eq("id", target.id);
      check(`${target.kind}.assign`, error);
    },

    async archive(workspaceId, target) {
      const { error } =
        target.kind === "comment"
          ? await admin
              .from("comments")
              .update({ status: "archived" })
              .eq("workspace_id", workspaceId)
              .eq("id", target.id)
              .in("status", ["new", "read", "replied"])
          : await admin.from("conversations").update({ status: "closed" }).eq("workspace_id", workspaceId).eq("id", target.id);
      check(`${target.kind}.archive`, error);
    },

    async draftReply(input) {
      if (!deps.aiProvider) {
        const availability = getAIAvailability();
        if (!availability.available) return { status: "unavailable", reason: "Skipped: AI is not set up in this environment, so no draft was written." };
      }

      const { data: workspace, error } = await admin.from("workspaces").select("plan_id").eq("id", input.workspaceId).maybeSingle();
      check("workspaces.load_plan", error);
      const { data: plan, error: planError } = workspace
        ? await admin.from("subscription_plans").select("limits").eq("id", workspace.plan_id).maybeSingle()
        : { data: null, error: null };
      check("subscription_plans.load", planError);
      // An unreadable plan gives 0 credits, never unlimited AI.
      const limits = parsePlanCreditLimits(plan?.limits);

      const cost = AI_CREDIT_COSTS.reply;
      const credits = await tryConsumeCredits(input.workspaceId, limits, { cost, client: admin });
      if (!credits.allowed) {
        return { status: "unavailable", reason: "Skipped: this month's AI credits of the plan are used up, so no draft was written." };
      }

      const context = { workspaceId: input.workspaceId, userId: null };
      const request = {
        targetType: input.targetType,
        platform: input.platform,
        incomingText: input.incomingText,
        authorName: input.authorName ?? undefined,
        postText: input.postText ?? undefined,
        tone: input.tone,
        brandNotes: input.brandNotes,
      };
      try {
        const result = await draftReply(request as Parameters<typeof draftReply>[0], deps.aiProvider ? { provider: deps.aiProvider } : undefined);
        const generation = await recordGeneration(context, generationRecordFromResult(result), admin);
        return { status: "drafted", text: result.data.text, generationId: generation.id };
      } catch (error) {
        // The call failed: give the credit back and keep the failure in the AI log.
        await refundCredits(input.workspaceId, cost, admin).catch(() => undefined);
        if (isAIError(error)) {
          const record = generationRecordFromError(error, { targetType: input.targetType, platform: input.platform });
          if (record) await recordGeneration(context, record, admin).catch(() => undefined);
        }
        throw error;
      }
    },

    async createSuggestion(input) {
      // Only the newest draft for a target can be approved: an older one that still waits
      // is closed as `expired` first, exactly as features/ai-replies/worker.ts does.
      const targetColumn = input.targetType === "comment" ? "comment_id" : "conversation_id";
      const targetId = input.targetType === "comment" ? input.commentId : input.conversationId;
      if (targetId) {
        const { error: closeError } = await admin
          .from("ai_reply_suggestions")
          .update({ status: "expired" })
          .eq("workspace_id", input.workspaceId)
          .eq(targetColumn, targetId)
          .eq("status", "pending_approval");
        check("ai_reply_suggestions.supersede", closeError);
      }

      const { data, error } = await admin
        .from("ai_reply_suggestions")
        .insert({
          workspace_id: input.workspaceId,
          target_type: input.targetType,
          comment_id: input.commentId,
          conversation_id: input.conversationId,
          ai_generation_id: input.aiGenerationId,
          automation_run_id: input.runId,
          suggested_text: input.text,
          status: "pending_approval",
          expires_at: input.expiresAt?.toISOString() ?? null,
        })
        .select("id")
        .single();
      check("ai_reply_suggestions.insert", error);
      if (!data) throw new StoreError("ai_reply_suggestions.insert_returned_nothing", null);
      return { id: data.id };
    },

    async reserveAutoSend(workflowId, dailyCap) {
      // One counter per workflow and 24-hour window, incremented atomically in the database.
      const { data, error } = await admin.rpc("check_rate_limit", {
        p_key: `automationAutoSend:workflow:${workflowId}`,
        p_max: dailyCap,
        p_window_seconds: 86_400,
      });
      if (error) {
        // Without an answer the reply must not go out unreviewed: it falls back to approval.
        logger.error("Auto-send cap could not be checked", { workflowId, code: error.code });
        return false;
      }
      return data === true;
    },

    async releaseAutoSend(workflowId) {
      // The same key and window as `reserveAutoSend`. Decremented atomically in the database.
      const { error } = await admin.rpc("release_rate_limit", {
        p_key: `automationAutoSend:workflow:${workflowId}`,
        p_window_seconds: 86_400,
      });
      if (error) {
        logger.error("Auto-send slot could not be given back", { workflowId, code: error.code });
        return false;
      }
      return true;
    },

    async sendCommentReply(ctx, account, target: CommentTarget, text) {
      const adapter = adapterFor(account.platform);
      if (!adapter.replyToComment) throw new StoreError("adapter.reply_not_supported", null);
      const adapterCtx = await contextFor({ socialAccountId: account.id, workspaceId: ctx.workspaceId });
      const sent = await adapter.replyToComment(adapterCtx, {
        externalCommentId: target.externalCommentId,
        externalPostId: target.externalPostId,
        text,
      });

      // The reply is public from here on: audit it whatever happens next.
      await logActivity(automationActor(ctx.workspaceId), "comment.replied", { type: "comment", id: target.id }, {
        platform: account.platform,
        socialAccountId: account.id,
        automated: true,
        workflowId: ctx.workflowId,
        runId: ctx.runId,
        length: text.length,
      });

      try {
        // Stored as the account's own comment (direction `outbound`, no member), so the
        // platform's echo of it is recognised as own activity and starts no run.
        const ingest = ingestAccount(ctx, account);
        await ingestComment(
          admin,
          ingest,
          {
            externalCommentId: sent.externalId,
            externalPostId: target.externalPostId,
            externalParentId: target.threadExternalCommentId,
            authorExternalId: account.externalAccountId,
            authorName: account.displayName,
            authorAvatarUrl: null,
            body: text,
            isHidden: false,
            isOwn: true,
            platformCreatedAt: ctx.now,
          },
          { repliedBy: null, markParentReplied: false },
        );
        await markCommentReplied(admin, ingest, target.id, null);
      } catch (error) {
        logger.error("Automated reply was sent but not stored", { runId: ctx.runId, reason: error instanceof Error ? error.name : "unknown" });
      }
      return { externalId: sent.externalId };
    },

    async sendMessage(ctx, account, target: ConversationTarget, text) {
      const adapter = adapterFor(account.platform);
      if (!adapter.sendMessage || !target.participantExternalId) throw new StoreError("adapter.message_not_supported", null);
      const adapterCtx = await contextFor({ socialAccountId: account.id, workspaceId: ctx.workspaceId });
      const sent = await adapter.sendMessage(adapterCtx, {
        recipientExternalId: target.participantExternalId,
        text,
        // The adapter refuses outside the platform's reply window as well.
        lastInboundAt: target.lastInboundAt ? new Date(target.lastInboundAt) : null,
      });

      await logActivity(automationActor(ctx.workspaceId), "message.sent", { type: "conversation", id: target.id }, {
        platform: account.platform,
        socialAccountId: account.id,
        automated: true,
        workflowId: ctx.workflowId,
        runId: ctx.runId,
        length: text.length,
      });

      try {
        await ingestMessage(
          admin,
          ingestAccount(ctx, account),
          target.id,
          {
            externalMessageId: sent.externalId,
            direction: "outbound",
            messageType: "text",
            body: text,
            attachments: [],
            senderExternalId: account.externalAccountId,
            platformCreatedAt: ctx.now,
          },
          { senderType: "automation" },
        );
      } catch (error) {
        logger.error("Automated message was sent but not stored", { runId: ctx.runId, reason: error instanceof Error ? error.name : "unknown" });
      }
      return { externalId: sent.externalId };
    },

    async createDraftPost(input) {
      // `create_post_with_variants` needs a user session, so the worker writes the two tables
      // itself. The post is a draft with source `automation`; nothing is scheduled or published.
      let accountIds: string[] = [];
      if (input.accountIds.length > 0) {
        const { data: accounts, error } = await admin
          .from("social_accounts")
          .select("id")
          .eq("workspace_id", input.workspaceId)
          .in("id", input.accountIds)
          .neq("status", "disconnected");
        check("social_accounts.list_for_post", error);
        accountIds = (accounts ?? []).map((account) => account.id);
      }

      const { data: post, error: postError } = await admin
        .from("posts")
        .insert({ workspace_id: input.workspaceId, title: input.title, content: input.content, status: "draft", source: "automation" })
        .select("id")
        .single();
      check("posts.insert", postError);
      if (!post) throw new StoreError("posts.insert_returned_nothing", null);

      if (accountIds.length > 0) {
        const { error: variantError } = await admin.from("post_variants").insert(
          // `platform` is copied from the account by a database trigger.
          accountIds.map((accountId) => ({ workspace_id: input.workspaceId, post_id: post.id, social_account_id: accountId, platform: "" })),
        );
        if (variantError) {
          await admin.from("posts").delete().eq("workspace_id", input.workspaceId).eq("id", post.id);
          check("post_variants.insert", variantError);
        }
      }
      return { postId: post.id };
    },
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * One pass of the automation engine. Idempotent and safe to overlap: runs are claimed with
 * `for update skip locked`, schedule slots and events are deduplicated by key.
 */
export async function runAutomations(ctx: CronJobContext, deps: AutomationWorkerDeps = {}): Promise<CronJobStats> {
  const admin = deps.admin ?? createAdminClient();
  const log = logger.child({ job: "run-automations", runId: ctx.runId });

  const stats = await runAutomationPass(ctx, createSupabaseAutomationStore(admin), createExecutorDeps(admin, deps), {
    now: deps.now,
    logError: (message, fields) => log.error(message, fields),
    ...deps.engine,
  });
  return { ...stats };
}
