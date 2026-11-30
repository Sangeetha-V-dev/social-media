import "server-only";

import { PLATFORM_IDS, type PlatformId } from "@/config/platforms";
import { getAIAvailability } from "@/lib/ai/registry";
import { currentUsagePeriodStart } from "@/lib/ai/usage";
import { can } from "@/lib/dal/permissions";
import { requireWorkspace, requireWorkspacePermission, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";

import { aiPlatformLimits, describeUnavailable, readPlanCreditLimits } from "./run-ai";
import {
  GENERATION_STATUSES,
  type AiStatusDto,
  type AiUsageDto,
  type GenerationStatus,
  type RecentGenerationDto,
} from "./types";

/**
 * Reads of the AI studio. All run with the caller's session, so Row Level Security applies,
 * and all filter by the workspace of the verified membership.
 */

async function readUsage(ctx: WorkspaceContext): Promise<AiUsageDto | null> {
  const planLimits = await readPlanCreditLimits(ctx);
  if (!planLimits) return null;

  const periodStart = currentUsagePeriodStart();
  const { data, error } = await ctx.supabase
    .from("usage_counters")
    .select("value")
    .eq("workspace_id", ctx.workspace.id)
    .eq("metric", "ai_credits")
    .eq("period_start", periodStart)
    .maybeSingle();
  if (error) {
    logger.error("ai.usage_read_failed", { workspaceId: ctx.workspace.id, code: error.code });
    return null;
  }

  const used = data?.value ?? 0;
  const limit = planLimits.aiCreditsPerMonth;
  return { used, limit, remaining: limit === null ? null : Math.max(limit - used, 0), periodStart };
}

/**
 * AI credits of the workspace this month: used, limit and remaining. Null when the plan or
 * the counter cannot be read (shown as "not available", never as zero).
 */
export async function getAiUsage(workspaceSlug: string): Promise<AiUsageDto | null> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "ai.use");
  return readUsage(ctx);
}

function readAvailability(): Pick<AiStatusDto, "available" | "synthetic" | "unavailableReason"> {
  try {
    const availability = getAIAvailability();
    if (availability.available) {
      return { available: true, synthetic: availability.synthetic, unavailableReason: null };
    }
    return { available: false, synthetic: false, unavailableReason: describeUnavailable(availability.reason) };
  } catch {
    logger.error("ai.availability_check_failed", {});
    return { available: false, synthetic: false, unavailableReason: "AI is temporarily unavailable." };
  }
}

/** Whether the AI tools can be used now, whether output is synthetic, and the credit usage. */
export async function getAiStatus(workspaceSlug: string): Promise<AiStatusDto> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "ai.use");
  return { ...readAvailability(), usage: await readUsage(ctx) };
}

/**
 * Like `getAiStatus`, for pages of other sections that only offer an AI control: null when
 * the member's role may not use AI, so the control is simply not rendered.
 */
export async function getAiStatusOrNull(workspaceSlug: string): Promise<AiStatusDto | null> {
  const ctx = await requireWorkspace(workspaceSlug);
  if (!can(ctx.role, "ai.use")) return null;
  return { ...readAvailability(), usage: await readUsage(ctx) };
}

/** Platforms the AI tools can write for: those whose text limits the capability matrix states. */
export function listAiPlatforms(): PlatformId[] {
  const limits = aiPlatformLimits();
  return PLATFORM_IDS.filter((platform) => limits[platform] !== undefined);
}

function toStatus(value: string): GenerationStatus {
  return (GENERATION_STATUSES as readonly string[]).includes(value) ? (value as GenerationStatus) : "failed";
}

const RECENT_MAX = 50;

/** The newest AI generations of the workspace: what, when and the outcome. No content. */
export async function listRecentGenerations(workspaceSlug: string, limit = 10): Promise<RecentGenerationDto[]> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "ai.use");
  const { data, error } = await ctx.supabase
    .from("ai_generations")
    .select("id, kind, status, credits_used, created_at")
    .eq("workspace_id", ctx.workspace.id)
    .order("created_at", { ascending: false })
    .limit(Math.max(1, Math.min(Math.trunc(limit), RECENT_MAX)));
  if (error) {
    logger.error("ai.recent_generations_failed", { workspaceId: ctx.workspace.id, code: error.code });
    throw new Error("The AI history could not be read.");
  }
  return data.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: toStatus(row.status),
    creditsUsed: row.credits_used,
    createdAt: row.created_at,
  }));
}
