import "server-only";

import { SocialApiError, toSocialApiError } from "./errors";
import type {
  AdapterContext,
  PublishInput,
  PublishState,
  SocialAdapter,
  ValidationIssue,
} from "./types";

/**
 * What one publishing step ended as. The scheduler switches on `kind`
 * (docs/PROJECT_ARCHITECTURE.md section 6.4):
 *
 * - `done`             → record the post as published.
 * - `continue`         → save `state`, run again after `retryAfterSeconds`. Not a failed attempt.
 * - `retryable`        → `getRetryDecision({ category: error.category, resetAt: retryAt, attempt })`.
 * - `permanent`        → fail the job; `auth` also moves the account to `needs_reauth`.
 * - `unknown_outcome`  → move the job to `needs_verification`. NEVER retry: the publish request
 *                        was sent and no answer arrived, so the post may already be public.
 */
export type PublishOutcome =
  | { kind: "done"; externalPostId: string; externalPostUrl: string | null }
  | { kind: "continue"; state: PublishState; retryAfterSeconds: number }
  | { kind: "retryable"; error: SocialApiError; retryAt: Date | null }
  | { kind: "permanent"; error: SocialApiError; issues: ValidationIssue[] }
  | { kind: "unknown_outcome"; error: SocialApiError };

/** Classifies an error thrown by an adapter's `publish()`. */
export function classifyPublishError(error: unknown, now: Date = new Date()): PublishOutcome {
  const socialError = toSocialApiError(error);
  if (socialError.outcomeUnknown) return { kind: "unknown_outcome", error: socialError };
  if (socialError.category === "auth" || socialError.category === "validation") {
    return { kind: "permanent", error: socialError, issues: [] };
  }
  return { kind: "retryable", error: socialError, retryAt: socialError.retryAt(now) };
}

/**
 * Runs one step of `adapter.publish()` and never throws. On the first step the post is
 * validated against the platform's documented limits before anything is sent.
 */
export async function runPublishStep(
  adapter: SocialAdapter,
  ctx: AdapterContext,
  input: PublishInput,
  state: PublishState | null,
): Promise<PublishOutcome> {
  const now = ctx.now?.() ?? new Date();
  if (state === null) {
    const issues = adapter.validatePost(input).filter((issue) => issue.severity === "error");
    const first = issues[0];
    if (first) {
      return {
        kind: "permanent",
        issues,
        error: new SocialApiError({
          category: "validation",
          platform: adapter.platform,
          code: first.code,
          message: first.message,
        }),
      };
    }
  }
  try {
    return await adapter.publish(ctx, input, state);
  } catch (error) {
    return classifyPublishError(toSocialApiError(error, adapter.platform), now);
  }
}
