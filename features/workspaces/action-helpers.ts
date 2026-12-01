import { z } from "zod";

import { logger } from "@/lib/logger";
import { fail, type ActionErrorCode, type ActionResult } from "@/lib/utils/result";

/**
 * Helpers shared by the Server Actions of the workspaces, team and profile features.
 * No secrets and no I/O besides the logger.
 */

export type ActionFailure<T = never> = Extract<ActionResult<T>, { ok: false }>;

const INTERNAL_MESSAGE = "Something went wrong on our side. Try again in a moment.";

/** Turns a Zod error into a `VALIDATION` result with per-field messages. */
export function validationFailure<T = never>(
  error: z.ZodError,
  message = "Check the highlighted fields and try again.",
): ActionFailure<T> {
  const fieldErrors: Record<string, string[]> = {};
  for (const [field, messages] of Object.entries(z.flattenError(error).fieldErrors)) {
    if (Array.isArray(messages) && messages.length > 0) fieldErrors[field] = messages;
  }
  return fail<T>("VALIDATION", message, { fieldErrors }) as ActionFailure<T>;
}

/** The part of a PostgREST error that the database functions of this project fill in. */
export type RpcErrorLike = {
  /** Stable code raised by the function: UNAUTHENTICATED, FORBIDDEN, NOT_FOUND, … */
  message: string;
  /** Short machine-readable reason, for example `slug_taken`. */
  details?: string | null;
  /** SQLSTATE. Only logged. */
  code?: string | null;
};

const RPC_CODES = [
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION",
  "CONFLICT",
  "LIMIT_REACHED",
] as const satisfies readonly ActionErrorCode[];

type RpcCode = (typeof RPC_CODES)[number];

const DEFAULT_MESSAGES: Record<RpcCode, string> = {
  UNAUTHENTICATED: "Sign in to continue.",
  FORBIDDEN: "Your role does not allow this action.",
  NOT_FOUND: "This item does not exist or you do not have access to it.",
  VALIDATION: "Some of the values are not valid. Check them and try again.",
  CONFLICT: "This cannot be done right now because something changed. Reload and try again.",
  LIMIT_REACHED: "This workspace has reached a limit of its plan.",
};

/** A message for one `details` value. With `field`, it is also returned as a field error. */
export type RpcReasonMessage = string | { message: string; field: string };

function isRpcCode(value: string): value is RpcCode {
  return (RPC_CODES as readonly string[]).includes(value);
}

/**
 * Maps a database function error to an `ActionResult` failure.
 *
 * The functions raise a stable code as the error MESSAGE and a short reason as DETAIL
 * (supabase/migrations/…_workspaces_and_members.sql). Anything else (network failure, a
 * constraint the function did not expect) becomes `INTERNAL` and is logged; its text is
 * never shown to the user.
 *
 * @param reasons Messages keyed by the `details` reason, for wording that fits the screen.
 */
export function rpcErrorToResult<T = never>(
  error: RpcErrorLike,
  reasons: Readonly<Record<string, RpcReasonMessage>> = {},
): ActionFailure<T> {
  const code = error.message.trim();
  if (!isRpcCode(code)) {
    logger.error("Database function failed", {
      sqlState: error.code ?? null,
      reason: error.message,
      details: error.details ?? null,
    });
    return fail<T>("INTERNAL", INTERNAL_MESSAGE) as ActionFailure<T>;
  }

  const reason = error.details ? reasons[error.details] : undefined;
  if (reason === undefined) return fail<T>(code, DEFAULT_MESSAGES[code]) as ActionFailure<T>;
  if (typeof reason === "string") return fail<T>(code, reason) as ActionFailure<T>;
  return fail<T>(code, reason.message, {
    fieldErrors: { [reason.field]: [reason.message] },
  }) as ActionFailure<T>;
}

/**
 * For a table write that a database trigger may refuse with one of the stable codes (plan
 * limit, closed invitation, …): the failure for that refusal, or null when the error is
 * something else (the caller then answers with `internalFailure`).
 */
export function databaseRefusal<T = never>(
  error: RpcErrorLike,
  reasons: Readonly<Record<string, RpcReasonMessage>> = {},
): ActionFailure<T> | null {
  return isRpcCode(error.message.trim()) ? rpcErrorToResult<T>(error, reasons) : null;
}

/** For unexpected table errors: logs the database text and returns a generic `INTERNAL`. */
export function internalFailure<T = never>(
  event: string,
  error: { code?: string | null; message?: string | null },
): ActionFailure<T> {
  logger.error(event, { code: error.code ?? null, reason: error.message ?? null });
  return fail<T>("INTERNAL", INTERNAL_MESSAGE) as ActionFailure<T>;
}

/**
 * Reads `workspaceSlug` from unvalidated action input so the membership check can run
 * before the full Zod parse. A missing or non-text value becomes "" and is answered with
 * NOT_FOUND by the workspace lookup.
 */
export function workspaceSlugOf(input: unknown): string {
  if (typeof input !== "object" || input === null || !("workspaceSlug" in input)) return "";
  const slug = input.workspaceSlug;
  return typeof slug === "string" ? slug : "";
}
