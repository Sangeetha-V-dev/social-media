import "server-only";

import type { PlatformId } from "@/config/platforms";
import type { ErrorCategory } from "@/lib/utils/retry";

/**
 * One error type for every platform failure. The scheduler decides what to do from
 * `category` only (docs/SOCIAL_API_INTEGRATIONS.md section 6.2).
 *
 * Messages are sanitised: they never contain tokens, authorization headers or query strings.
 */

export type SocialApiErrorInit = {
  category: ErrorCategory;
  message: string;
  platform?: PlatformId | null;
  /** The platform's own error code, as text (Meta `190`, Google `quotaExceeded`). */
  code?: string | null;
  httpStatus?: number | null;
  /** Seconds the platform asked us to wait. */
  retryAfterSeconds?: number | null;
  /** When the platform's rate limit or quota window resets. */
  resetAt?: Date | null;
  /**
   * True when a request that creates a public post was sent and no answer arrived.
   * The post may or may not exist: the job must go to `needs_verification`, never to a blind retry.
   */
  outcomeUnknown?: boolean;
  /** Path template of the failed call, for logs and `publishing_attempts.request_summary`. */
  endpoint?: string | null;
  cause?: unknown;
};

const MAX_MESSAGE_LENGTH = 500;

/** Removes anything that could be a credential from text that came from a platform or a URL. */
export function sanitizeErrorText(text: string): string {
  const cleaned = text
    .replace(/\b(Bearer|Basic|OAuth)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
    .replace(
      /\b(access_token|refresh_token|client_secret|fb_exchange_token|code|code_verifier|token|appsecret_proof|upload_id|signature)=[^&\s"']+/gi,
      "$1=[REDACTED]",
    )
    // Signed media URLs and upload session URLs carry their secret in the query string.
    .replace(/(https?:\/\/[^\s?"']+)\?[^\s"']+/gi, "$1?[REDACTED]");
  return cleaned.length > MAX_MESSAGE_LENGTH ? `${cleaned.slice(0, MAX_MESSAGE_LENGTH)}…` : cleaned;
}

export class SocialApiError extends Error {
  readonly category: ErrorCategory;
  readonly platform: PlatformId | null;
  readonly code: string | null;
  readonly httpStatus: number | null;
  readonly retryAfterSeconds: number | null;
  readonly resetAt: Date | null;
  readonly outcomeUnknown: boolean;
  readonly endpoint: string | null;

  constructor(init: SocialApiErrorInit) {
    super(sanitizeErrorText(init.message), init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "SocialApiError";
    this.category = init.category;
    this.platform = init.platform ?? null;
    this.code = init.code ?? null;
    this.httpStatus = init.httpStatus ?? null;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
    this.resetAt = init.resetAt ?? null;
    this.outcomeUnknown = init.outcomeUnknown ?? false;
    this.endpoint = init.endpoint ?? null;
  }

  /** True when the account must be reconnected by a person. */
  get needsReauth(): boolean {
    return this.category === "auth";
  }

  /** When a retry may happen, from `resetAt` or `retryAfterSeconds`. Null when the platform gave neither. */
  retryAt(now: Date = new Date()): Date | null {
    if (this.resetAt) return this.resetAt;
    if (this.retryAfterSeconds !== null) return new Date(now.getTime() + this.retryAfterSeconds * 1000);
    return null;
  }

  /** Safe summary for logs and `publishing_attempts`. */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      category: this.category,
      platform: this.platform,
      code: this.code,
      httpStatus: this.httpStatus,
      retryAfterSeconds: this.retryAfterSeconds,
      resetAt: this.resetAt?.toISOString() ?? null,
      outcomeUnknown: this.outcomeUnknown,
      endpoint: this.endpoint,
      message: this.message,
    };
  }
}

export function isSocialApiError(value: unknown): value is SocialApiError {
  return value instanceof SocialApiError;
}

/**
 * Category for an HTTP status when the platform's own error code says nothing more specific.
 * Platform mappers call this last.
 */
export function categoryFromHttpStatus(status: number): ErrorCategory {
  if (status === 401) return "auth";
  if (status === 429) return "rate_limit";
  if (status === 408) return "network";
  if (status >= 500) return "platform";
  // 403 is NOT `auth` by default: platforms also use it for quota and policy blocks,
  // and `auth` makes the account `needs_reauth`. Platform mappers decide.
  if (status >= 400) return "validation";
  return "unknown";
}

/**
 * A gateway answered for a request that creates something public (502, 504): the platform
 * itself may have processed it. Treated like "no answer": the outcome is unknown.
 */
export function isAmbiguousCommitStatus(status: number): boolean {
  return status === 502 || status === 504;
}

/** Wraps anything thrown into a `SocialApiError`. Existing ones pass through unchanged. */
export function toSocialApiError(error: unknown, platform: PlatformId | null = null): SocialApiError {
  if (error instanceof SocialApiError) return error;
  const message = error instanceof Error ? error.message : "Unexpected error";
  return new SocialApiError({ category: "unknown", message, platform, cause: error });
}

/** A platform answered with a body that does not match its documented shape. */
export function unexpectedResponseError(
  platform: PlatformId,
  endpoint: string,
  httpStatus: number | null = null,
  options: { outcomeUnknown?: boolean } = {},
): SocialApiError {
  return new SocialApiError({
    category: "platform",
    platform,
    httpStatus,
    endpoint,
    code: "unexpected_response",
    outcomeUnknown: options.outcomeUnknown ?? false,
    message: `The ${platform} API returned a response in an unexpected format.`,
  });
}

/** The official API does not offer this for the platform. */
export function notSupportedError(platform: PlatformId, what: string): SocialApiError {
  return new SocialApiError({
    category: "validation",
    platform,
    code: "not_supported",
    message: `Not supported by ${platform}: ${what}.`,
  });
}
