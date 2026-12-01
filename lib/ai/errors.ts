import "server-only";

import type { AIGenerationKind, AIUsage } from "./types";

/**
 * Typed errors of the AI library. Messages are written by this library: they never contain
 * the API key, prompt text, user content or raw provider response bodies.
 */

export const AI_ERROR_CODES = [
  /** AI is switched off or incompletely configured. Callers disable AI buttons. */
  "not_configured",
  /** The provider rejected the credentials (HTTP 401/403). */
  "auth",
  /** The provider rejected the request (other 4xx). Retrying the same request cannot help. */
  "invalid_request",
  "rate_limited",
  "overloaded",
  /** Provider 5xx. */
  "provider_error",
  "network",
  "timeout",
  /** The provider declined to answer (`stop_reason: "refusal"`). */
  "refused",
  /** The output hit the token ceiling before it was complete. */
  "truncated",
  /** The output was not valid JSON for the schema, also after the repair attempt. */
  "invalid_output",
  /** The request input failed validation (empty, too long, unknown option). */
  "input_rejected",
  /** The output failed a guardrail (empty, too long for the platform, HTML, ...). */
  "output_rejected",
] as const;

export type AIErrorCode = (typeof AI_ERROR_CODES)[number];

/** Filled in by `features.ts` so a failed call can still be logged to `ai_generations`. */
export type AIErrorContext = {
  readonly kind: AIGenerationKind;
  readonly promptVersion: string;
  readonly provider: string;
  readonly model: string;
};

export type AIErrorOptions = {
  readonly retryable?: boolean;
  /** HTTP status from the provider, when there was a response. */
  readonly status?: number;
  /** The provider's request ID, for support tickets. */
  readonly requestId?: string | null;
  readonly retryAfterSeconds?: number;
  /** Tokens already spent on the failed call, when known. */
  readonly usage?: AIUsage;
  readonly cause?: unknown;
};

export class AIError extends Error {
  readonly code: AIErrorCode;
  readonly retryable: boolean;
  readonly status: number | undefined;
  readonly requestId: string | null;
  readonly retryAfterSeconds: number | undefined;
  readonly usage: AIUsage | undefined;
  /** Set once by the feature function that ran the call. */
  context: AIErrorContext | undefined;

  constructor(code: AIErrorCode, message: string, options: AIErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AIError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.status = options.status;
    this.requestId = options.requestId ?? null;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.usage = options.usage;
    this.context = undefined;
  }
}

export type AINotConfiguredReason =
  | "missing_api_key"
  | "missing_model"
  | "unknown_provider"
  | "fake_provider_in_production";

/** Thrown by `getAIProvider()`. Names the missing variable, never a value. */
export class AINotConfiguredError extends AIError {
  readonly reason: AINotConfiguredReason;
  /** The environment variable to set, when one is missing. */
  readonly variable: string | undefined;

  constructor(reason: AINotConfiguredReason, message: string, variable?: string) {
    super("not_configured", message);
    this.name = "AINotConfiguredError";
    this.reason = reason;
    this.variable = variable;
  }
}

export function isAIError(error: unknown): error is AIError {
  return error instanceof AIError;
}

export function isAINotConfiguredError(error: unknown): error is AINotConfiguredError {
  return error instanceof AINotConfiguredError;
}

/**
 * True when the provider itself is unavailable (not a problem with this one request).
 * Server Actions use it to show "AI is temporarily unavailable" instead of a field error.
 */
export function isAIUnavailableError(error: unknown): boolean {
  if (!isAIError(error)) return false;
  return (
    error.code === "not_configured" ||
    error.code === "auth" ||
    error.code === "overloaded" ||
    error.code === "provider_error" ||
    error.code === "network" ||
    error.code === "timeout"
  );
}
