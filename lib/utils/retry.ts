/**
 * Publishing retry schedule. docs/PROJECT_ARCHITECTURE.md section 6.4 ("Retry handling").
 * Pure: the clock and the jitter source are passed in.
 *
 * | Category             | Retry?     | Delay                                                |
 * | network, platform    | yes        | 1, 5, 15, 60 min, each ±20% jitter                   |
 * | rate_limit, quota    | yes        | until the platform's reset time, at least 1 min      |
 * | media                | up to 3    | 2, 10, 30 min                                        |
 * | unknown              | once       | 5 min                                                |
 * | auth, validation     | no         | —                                                    |
 *
 * `attempt` is the number of attempts made so far, including the one that just failed
 * (`scheduled_posts.attempt_count`, 1 for the first failure). No category retries once
 * `attempt` reaches `maxAttempts` (default 5).
 */

import { PUBLISH_DEFAULTS } from "@/config/limits";

/** Same values as the `publishing_attempts.error_category` check constraint. */
export const ERROR_CATEGORIES = [
  "auth",
  "rate_limit",
  "validation",
  "media",
  "platform",
  "network",
  "quota",
  "unknown",
] as const;

export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

export type NoRetryReason =
  /** `auth` or `validation`: retrying cannot help until a person fixes the cause. */
  | "not_retryable"
  /** This category's own retry allowance is used up (`media` after 3, `unknown` after 1). */
  | "category_retries_exhausted"
  /** `attempt` reached `maxAttempts`. */
  | "max_attempts_reached";

export type RetryDecision =
  | { readonly retry: true; readonly delayMs: number; readonly retryAt: Date }
  | { readonly retry: false; readonly reason: NoRetryReason };

export type RetryInput = {
  readonly category: ErrorCategory;
  /** Attempts made so far, including the failed one. Starts at 1. */
  readonly attempt: number;
  /** Reset time reported by the platform, for `rate_limit` and `quota`. */
  readonly resetAt?: Date | null;
  /** Default 5 (`scheduled_posts.max_attempts`). */
  readonly maxAttempts?: number;
  /** Clock. Default `new Date()`. */
  readonly now?: Date;
  /** Returns a number in [0, 1). Default `Math.random`. 0.5 means no jitter. */
  readonly random?: () => number;
};

const MINUTE_MS = 60_000;

export const RETRY_SCHEDULE = {
  /** `network` and `platform`. */
  transientDelaysMs: [1 * MINUTE_MS, 5 * MINUTE_MS, 15 * MINUTE_MS, 60 * MINUTE_MS],
  /** Jitter applied to the transient delays: ±20%. */
  jitterRatio: 0.2,
  /** `media`: at most three retries. */
  mediaDelaysMs: [2 * MINUTE_MS, 10 * MINUTE_MS, 30 * MINUTE_MS],
  /** `unknown`: one retry. */
  unknownDelaysMs: [5 * MINUTE_MS],
  /** `rate_limit` and `quota` never wait less than this. */
  minResetDelayMs: 1 * MINUTE_MS,
  /** `rate_limit` and `quota` when the platform reported no reset time. */
  fallbackResetDelayMs: 15 * MINUTE_MS,
} as const;

function applyJitter(delayMs: number, random: () => number): number {
  const sample = Math.min(Math.max(random(), 0), 1);
  const factor = 1 - RETRY_SCHEDULE.jitterRatio + 2 * RETRY_SCHEDULE.jitterRatio * sample;
  return Math.round(delayMs * factor);
}

function scheduled(delayMs: number, now: Date): RetryDecision {
  return { retry: true, delayMs, retryAt: new Date(now.getTime() + delayMs) };
}

/** Decides whether a failed publishing attempt is retried, and after how long. */
export function getRetryDecision(input: RetryInput): RetryDecision {
  const {
    category,
    resetAt,
    maxAttempts = PUBLISH_DEFAULTS.maxAttempts,
    now = new Date(),
    random = Math.random,
  } = input;
  // A nonsensical attempt number is treated as the first failure, never as "retry forever".
  const attempt = Number.isInteger(input.attempt) && input.attempt >= 1 ? input.attempt : 1;

  if (category === "auth" || category === "validation") {
    return { retry: false, reason: "not_retryable" };
  }
  if (attempt >= maxAttempts) {
    return { retry: false, reason: "max_attempts_reached" };
  }

  switch (category) {
    case "network":
    case "platform": {
      const delays = RETRY_SCHEDULE.transientDelaysMs;
      const base = delays[Math.min(attempt, delays.length) - 1] ?? 60 * MINUTE_MS;
      return scheduled(applyJitter(base, random), now);
    }
    case "rate_limit":
    case "quota": {
      const hasReset = resetAt instanceof Date && !Number.isNaN(resetAt.getTime());
      const untilReset = hasReset
        ? resetAt.getTime() - now.getTime()
        : RETRY_SCHEDULE.fallbackResetDelayMs;
      return scheduled(Math.max(untilReset, RETRY_SCHEDULE.minResetDelayMs), now);
    }
    case "media": {
      const base = RETRY_SCHEDULE.mediaDelaysMs[attempt - 1];
      return base === undefined
        ? { retry: false, reason: "category_retries_exhausted" }
        : scheduled(base, now);
    }
    case "unknown": {
      const base = RETRY_SCHEDULE.unknownDelaysMs[attempt - 1];
      return base === undefined
        ? { retry: false, reason: "category_retries_exhausted" }
        : scheduled(base, now);
    }
    default: {
      // A category this function does not know (bad database value) is not retried.
      const unreachable: never = category;
      void unreachable;
      return { retry: false, reason: "not_retryable" };
    }
  }
}

export function isErrorCategory(value: unknown): value is ErrorCategory {
  return typeof value === "string" && (ERROR_CATEGORIES as readonly string[]).includes(value);
}
