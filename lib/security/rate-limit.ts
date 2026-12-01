import "server-only";

import { RATE_LIMITS, rateLimitKey, type RateLimitName } from "@/config/limits";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Application rate limits on Postgres (no Redis). docs/SECURITY_ARCHITECTURE.md section 10.
 *
 * One atomic `check_rate_limit` call per protected action. Windows are fixed and aligned to
 * the epoch, the same way the database function aligns them.
 */

export type RateLimitResult = {
  allowed: boolean;
  /** Seconds until the current window ends. 0 when the call is allowed. */
  retryAfterSeconds: number;
};

/** Seconds left in the fixed window that contains `nowMs`. Always between 1 and `windowSeconds`. */
export function secondsUntilWindowEnds(windowSeconds: number, nowMs: number = Date.now()): number {
  const elapsed = Math.floor(nowMs / 1000) % windowSeconds;
  return windowSeconds - elapsed;
}

/**
 * Counts one action and says whether it is inside the limit.
 *
 * @param name      A rule from `RATE_LIMITS` in config/limits.ts.
 * @param subjectId The user id or workspace id the rule is keyed by (see the rule's `scope`).
 *                  Must come from the verified session or workspace context.
 *
 * Fails open: when the counter cannot be reached the action is allowed and the problem is
 * logged. The limits protect against abuse, they are not an authorization check, and a
 * database problem must not also lock every user out of writing.
 *
 * @example
 * const limit = await rateLimit("teamInvitation", ctx.workspace.id);
 * if (!limit.allowed) {
 *   return fail("RATE_LIMITED", "Too many invitations. Try again later.", {
 *     retryAfterSeconds: limit.retryAfterSeconds,
 *   });
 * }
 */
export async function rateLimit(name: RateLimitName, subjectId: string): Promise<RateLimitResult> {
  const rule = RATE_LIMITS[name];

  try {
    const { data, error } = await createAdminClient().rpc("check_rate_limit", {
      p_key: rateLimitKey(name, subjectId),
      p_max: rule.max,
      p_window_seconds: rule.windowSeconds,
    });

    if (error) {
      logger.error("Rate limit check failed; allowing the action", {
        rule: name,
        code: error.code,
        reason: error.message,
      });
      return { allowed: true, retryAfterSeconds: 0 };
    }

    if (data === false) {
      logger.warn("Rate limit exceeded", { rule: name, scope: rule.scope, subjectId });
      return { allowed: false, retryAfterSeconds: secondsUntilWindowEnds(rule.windowSeconds) };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  } catch (error) {
    logger.error("Rate limit check failed; allowing the action", { rule: name, error });
    return { allowed: true, retryAfterSeconds: 0 };
  }
}
