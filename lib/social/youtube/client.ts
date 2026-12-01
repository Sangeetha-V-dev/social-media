import "server-only";

import { z } from "zod";

import type { ErrorCategory } from "@/lib/utils/retry";

import { SocialApiError, categoryFromHttpStatus, isAmbiguousCommitStatus } from "../errors";
import { socialFetch, type SocialRequest, type SocialResponse } from "../http";
import { parseResponse } from "../parse";

import { YOUTUBE_QUOTA } from "./constants";

/** Raw Google API calls with error mapping. */

/**
 * `{error:{code,message,errors:[{domain,reason,message}],status}}` for API calls and
 * `{error:"invalid_grant",error_description}` for the token endpoint. Parsed leniently.
 */
const errorSchema = z.object({
  error: z.union([
    z.string(),
    z.object({
      code: z.number().optional(),
      message: z.string().optional(),
      status: z.string().optional(),
      errors: z.array(z.object({ reason: z.string().optional(), message: z.string().optional() })).optional(),
    }),
  ]),
  error_description: z.string().optional(),
});

const QUOTA_REASONS = new Set(["quotaExceeded", "dailyLimitExceeded", "uploadLimitExceeded"]);
const RATE_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);
const AUTH_REASONS = new Set([
  "authError",
  "expired",
  "authorizationRequired",
  "youtubeSignupRequired",
  // A scope was not granted (Google lets people untick scopes): reconnecting fixes it.
  "insufficientPermissions",
  "invalid_grant",
]);

function categoryOf(status: number, reason: string | null): ErrorCategory {
  if (reason !== null) {
    if (QUOTA_REASONS.has(reason)) return "quota";
    if (RATE_REASONS.has(reason)) return "rate_limit";
    if (AUTH_REASONS.has(reason)) return "auth";
    if (reason === "backendError") return "platform";
  }
  return categoryFromHttpStatus(status);
}

/** The next midnight in Pacific Time, when the daily quota resets. */
export function nextQuotaReset(now: Date): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: YOUTUBE_QUOTA.resetTimeZone,
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value ?? 0);
  const elapsedSeconds = (part("hour") % 24) * 3600 + part("minute") * 60 + part("second");
  return new Date(now.getTime() + (86_400 - elapsedSeconds) * 1000 - now.getMilliseconds());
}

export function googleErrorFromResponse(
  response: SocialResponse,
  request: Pick<SocialRequest, "pathTemplate" | "commit" | "now">,
): SocialApiError {
  const parsed = errorSchema.safeParse(response.json);
  let reason: string | null = null;
  let message: string | undefined;
  if (parsed.success) {
    const error = parsed.data.error;
    if (typeof error === "string") {
      reason = error;
      message = parsed.data.error_description;
    } else {
      reason = error.errors?.[0]?.reason ?? null;
      message = error.message;
    }
  }
  const category = categoryOf(response.status, reason);
  const now = request.now?.() ?? new Date();
  return new SocialApiError({
    category,
    platform: "youtube",
    code: reason,
    httpStatus: response.status,
    endpoint: request.pathTemplate,
    retryAfterSeconds: response.rateLimit.retryAfterSeconds,
    // `uploadLimitExceeded` is the channel's own upload limit; its window is not documented,
    // so it is treated like the daily quota.
    resetAt: category === "quota" ? nextQuotaReset(now) : response.rateLimit.resetAt,
    outcomeUnknown: request.commit === true && isAmbiguousCommitStatus(response.status),
    message: message ?? `The YouTube API answered with HTTP ${response.status}.`,
  });
}

/** A call whose raw response is needed (headers, empty bodies, non-2xx protocol answers). */
export async function googleRaw(request: Omit<SocialRequest, "platform">): Promise<SocialResponse> {
  const response = await socialFetch({ ...request, platform: "youtube" });
  if (!response.ok) throw googleErrorFromResponse(response, request);
  return response;
}

export async function googleCall<Schema extends z.ZodType>(
  request: Omit<SocialRequest, "platform">,
  schema: Schema,
): Promise<z.output<Schema>> {
  const response = await googleRaw(request);
  return parseResponse(schema, response.json, {
    platform: "youtube",
    endpoint: request.pathTemplate,
    httpStatus: response.status,
    commit: request.commit,
  });
}
