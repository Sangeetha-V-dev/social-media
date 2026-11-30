import "server-only";

import type { z } from "zod";

import { PLATFORM_IDS } from "@/config/platforms";
import { validationFailure, workspaceSlugOf, type ActionFailure } from "@/features/workspaces/action-helpers";
import { isAIError, isAINotConfiguredError, isAIUnavailableError, type AINotConfiguredReason } from "@/lib/ai/errors";
import type { AIFeatureOptions, AIFeatureResult } from "@/lib/ai/features";
import type { PlatformLimitOverrides } from "@/lib/ai/guardrails";
import { getAIAvailability } from "@/lib/ai/registry";
import type { AIGenerationKind } from "@/lib/ai/types";
import { AI_CREDIT_COSTS } from "@/lib/ai/types";
import {
  generationRecordFromError,
  generationRecordFromResult,
  parsePlanCreditLimits,
  recordGeneration,
  refundCredits,
  tryConsumeCredits,
  type CreditCheck,
  type PlanCreditLimits,
  type TrustedAIContext,
} from "@/lib/ai/usage";
import { can, type Permission } from "@/lib/dal/permissions";
import { authorizeAction, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/security/rate-limit";
import { PLATFORM_CAPABILITIES } from "@/lib/social/capabilities";
import { fail } from "@/lib/utils/result";
import type { Json } from "@/types/database.types";

import type { AiUsageDto } from "./types";

/**
 * The one wrapper every AI Server Action goes through (docs/PROJECT_ARCHITECTURE.md 8.3):
 *
 *   session -> membership -> `ai.use` (+ extra permissions) -> Zod -> rate limit ->
 *   availability -> prepare (server-side reads) -> atomic credit consumption -> feature
 *   function -> `ai_generations` log (succeeded, blocked or failed) -> refund on failure.
 *
 * Nothing is charged unless a result is returned: every failure after the credits were
 * taken gives them back. A provider outage becomes a friendly error for this one request;
 * it never throws and never blocks anything else.
 *
 * The workspace and user that are charged and logged come from the verified membership,
 * never from the request input.
 */

export const AI_MESSAGES = {
  rateLimited: "You are generating very quickly. Wait a moment and try again.",
  creditsExhausted:
    "This workspace has used all of its AI credits for this month. They renew on the first day of next month.",
  unavailable: "AI is temporarily unavailable. Nothing was charged. Try again in a few minutes.",
  unusable:
    "The AI could not produce a usable result for this request. Nothing was charged. Change the wording and try again.",
  internal: "Something went wrong on our side. Nothing was charged. Try again in a moment.",
} as const;

const NOT_CONFIGURED_MESSAGES: Readonly<Record<AINotConfiguredReason, string>> = {
  missing_api_key: "AI is not set up for this installation yet.",
  missing_model: "AI is not set up for this installation yet.",
  unknown_provider: "AI is not set up for this installation yet.",
  fake_provider_in_production: "AI is switched off for this installation.",
};

/** A sentence for the user for each reason `getAIAvailability()` can give. */
export function describeUnavailable(reason: AINotConfiguredReason): string {
  return NOT_CONFIGURED_MESSAGES[reason];
}

/**
 * Text and hashtag limits of every platform that has an adapter, from the capability matrix
 * (lib/social/capabilities.ts), in the shape the AI features take as `options.platformLimits`.
 */
export function aiPlatformLimits(): PlatformLimitOverrides {
  const limits: { -readonly [K in keyof PlatformLimitOverrides]: PlatformLimitOverrides[K] } = {};
  for (const platform of PLATFORM_IDS) {
    const capabilities = PLATFORM_CAPABILITIES[platform];
    if (!capabilities || !Number.isInteger(capabilities.limits.maxTextLength) || capabilities.limits.maxTextLength < 1) {
      continue;
    }
    limits[platform] = {
      maxTextLength: capabilities.limits.maxTextLength,
      maxHashtags: capabilities.limits.maxHashtags ?? null,
    };
  }
  return limits;
}

export function toUsageDto(check: CreditCheck): AiUsageDto {
  return { used: check.used, limit: check.limit, remaining: check.remaining, periodStart: check.periodStart };
}

/** The plan's monthly AI credits, read with the caller's session. Null when it cannot be read. */
export async function readPlanCreditLimits(
  ctx: Pick<WorkspaceContext, "supabase" | "workspace">,
): Promise<PlanCreditLimits | null> {
  const { data, error } = await ctx.supabase
    .from("subscription_plans")
    .select("limits")
    .eq("id", ctx.workspace.planId)
    .maybeSingle();
  if (error || !data) {
    logger.error("ai.plan_read_failed", { workspaceId: ctx.workspace.id, code: error?.code ?? null });
    return null;
  }
  return parsePlanCreditLimits(data.limits);
}

export type AiRunSpec<Schema extends z.ZodType, Prepared, K extends AIGenerationKind, T> = {
  kind: K;
  /** The raw action input. Must contain `workspaceSlug`. */
  input: unknown;
  schema: Schema;
  /** Permissions needed in addition to `ai.use`. */
  permissions?: readonly Permission[];
  /**
   * Server-side reads the call needs (the comment to answer, the accounts of a campaign).
   * Runs after validation, the rate limit and the availability check, before any credit is
   * taken. Return a failure to stop.
   */
  prepare?: (
    parsed: z.output<Schema>,
    ctx: WorkspaceContext,
  ) => Promise<{ ok: true; prepared: Prepared } | ActionFailure<never>>;
  /** Calls one feature function of lib/ai/features.ts with the given options. */
  run: (
    args: { parsed: z.output<Schema>; prepared: Prepared; ctx: WorkspaceContext },
    options: AIFeatureOptions,
  ) => Promise<AIFeatureResult<K, T>>;
};

export type AiRunSuccess<Schema extends z.ZodType, Prepared, K extends AIGenerationKind, T> = {
  ok: true;
  ctx: WorkspaceContext;
  parsed: z.output<Schema>;
  prepared: Prepared;
  result: AIFeatureResult<K, T>;
  /** Null only when the result exists but its log row could not be written. */
  generationId: string | null;
  synthetic: boolean;
  usage: AiUsageDto;
};

async function refund(workspaceId: string, cost: number): Promise<void> {
  if (cost === 0) return;
  try {
    await refundCredits(workspaceId, cost);
  } catch {
    // The counter stays one credit too high; the reason was logged by lib/ai/usage.
    logger.error("ai.refund_failed", { workspaceId, cost });
  }
}

async function logFailure(context: TrustedAIContext, error: unknown, input: Json): Promise<void> {
  if (!isAIError(error)) return;
  const record = generationRecordFromError(error, input);
  // No context: the provider was never reached (for example "not configured").
  if (!record) return;
  try {
    await recordGeneration(context, record);
  } catch {
    logger.error("ai.failure_log_failed", { workspaceId: context.workspaceId, kind: record.kind });
  }
}

function failureFor(error: unknown): ActionFailure<never> {
  if (!isAIError(error)) return fail("INTERNAL", AI_MESSAGES.internal) as ActionFailure<never>;
  if (isAINotConfiguredError(error)) {
    return fail("NOT_SUPPORTED", describeUnavailable(error.reason)) as ActionFailure<never>;
  }
  if (isAIUnavailableError(error)) return fail("PLATFORM_ERROR", AI_MESSAGES.unavailable) as ActionFailure<never>;
  switch (error.code) {
    case "rate_limited":
      return fail(
        "RATE_LIMITED",
        "The AI provider is busy. Nothing was charged. Try again in a moment.",
        error.retryAfterSeconds === undefined ? undefined : { retryAfterSeconds: error.retryAfterSeconds },
      ) as ActionFailure<never>;
    case "input_rejected":
      // Messages of the AI library name fields and limits only, never content.
      return fail("VALIDATION", error.message) as ActionFailure<never>;
    default:
      return fail("PLATFORM_ERROR", AI_MESSAGES.unusable) as ActionFailure<never>;
  }
}

/** The validated request as it is stored with a failed call: the same fields a success logs. */
function requestForLog(parsed: unknown): Json {
  const json = JSON.parse(JSON.stringify(parsed ?? null)) as Json;
  if (json === null || typeof json !== "object" || Array.isArray(json)) return {};
  return Object.fromEntries(Object.entries(json).filter(([key]) => key !== "workspaceSlug")) as Json;
}

export async function runAi<Schema extends z.ZodType, Prepared, K extends AIGenerationKind, T>(
  spec: AiRunSpec<Schema, Prepared, K, T>,
): Promise<AiRunSuccess<Schema, Prepared, K, T> | ActionFailure<never>> {
  // 1-3. Session, membership, permission.
  const auth = await authorizeAction<never>(workspaceSlugOf(spec.input), "ai.use");
  if (!auth.ok) return auth;
  const { ctx } = auth;
  for (const permission of spec.permissions ?? []) {
    if (!can(ctx.role, permission)) {
      return fail("FORBIDDEN", "Your role does not allow this action.") as ActionFailure<never>;
    }
  }

  // 4. Input, with the length caps of the AI library.
  const validated = spec.schema.safeParse(spec.input);
  if (!validated.success) return validationFailure<never>(validated.error);
  const parsed = validated.data;

  // 5. Rate limit, per user.
  const limit = await rateLimit("aiGeneration", ctx.user.id);
  if (!limit.allowed) {
    return fail("RATE_LIMITED", AI_MESSAGES.rateLimited, {
      retryAfterSeconds: limit.retryAfterSeconds,
    }) as ActionFailure<never>;
  }

  // 6. Availability: no credit is touched when AI is switched off.
  let synthetic: boolean;
  try {
    const availability = getAIAvailability();
    if (!availability.available) {
      return fail("NOT_SUPPORTED", describeUnavailable(availability.reason)) as ActionFailure<never>;
    }
    synthetic = availability.synthetic;
  } catch {
    logger.error("ai.availability_check_failed", { workspaceId: ctx.workspace.id });
    return fail("PLATFORM_ERROR", AI_MESSAGES.unavailable) as ActionFailure<never>;
  }

  // 7. Server-side reads of the call.
  let prepared = undefined as Prepared;
  if (spec.prepare) {
    const outcome = await spec.prepare(parsed, ctx);
    if (!outcome.ok) return outcome;
    prepared = outcome.prepared;
  }

  // 8. Credits: check and take in one database transaction.
  const cost = AI_CREDIT_COSTS[spec.kind];
  const planLimits = await readPlanCreditLimits(ctx);
  if (!planLimits) return fail("INTERNAL", AI_MESSAGES.internal) as ActionFailure<never>;
  let credits: CreditCheck;
  try {
    credits = await tryConsumeCredits(ctx.workspace.id, planLimits, { cost });
  } catch {
    return fail("INTERNAL", AI_MESSAGES.internal) as ActionFailure<never>;
  }
  if (!credits.allowed) return fail("LIMIT_REACHED", AI_MESSAGES.creditsExhausted) as ActionFailure<never>;

  // 9. The provider call.
  const trusted: TrustedAIContext = { workspaceId: ctx.workspace.id, userId: ctx.user.id };
  let result: AIFeatureResult<K, T>;
  try {
    result = await spec.run({ parsed, prepared, ctx }, { platformLimits: aiPlatformLimits() });
  } catch (error) {
    // 10b. Failed or blocked: give the credit back and keep a log row when the provider was reached.
    await refund(ctx.workspace.id, cost);
    await logFailure(trusted, error, requestForLog(parsed));
    if (isAIError(error)) {
      logger.warn("ai.generation_failed", { workspaceId: ctx.workspace.id, kind: spec.kind, code: error.code });
    } else {
      logger.error("ai.generation_crashed", {
        workspaceId: ctx.workspace.id,
        kind: spec.kind,
        reason: error instanceof Error ? error.name : "unknown",
      });
    }
    return failureFor(error);
  }

  // 10a. Success: log with tokens, latency and the credits charged.
  let generationId: string | null = null;
  try {
    generationId = (await recordGeneration(trusted, generationRecordFromResult(result))).id;
  } catch {
    // The result is real and was paid for; it is returned without a log reference.
    logger.error("ai.success_log_failed", { workspaceId: ctx.workspace.id, kind: spec.kind });
  }

  return { ok: true, ctx, parsed, prepared, result, generationId, synthetic, usage: toUsageDto(credits) };
}
