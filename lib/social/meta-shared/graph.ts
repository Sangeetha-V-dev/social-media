import "server-only";

import { z } from "zod";

import { env } from "@/config/env";
import type { PlatformId } from "@/config/platforms";
import type { ErrorCategory } from "@/lib/utils/retry";

import { SocialApiError, categoryFromHttpStatus, isAmbiguousCommitStatus } from "../errors";
import { socialFetch, type SocialRequest, type SocialResponse } from "../http";
import { parseResponse } from "../parse";

/**
 * Shared by the Meta adapters (Facebook Pages, Instagram): Graph version, error mapping,
 * usage headers and one request helper. Platform folders import this, never each other.
 */

/**
 * Graph API version. Checked 2026-11-29 (https://developers.facebook.com/docs/graph-api/changelog):
 * v27.0 was introduced on 2026-11-04 and has no published end date yet ("TBD").
 * Review at every Meta release (about three a year; each version lives about two years).
 */
export const META_DEFAULT_GRAPH_VERSION = "v27.0";
/** No sunset date is published for v27.0 yet. Fill it in when Meta announces one. */
export const META_GRAPH_VERSION_SUNSET: string | null = null;

export function metaGraphVersion(): string {
  return env.META_GRAPH_VERSION ?? META_DEFAULT_GRAPH_VERSION;
}

/** `{error:{message,type,code,error_subcode,error_user_title,error_user_msg,fbtrace_id}}` */
export const metaErrorSchema = z.object({
  error: z.object({
    message: z.string().optional(),
    type: z.string().optional(),
    code: z.number().optional(),
    error_subcode: z.number().optional(),
    error_user_title: z.string().optional(),
    error_user_msg: z.string().optional(),
    is_transient: z.boolean().optional(),
    fbtrace_id: z.string().optional(),
  }),
});

/** Codes from https://developers.facebook.com/docs/graph-api/overview/rate-limiting and .../guides/error-handling. */
const THROTTLE_CODES = new Set([4, 17, 32, 341, 613, 80001, 80002, 80006]);
const TOKEN_CODES = new Set([102, 190]);
const TRANSIENT_CODES = new Set([1, 2]);
/**
 * UNVERIFIED (not re-read on 2026-11-29; from the Instagram error-code reference): subcodes
 * that mean the media could not be fetched or processed. They only refine `validation` into
 * `media` (a few retries); nothing depends on them being complete.
 */
const MEDIA_SUBCODES = new Set([2207003, 2207020, 2207026, 2207027, 2207052]);

export function categoryFromMetaError(
  status: number,
  error: z.infer<typeof metaErrorSchema>["error"],
): ErrorCategory {
  const code = error.code;
  if (code !== undefined) {
    if (TOKEN_CODES.has(code)) return "auth";
    if (THROTTLE_CODES.has(code)) return "rate_limit";
    // 368: temporarily blocked for policy reasons. Waiting is the only remedy.
    if (code === 368) return "rate_limit";
    // 200–299: a permission is missing or was removed. The person must reconnect and grant it.
    // Code 10 is NOT treated as `auth`: Meta also uses it for "outside the messaging window"
    // and "not enough story viewers", which a reconnect does not fix.
    if (code >= 200 && code <= 299) return "auth";
    if (TRANSIENT_CODES.has(code) || error.is_transient === true) return "platform";
    if (error.error_subcode !== undefined && MEDIA_SUBCODES.has(error.error_subcode)) return "media";
    // 506: duplicate post. 100: invalid parameter.
    if (code === 506 || code === 100 || code === 10) return "validation";
  }
  return categoryFromHttpStatus(status);
}

const usageEntrySchema = z.object({
  type: z.string().optional(),
  call_count: z.number().optional(),
  total_cputime: z.number().optional(),
  total_time: z.number().optional(),
  estimated_time_to_regain_access: z.number().optional(),
});
const appUsageSchema = z.object({
  call_count: z.number().optional(),
  total_cputime: z.number().optional(),
  total_time: z.number().optional(),
});
const businessUsageSchema = z.record(z.string(), z.array(usageEntrySchema));

export type MetaUsage = {
  /** Highest percentage (0–100+) among call count, CPU time and total time. Null without headers. */
  usagePercent: number | null;
  /** When calls are accepted again, from `estimated_time_to_regain_access` (minutes). */
  regainAccessAt: Date | null;
};

function parseJsonHeader(value: string | null): unknown {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/** Reads `X-App-Usage` and `X-Business-Use-Case-Usage`. For `social_accounts.metadata.rate`. */
export function parseMetaUsageHeaders(headers: Headers, now: Date = new Date()): MetaUsage {
  const percents: number[] = [];
  let regainMinutes = 0;

  const app = appUsageSchema.safeParse(parseJsonHeader(headers.get("x-app-usage")));
  if (app.success) percents.push(app.data.call_count ?? 0, app.data.total_cputime ?? 0, app.data.total_time ?? 0);

  const business = businessUsageSchema.safeParse(parseJsonHeader(headers.get("x-business-use-case-usage")));
  if (business.success) {
    for (const entries of Object.values(business.data)) {
      for (const entry of entries) {
        percents.push(entry.call_count ?? 0, entry.total_cputime ?? 0, entry.total_time ?? 0);
        regainMinutes = Math.max(regainMinutes, entry.estimated_time_to_regain_access ?? 0);
      }
    }
  }

  return {
    usagePercent: percents.length > 0 ? Math.max(...percents) : null,
    regainAccessAt: regainMinutes > 0 ? new Date(now.getTime() + regainMinutes * 60_000) : null,
  };
}

/** Builds the error for a non-2xx Graph answer. */
export function metaErrorFromResponse(
  platform: PlatformId,
  response: SocialResponse,
  request: Pick<SocialRequest, "pathTemplate" | "commit" | "now">,
): SocialApiError {
  const parsed = metaErrorSchema.safeParse(response.json);
  const error = parsed.success ? parsed.data.error : {};
  const category = categoryFromMetaError(response.status, error);
  const now = request.now?.() ?? new Date();
  const usage = parseMetaUsageHeaders(response.headers, now);
  const code =
    error.code === undefined
      ? null
      : error.error_subcode === undefined
        ? String(error.code)
        : `${error.code}/${error.error_subcode}`;
  return new SocialApiError({
    category,
    platform,
    code,
    httpStatus: response.status,
    endpoint: request.pathTemplate,
    retryAfterSeconds: response.rateLimit.retryAfterSeconds,
    resetAt: category === "rate_limit" ? (usage.regainAccessAt ?? response.rateLimit.resetAt) : null,
    outcomeUnknown: request.commit === true && isAmbiguousCommitStatus(response.status),
    message: error.error_user_msg ?? error.message ?? `The ${platform} API answered with HTTP ${response.status}.`,
  });
}

/** One Graph call: throws the mapped error on failure, validates the body on success. */
export async function metaRequest<Schema extends z.ZodType>(
  request: SocialRequest,
  schema: Schema,
): Promise<{ data: z.output<Schema>; response: SocialResponse }> {
  const response = await socialFetch(request);
  if (!response.ok) throw metaErrorFromResponse(request.platform, response, request);
  const data = parseResponse(schema, response.json, {
    platform: request.platform,
    endpoint: request.pathTemplate,
    httpStatus: response.status,
    commit: request.commit,
  });
  return { data, response };
}

/** `{success: true}`; some endpoints document a bare `true` or the string `"true"`. */
export const metaSuccessSchema = z.union([
  z.literal(true),
  z.object({ success: z.union([z.boolean(), z.literal("true"), z.literal("false")]) }),
]);

export const metaIdSchema = z.object({ id: z.string().min(1) });

export const metaPagingSchema = z
  .object({
    cursors: z.object({ before: z.string().optional(), after: z.string().optional() }).optional(),
    next: z.string().optional(),
  })
  .optional();

/** The cursor of the next page, or null. Meta sends `next` only when another page exists. */
export function metaNextCursor(paging: z.infer<typeof metaPagingSchema>): string | null {
  return paging?.next && paging.cursors?.after ? paging.cursors.after : null;
}
