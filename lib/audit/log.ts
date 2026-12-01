import "server-only";

import { isIP } from "node:net";

import { headers } from "next/headers";

import { isSensitiveKey, logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database.types";

/**
 * Audit log writer. docs/SECURITY_ARCHITECTURE.md section 14.
 *
 * - Writes `activity_logs` with the admin client (the table has no insert grant for users).
 * - The workspace id must come from a trusted context (a verified membership or a job row),
 *   never from request input.
 * - Never throws: a failed audit write is logged and the caller continues.
 * - Metadata is a summary. Secrets and message bodies are removed before the insert.
 */

export type AuditActorType = "user" | "system" | "automation" | "webhook";

/** Explicit form, for workers, webhooks and account-level actions. */
export type AuditActor = {
  workspaceId: string | null;
  actorId: string | null;
  actorType?: AuditActorType;
};

/** Structural match for `WorkspaceContext` from lib/dal/workspace. */
export type AuditWorkspaceContext = {
  workspace: { id: string };
  user: { id: string };
};

export type AuditContext = AuditActor | AuditWorkspaceContext;

export type AuditEntity = {
  /** Singular snake_case name, for example `workspace_member`. */
  type: string;
  id?: string | null;
};

export type AuditMetadata = Readonly<Record<string, unknown>>;

/** Same rule as the `activity_logs.action` check constraint. */
const ACTION_PATTERN = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Keys whose values are user-written content, which the audit log must not keep. */
const CONTENT_KEY_PATTERN = /^(body|content|text|message|caption|html|comment|reply|prompt|raw)$/i;

export const AUDIT_REDACTED = "[REDACTED]";
export const AUDIT_OMITTED = "[OMITTED]";

const MAX_STRING_LENGTH = 500;
const MAX_ARRAY_LENGTH = 50;
const MAX_DEPTH = 5;
const MAX_USER_AGENT_LENGTH = 512;

function sanitizeValue(value: unknown, depth: number): Json {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    return value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}…` : value;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value !== "object") return null;
  if (depth >= MAX_DEPTH) return "[MaxDepth]";

  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_LENGTH).map((item) => sanitizeValue(item, depth + 1));
  }
  if (value instanceof Error) return { name: value.name };

  const output: Record<string, Json> = {};
  for (const [key, item] of Object.entries(value)) {
    if (isSensitiveKey(key)) output[key] = AUDIT_REDACTED;
    else if (CONTENT_KEY_PATTERN.test(key)) output[key] = AUDIT_OMITTED;
    else output[key] = sanitizeValue(item, depth + 1);
  }
  return output;
}

/**
 * Returns a JSON-safe copy of `metadata` without secrets (tokens, passwords, cookies,
 * keys) and without content fields (`body`, `text`, `message`, …). Long strings are cut.
 */
export function sanitizeAuditMetadata(metadata: AuditMetadata | null | undefined): Record<string, Json> {
  if (!metadata) return {};
  const sanitized = sanitizeValue(metadata, 0);
  return sanitized !== null && typeof sanitized === "object" && !Array.isArray(sanitized)
    ? (sanitized as Record<string, Json>)
    : {};
}

type RequestInfo = { ipAddress: string | null; userAgent: string | null };

/** First address of `X-Forwarded-For` (or `X-Real-IP`), only when it is a real IP address. */
export function parseClientIp(forwardedFor: string | null, realIp: string | null): string | null {
  const candidate = forwardedFor?.split(",")[0]?.trim() || realIp?.trim() || "";
  return isIP(candidate) ? candidate : null;
}

async function readRequestInfo(): Promise<RequestInfo> {
  try {
    const headerList = await headers();
    const userAgent = headerList.get("user-agent");
    return {
      ipAddress: parseClientIp(headerList.get("x-forwarded-for"), headerList.get("x-real-ip")),
      userAgent: userAgent ? userAgent.slice(0, MAX_USER_AGENT_LENGTH) : null,
    };
  } catch {
    // Outside a request (cron worker, script, test): there are no headers.
    return { ipAddress: null, userAgent: null };
  }
}

function resolveActor(ctx: AuditContext): Required<AuditActor> {
  if ("workspace" in ctx) {
    return { workspaceId: ctx.workspace.id, actorId: ctx.user.id, actorType: "user" };
  }
  return {
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    actorType: ctx.actorType ?? (ctx.actorId ? "user" : "system"),
  };
}

/**
 * Appends one audit entry.
 *
 * @param ctx      A `WorkspaceContext`, or `{ workspaceId, actorId, actorType }`.
 * @param action   Dotted lower-case name, for example `member.invited`.
 * @param entity   What the action touched. `id` must be a UUID or is left out.
 * @param metadata Short before/after summary. No tokens, passwords or message bodies.
 * @returns true when the row was written. Never throws.
 *
 * @example
 * await logActivity(ctx, "member.removed", { type: "workspace_member", id: memberId }, { role });
 */
export async function logActivity(
  ctx: AuditContext,
  action: string,
  entity?: AuditEntity | null,
  metadata?: AuditMetadata | null,
): Promise<boolean> {
  try {
    if (!ACTION_PATTERN.test(action)) {
      logger.error("Audit entry refused: invalid action name", { action });
      return false;
    }

    const actor = resolveActor(ctx);
    const request = await readRequestInfo();
    const entityId = entity?.id && UUID_PATTERN.test(entity.id) ? entity.id : null;

    const { error } = await createAdminClient()
      .from("activity_logs")
      .insert({
        workspace_id: actor.workspaceId,
        actor_id: actor.actorId,
        actor_type: actor.actorType,
        action,
        entity_type: entity?.type ?? null,
        entity_id: entityId,
        metadata: sanitizeAuditMetadata(metadata),
        ip_address: request.ipAddress,
        user_agent: request.userAgent,
      });

    if (error) {
      logger.error("Audit entry could not be written", {
        action,
        workspaceId: actor.workspaceId,
        code: error.code,
        reason: error.message,
      });
      return false;
    }
    return true;
  } catch (error) {
    logger.error("Audit entry could not be written", { action, error });
    return false;
  }
}
