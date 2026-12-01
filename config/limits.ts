/**
 * Application limits and worker defaults. Pure constants, safe to import anywhere.
 *
 * Sources: docs/SECURITY_ARCHITECTURE.md section 10 (rate limits),
 * docs/PROJECT_ARCHITECTURE.md section 6.4 (publisher), docs/API_DOCUMENTATION.md 2.4 (pagination).
 */

export type RateLimitScope = "user" | "workspace";

export type RateLimitRule = {
  /** Maximum number of actions inside one window. */
  readonly max: number;
  /** Fixed window length, as passed to `private.check_rate_limit(key, max_count, window_seconds)`. */
  readonly windowSeconds: number;
  /** What the counter is keyed by. */
  readonly scope: RateLimitScope;
};

const MINUTE = 60;
const HOUR = 60 * MINUTE;

export const RATE_LIMITS = {
  aiGeneration: { max: 20, windowSeconds: MINUTE, scope: "user" },
  postWrite: { max: 60, windowSeconds: MINUTE, scope: "user" },
  oauthConnectStart: { max: 10, windowSeconds: HOUR, scope: "user" },
  teamInvitation: { max: 20, windowSeconds: HOUR, scope: "workspace" },
  /** Next to `teamInvitation`: one admin of several workspaces cannot multiply the allowance. */
  teamInvitationByUser: { max: 30, windowSeconds: HOUR, scope: "user" },
  /** Tries of an invitation link (each one looks a token up). */
  invitationAccept: { max: 10, windowSeconds: 10 * MINUTE, scope: "user" },
  workspaceCreate: { max: 5, windowSeconds: HOUR, scope: "user" },
  /** Tries of the current password in "Change password" (each one is a sign-in attempt). */
  passwordChange: { max: 5, windowSeconds: 15 * MINUTE, scope: "user" },
  /** Saving the Pages or channels chosen after an OAuth round trip (each one calls the platform). */
  accountSelection: { max: 20, windowSeconds: HOUR, scope: "user" },
  engagementReply: { max: 30, windowSeconds: MINUTE, scope: "user" },
  /** Assigning and changing the status of comments and conversations (local writes). */
  engagementTriage: { max: 120, windowSeconds: MINUTE, scope: "user" },
  /** Creating, changing and activating automation workflows. */
  automationWrite: { max: 30, windowSeconds: MINUTE, scope: "user" },
  /** Draft estimates. Its own counter, so estimates do not use up the AI writing allowance. */
  predictDraft: { max: 30, windowSeconds: MINUTE, scope: "user" },
  dataExport: { max: 5, windowSeconds: HOUR, scope: "user" },
} as const satisfies Record<string, RateLimitRule>;

export type RateLimitName = keyof typeof RATE_LIMITS;

/** Counter key for `rate_limit_counters`, for example `postWrite:user:<uuid>`. */
export function rateLimitKey(name: RateLimitName, subjectId: string): string {
  return `${name}:${RATE_LIMITS[name].scope}:${subjectId}`;
}

/** Publisher defaults. `batchSize` and `timeBudgetSeconds` can be overridden by environment variables. */
export const PUBLISH_DEFAULTS = {
  /** Jobs claimed per run (`PUBLISH_BATCH_SIZE`). */
  batchSize: 10,
  /** The worker stops taking new jobs after this long (`PUBLISH_TIME_BUDGET_SECONDS`). */
  timeBudgetSeconds: 240,
  /** `export const maxDuration` of the cron route. */
  maxDurationSeconds: 300,
  /** Job lock length; longer than `maxDurationSeconds` so only dead workers are reclaimed. */
  lockSeconds: 360,
  /** Jobs processed in parallel inside one run. */
  concurrency: 3,
  /** Default `scheduled_posts.max_attempts`. */
  maxAttempts: 5,
} as const;

export const SCHEDULING_LIMITS = {
  /** A post cannot be scheduled sooner than this from now. */
  minLeadTimeSeconds: 2 * MINUTE,
  /** Pending jobs older than this are failed as "missed window" (default; a workspace setting overrides it). */
  missedWindowSeconds: 24 * HOUR,
} as const;

export const PAGINATION = {
  defaultLimit: 25,
  maxLimit: 100,
} as const;

export const PASSWORD_MIN_LENGTH = 10;
