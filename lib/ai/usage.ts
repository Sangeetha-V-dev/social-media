import "server-only";

import { z } from "zod";

import { logger } from "@/lib/logger";
import { createAdminClient, type AdminSupabaseClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database.types";

import { AIError, type AIErrorCode } from "./errors";
import type { AIFeatureResult } from "./features";
import { AI_CREDIT_COSTS, type AIFinishReason, type AIGenerationKind, type AIUsage } from "./types";

/**
 * AI credits (`usage_counters`, metric `ai_credits`) and the `ai_generations` log.
 *
 * These functions use the admin client, which bypasses Row Level Security. `workspaceId`
 * and `userId` must come from a trusted source: the verified session and membership check
 * of the calling Server Action, or a job row. Never pass a value from request input.
 *
 * Nothing here checks permissions or rate limits; the Server Action wrapper does.
 */

/** Where the workspace and user of a call come from: a verified session or a job row. */
export type TrustedAIContext = {
  readonly workspaceId: string;
  /** `null` for automation and background jobs. */
  readonly userId: string | null;
};

/** Same values as the `ai_generations.status` check constraint. */
export type GenerationStatus = "succeeded" | "failed" | "blocked";

export type GenerationRecord = {
  readonly kind: AIGenerationKind;
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  /** The request as the user submitted it. Visible to workspace members through RLS. */
  readonly input: Json;
  readonly output?: Json | null;
  readonly usage?: AIUsage;
  /** Default: `AI_CREDIT_COSTS[kind]` for a success, 0 otherwise. */
  readonly creditsUsed?: number;
  readonly status: GenerationStatus;
  readonly errorMessage?: string | null;
  /** Wall-clock time of the provider call. Left empty when the provider was never reached. */
  readonly latencyMs?: number | null;
  readonly finishReason?: AIFinishReason | null;
  /** The provider's own request ID, for a support request to the provider. */
  readonly providerRequestId?: string | null;
  /** True when the first output was malformed and the repair attempt produced the result. */
  readonly repaired?: boolean;
};

/** A successful feature result as an `ai_generations` row. */
export function generationRecordFromResult(result: AIFeatureResult<AIGenerationKind, unknown>): GenerationRecord {
  return {
    kind: result.kind,
    provider: result.provider,
    model: result.model,
    promptVersion: result.promptVersion,
    input: result.log.input,
    output: result.log.output,
    usage: result.usage,
    creditsUsed: result.credits,
    status: "succeeded",
    latencyMs: result.latencyMs,
    finishReason: result.finishReason,
    providerRequestId: result.requestId,
    repaired: result.repaired,
  };
}

const AI_CREDITS_METRIC = "ai_credits";
const MAX_ERROR_MESSAGE_CHARS = 500;
const MAX_REQUEST_ID_CHARS = 200;

/** Inserts one `ai_generations` row and returns its ID. */
export async function recordGeneration(
  context: TrustedAIContext,
  record: GenerationRecord,
  client: AdminSupabaseClient = createAdminClient(),
): Promise<{ id: string }> {
  const creditsUsed = record.creditsUsed ?? (record.status === "succeeded" ? AI_CREDIT_COSTS[record.kind] : 0);
  const { data, error } = await client
    .from("ai_generations")
    .insert({
      workspace_id: context.workspaceId,
      user_id: context.userId,
      kind: record.kind,
      provider: record.provider,
      model: record.model,
      prompt_version: record.promptVersion,
      input: record.input ?? {},
      output: record.output ?? null,
      input_tokens: record.usage?.inputTokens ?? null,
      output_tokens: record.usage?.outputTokens ?? null,
      credits_used: creditsUsed,
      status: record.status,
      error_message: record.errorMessage?.slice(0, MAX_ERROR_MESSAGE_CHARS) ?? null,
      latency_ms:
        typeof record.latencyMs === "number" && Number.isFinite(record.latencyMs)
          ? Math.max(0, Math.round(record.latencyMs))
          : null,
      finish_reason: record.finishReason ?? null,
      provider_request_id: record.providerRequestId?.slice(0, MAX_REQUEST_ID_CHARS) ?? null,
      repaired: record.repaired ?? false,
    })
    .select("id")
    .single();

  if (error !== null || data === null) {
    logger.error("ai.usage.record_failed", { kind: record.kind, status: record.status, code: error?.code });
    throw new Error("The AI generation could not be recorded.");
  }
  return { id: data.id };
}

const BLOCKED_CODES: ReadonlySet<AIErrorCode> = new Set(["refused", "input_rejected", "output_rejected"]);

/**
 * The `ai_generations` row for a failed call. `blocked` means a guardrail or the provider
 * refused the content; `failed` means a technical failure. Returns `null` when the error
 * happened before a feature function attached its context (for example "not configured").
 */
export function generationRecordFromError(error: AIError, input: Json): GenerationRecord | null {
  if (error.context === undefined) return null;
  return {
    kind: error.context.kind,
    provider: error.context.provider,
    model: error.context.model,
    promptVersion: error.context.promptVersion,
    input,
    output: null,
    usage: error.usage,
    creditsUsed: 0,
    status: BLOCKED_CODES.has(error.code) ? "blocked" : "failed",
    errorMessage: `${error.code}: ${error.message}`,
    providerRequestId: error.requestId,
  };
}

// ---------------------------------------------------------------------------
// Credits
// ---------------------------------------------------------------------------

export type PlanCreditLimits = {
  /** Credits per calendar month (UTC). `null` means unlimited. */
  readonly aiCreditsPerMonth: number | null;
};

const planLimitsSchema = z.object({ ai_credits_per_month: z.number().int().nonnegative() });

/**
 * Reads `ai_credits_per_month` from a `subscription_plans.limits` value. A missing or
 * invalid value gives 0 credits: an unreadable plan never means unlimited AI.
 */
export function parsePlanCreditLimits(limits: unknown): PlanCreditLimits {
  const parsed = planLimitsSchema.safeParse(limits);
  return { aiCreditsPerMonth: parsed.success ? parsed.data.ai_credits_per_month : 0 };
}

/** First day of the current UTC month, the `period_start` of monthly usage counters. */
export function currentUsagePeriodStart(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

export type CreditCheck = {
  readonly allowed: boolean;
  readonly used: number;
  readonly limit: number | null;
  /** `null` when the plan is unlimited. Never negative. */
  readonly remaining: number | null;
  readonly periodStart: string;
};

export type CreditCheckOptions = {
  /** Credits the planned call will cost. Default 1. */
  readonly cost?: number;
  readonly now?: Date;
  readonly client?: AdminSupabaseClient;
};

/**
 * Whether the workspace can spend `cost` more credits this month. Read-only: use it to show
 * the balance and to disable a button. It does not reserve anything, so it is not the check
 * that guards a call; that is `tryConsumeCredits`.
 */
export async function checkCredits(
  workspaceId: string,
  planLimits: PlanCreditLimits,
  options: CreditCheckOptions = {},
): Promise<CreditCheck> {
  const client = options.client ?? createAdminClient();
  const cost = options.cost ?? 1;
  const periodStart = currentUsagePeriodStart(options.now);

  const { data, error } = await client
    .from("usage_counters")
    .select("value")
    .eq("workspace_id", workspaceId)
    .eq("metric", AI_CREDITS_METRIC)
    .eq("period_start", periodStart)
    .maybeSingle();
  if (error !== null) {
    logger.error("ai.usage.credit_check_failed", { code: error.code });
    throw new Error("AI credit usage could not be read.");
  }

  const used = data?.value ?? 0;
  const limit = planLimits.aiCreditsPerMonth;
  if (limit === null) return { allowed: true, used, limit, remaining: null, periodStart };
  return { allowed: used + cost <= limit, used, limit, remaining: Math.max(limit - used, 0), periodStart };
}

async function incrementCredits(workspaceId: string, amount: number, client: AdminSupabaseClient): Promise<number> {
  const { data, error } = await client.rpc("increment_usage", {
    p_workspace_id: workspaceId,
    p_metric: AI_CREDITS_METRIC,
    p_amount: amount,
  });
  if (error !== null || typeof data !== "number") {
    logger.error("ai.usage.credit_update_failed", { code: error?.code });
    throw new Error("AI credit usage could not be updated.");
  }
  return data;
}

const consumeResultSchema = z.object({
  allowed: z.boolean(),
  used: z.number().int().nonnegative(),
  limit: z.number().int().nonnegative().nullable(),
  remaining: z.number().int().nonnegative().nullable(),
});

export type CreditConsumeOptions = {
  /** Credits the call costs. Default 1. */
  readonly cost?: number;
  readonly now?: Date;
  readonly client?: AdminSupabaseClient;
};

/**
 * Checks the monthly limit and takes the credits in one database transaction
 * (`consume_ai_credits`, which locks the workspace's counter): parallel requests cannot spend
 * past the limit together.
 *
 * - `allowed: false`: nothing was taken; `used` is the unchanged total.
 * - `allowed: true`: the credits are taken. Give them back with `refundCredits` when the call
 *   then fails.
 *
 * Call it before the provider. Throws when the database cannot be reached: without an
 * answer, the call must not go ahead.
 */
export async function tryConsumeCredits(
  workspaceId: string,
  planLimits: PlanCreditLimits,
  options: CreditConsumeOptions = {},
): Promise<CreditCheck> {
  const client = options.client ?? createAdminClient();
  const cost = options.cost ?? 1;
  assertCreditAmount(cost);
  const limit = planLimits.aiCreditsPerMonth;

  const { data, error } = await client.rpc("consume_ai_credits", {
    p_workspace_id: workspaceId,
    p_amount: cost,
    // Left out for an unlimited plan: the function's default is "no limit".
    ...(limit === null ? {} : { p_limit: limit }),
  });
  const parsed = error === null ? consumeResultSchema.safeParse(data) : null;
  if (error !== null || parsed === null || !parsed.success) {
    logger.error("ai.usage.credit_consume_failed", { code: error?.code });
    throw new Error("AI credit usage could not be updated.");
  }

  return {
    allowed: parsed.data.allowed,
    used: parsed.data.used,
    limit: parsed.data.limit,
    remaining: parsed.data.remaining,
    periodStart: currentUsagePeriodStart(options.now),
  };
}

function assertCreditAmount(amount: number): void {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new AIError("input_rejected", "A credit amount must be a whole number that is not negative.");
  }
}

/**
 * Adds `amount` credits to this month's counter without looking at the plan limit. Returns
 * the new total. For a call a user asked for, use `tryConsumeCredits`.
 */
export async function consumeCredits(
  workspaceId: string,
  amount: number,
  client: AdminSupabaseClient = createAdminClient(),
): Promise<number> {
  assertCreditAmount(amount);
  return incrementCredits(workspaceId, amount, client);
}

/** Gives back credits taken for a call that then failed. The counter never goes below 0. */
export async function refundCredits(
  workspaceId: string,
  amount: number,
  client: AdminSupabaseClient = createAdminClient(),
): Promise<number> {
  assertCreditAmount(amount);
  return incrementCredits(workspaceId, -amount, client);
}
