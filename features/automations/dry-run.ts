import "server-only";

import { evaluateConditions, type ConditionFacts } from "@/lib/automations/conditions";
import { CONDITION_LABELS, type WorkflowDefinition } from "@/lib/automations/definition";
import { utcToZonedDateTime } from "@/lib/utils/timezone";

import { resolveTargetedAccounts } from "./capability";
import { executeAction, type ActionAccount, type ActionContext, type ActionTarget, type ExecutorDeps } from "./executors";
import type { TestEvent } from "./schemas";
import type { BuilderAccountDto, DryRunResultDto, DryRunStepDto, StepStatus, WorkflowDto } from "./types";
import type { StoreContext } from "./workflow-store";

/**
 * Test run of a workflow: evaluates the conditions and describes what each action would do,
 * against a made-up event or a recent real one. It reads with the caller's session (Row
 * Level Security) and never writes, sends or calls AI: the executors run with `dryRun: true`
 * and with dependencies that throw if anything reaches them.
 */

const SAMPLE_ID = "00000000-0000-4000-8000-000000000000";

/** Every dependency refuses: a dry run that reaches one is a bug, and it still sends nothing. */
export const DRY_RUN_DEPS: ExecutorDeps = new Proxy({} as ExecutorDeps, {
  get(_target, property) {
    return () => {
      throw new Error(`A test run must not call ${String(property)}.`);
    };
  },
});

const OUTCOMES: Readonly<Record<StepStatus, DryRunStepDto["outcome"]>> = {
  succeeded: "would_run",
  skipped: "would_skip",
  waiting_approval: "would_wait",
  failed: "would_fail",
};

function toActionAccount(account: BuilderAccountDto | null): ActionAccount | null {
  if (!account) return null;
  return {
    id: account.id,
    platform: account.platform,
    displayName: account.displayName,
    // Not needed: nothing is sent in a test run.
    externalAccountId: "",
    canReplyToComments: account.canReplyToComments,
    canSendMessages: account.canSendMessages,
  };
}

function localTime(now: Date, timeZone: string): string | null {
  try {
    return utcToZonedDateTime(now, timeZone).time;
  } catch {
    return null;
  }
}

type Prepared = { facts: ConditionFacts; account: ActionAccount | null; target: ActionTarget | null };

export type DryRunFailure = { ok: false; code: "NOT_FOUND" | "INTERNAL" | "VALIDATION"; message: string };

function sampleEvent(
  definition: WorkflowDefinition,
  event: Extract<TestEvent, { kind: "sample" }>,
  accounts: readonly BuilderAccountDto[],
  now: Date,
  timeZone: string,
): Prepared {
  const trigger = definition.trigger.type;
  const chosen =
    (event.accountId ? accounts.find((account) => account.id === event.accountId) : undefined) ??
    (event.platform ? accounts.find((account) => account.platform === event.platform) : undefined) ??
    (event.accountId || event.platform ? undefined : resolveTargetedAccounts(definition, accounts).accounts[0]) ??
    null;

  let target: ActionTarget | null = null;
  if (trigger === "comment_received") {
    target = {
      kind: "comment",
      id: SAMPLE_ID,
      externalCommentId: "sample",
      externalPostId: "sample",
      threadExternalCommentId: "sample",
      body: event.text ?? "",
      authorName: null,
      postText: null,
    };
  } else if (trigger === "message_received") {
    target = {
      kind: "conversation",
      id: SAMPLE_ID,
      messageId: SAMPLE_ID,
      body: event.text ?? "",
      participantExternalId: "sample",
      participantName: null,
      // A sample message counts as just received: the reply window is open.
      lastInboundAt: now.toISOString(),
    };
  }

  return {
    facts: {
      platform: event.platform ?? chosen?.platform ?? null,
      accountId: chosen?.id ?? null,
      text: event.text ?? null,
      sentiment: event.sentiment ?? null,
      authorIsNew: event.authorIsNew ?? null,
      localTime: event.time ?? localTime(now, timeZone),
    },
    account: toActionAccount(chosen),
    target,
  };
}

async function recentEvent(
  ctx: StoreContext,
  definition: WorkflowDefinition,
  entityId: string,
  accounts: readonly BuilderAccountDto[],
  timeZone: string,
): Promise<Prepared | DryRunFailure> {
  const trigger = definition.trigger.type;
  const needsAuthor = definition.conditions.some((condition) => condition.type === "author_is_new");
  const notFound: DryRunFailure = { ok: false, code: "NOT_FOUND", message: "That comment or message no longer exists. Choose another one." };
  const internal: DryRunFailure = { ok: false, code: "INTERNAL", message: "The event could not be loaded. Try again in a moment." };

  if (trigger === "comment_received") {
    const { data: comment, error } = await ctx.supabase
      .from("comments")
      .select("id, social_account_id, external_comment_id, external_post_id, author_external_id, author_name, body, sentiment, platform_created_at")
      .eq("workspace_id", ctx.workspace.id)
      .eq("id", entityId)
      .eq("direction", "inbound")
      .maybeSingle();
    if (error) return internal;
    if (!comment) return notFound;

    let authorIsNew: boolean | null = null;
    if (needsAuthor && comment.author_external_id) {
      const { count, error: countError } = await ctx.supabase
        .from("comments")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", ctx.workspace.id)
        .eq("social_account_id", comment.social_account_id)
        .eq("author_external_id", comment.author_external_id)
        .eq("direction", "inbound")
        .lt("platform_created_at", comment.platform_created_at)
        .neq("id", comment.id);
      if (countError) return internal;
      authorIsNew = (count ?? 0) === 0;
    }

    const account = accounts.find((item) => item.id === comment.social_account_id) ?? null;
    const sentiment = comment.sentiment === "positive" || comment.sentiment === "neutral" || comment.sentiment === "negative" ? comment.sentiment : null;
    return {
      facts: {
        platform: account?.platform ?? null,
        accountId: comment.social_account_id,
        text: comment.body,
        sentiment,
        authorIsNew,
        localTime: localTime(new Date(comment.platform_created_at), timeZone),
      },
      account: toActionAccount(account),
      target: {
        kind: "comment",
        id: comment.id,
        externalCommentId: comment.external_comment_id,
        externalPostId: comment.external_post_id,
        threadExternalCommentId: comment.external_comment_id,
        body: comment.body,
        authorName: comment.author_name,
        postText: null,
      },
    };
  }

  if (trigger === "message_received") {
    const { data: message, error } = await ctx.supabase
      .from("messages")
      .select("id, conversation_id, body, created_at")
      .eq("workspace_id", ctx.workspace.id)
      .eq("id", entityId)
      .eq("direction", "inbound")
      .maybeSingle();
    if (error) return internal;
    if (!message) return notFound;

    const { data: conversation, error: conversationError } = await ctx.supabase
      .from("conversations")
      .select("id, social_account_id, participant_external_id, participant_name, last_inbound_at")
      .eq("workspace_id", ctx.workspace.id)
      .eq("id", message.conversation_id)
      .maybeSingle();
    if (conversationError) return internal;
    if (!conversation) return notFound;

    let authorIsNew: boolean | null = null;
    if (needsAuthor) {
      const { count, error: countError } = await ctx.supabase
        .from("messages")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", ctx.workspace.id)
        .eq("conversation_id", conversation.id)
        .eq("direction", "inbound")
        .lt("created_at", message.created_at)
        .neq("id", message.id);
      if (countError) return internal;
      authorIsNew = (count ?? 0) === 0;
    }

    const account = accounts.find((item) => item.id === conversation.social_account_id) ?? null;
    return {
      facts: {
        platform: account?.platform ?? null,
        accountId: conversation.social_account_id,
        text: message.body,
        sentiment: null,
        authorIsNew,
        localTime: localTime(new Date(message.created_at), timeZone),
      },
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
    };
  }

  return { ok: false, code: "VALIDATION", message: "This trigger has no recent events to choose from. Use a sample instead." };
}

export async function dryRunWorkflow(
  ctx: StoreContext & { workspace: { slug: string; timezone: string } },
  workflow: WorkflowDto & { definition: WorkflowDefinition },
  event: TestEvent,
  accounts: readonly BuilderAccountDto[],
  now: Date,
): Promise<{ ok: true; result: DryRunResultDto } | DryRunFailure> {
  const { definition } = workflow;
  const timeZone = ctx.workspace.timezone;

  let prepared: Prepared;
  if (event.kind === "sample") {
    prepared = sampleEvent(definition, event, accounts, now, timeZone);
  } else {
    const loaded = await recentEvent(ctx, definition, event.entityId, accounts, timeZone);
    if ("ok" in loaded) return loaded;
    prepared = loaded;
  }

  const outcome = evaluateConditions(definition.conditions, prepared.facts);
  const steps: DryRunStepDto[] = outcome.results.map((result, index) => ({
    kind: "conditions",
    index,
    type: result.type,
    outcome: result.matched ? "matched" : "not_matched",
    message: `${CONDITION_LABELS[result.type]}: ${result.reason}`,
  }));

  if (outcome.matched) {
    const actionContext: ActionContext = {
      runId: SAMPLE_ID,
      workflowId: workflow.id,
      workflowName: workflow.name,
      workspaceId: ctx.workspace.id,
      workspaceSlug: ctx.workspace.slug,
      trigger: definition.trigger.type,
      account: prepared.account,
      target: prepared.target,
      autoSend: { enabled: workflow.autoSend.enabled, dailyCap: workflow.autoSend.dailyCap },
      now,
      dryRun: true,
    };
    for (const [index, action] of definition.actions.entries()) {
      const step = await executeAction(action, index, actionContext, DRY_RUN_DEPS);
      steps.push({ kind: "action", index, type: action.type, outcome: OUTCOMES[step.status], message: step.message });
    }
  }

  return { ok: true, result: { conditionsMatched: outcome.matched, steps, nothingSent: true } };
}
