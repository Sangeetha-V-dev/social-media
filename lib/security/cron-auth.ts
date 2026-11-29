import "server-only";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { env } from "@/config/env";

/**
 * Authentication for `/api/cron/*` routes: `Authorization: Bearer <CRON_SECRET>`.
 * docs/SECURITY_ARCHITECTURE.md section 12.
 */

export type CronSecrets = {
  readonly current: string | undefined;
  /** Accepted during rotation only (`CRON_SECRET_PREVIOUS`). */
  readonly previous?: string | undefined;
};

// Both sides are reduced to a fixed-length HMAC before comparing, so `timingSafeEqual`
// always gets equal-length buffers and the comparison time does not depend on the
// length or content of either value. The key is random per process.
const comparisonKey = randomBytes(32);

function digest(value: string): Buffer {
  return createHmac("sha256", comparisonKey).update(value, "utf8").digest();
}

/** Constant-time string comparison that is safe for values of different lengths. */
export function constantTimeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

function readBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (header === null) return null;
  const match = /^Bearer (.+)$/.exec(header);
  return match?.[1] ?? null;
}

/**
 * True when the request carries the cron secret (or the previous one during rotation).
 * Returns false when no secret is configured: an unconfigured deployment rejects every call.
 * The caller answers `401` on false and must do this check before anything else.
 */
export function verifyCronRequest(
  request: Request,
  secrets: CronSecrets = { current: env.CRON_SECRET, previous: env.CRON_SECRET_PREVIOUS },
): boolean {
  const presented = readBearerToken(request);
  const candidates = [secrets.current, secrets.previous].filter(
    (secret): secret is string => typeof secret === "string" && secret.length > 0,
  );
  if (presented === null || candidates.length === 0) return false;

  // Check every candidate without stopping early.
  let matched = false;
  for (const secret of candidates) {
    if (constantTimeEqual(presented, secret)) matched = true;
  }
  return matched;
}
