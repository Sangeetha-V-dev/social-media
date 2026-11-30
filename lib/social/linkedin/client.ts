import "server-only";

import { z } from "zod";

import type { ErrorCategory } from "@/lib/utils/retry";

import { SocialApiError, categoryFromHttpStatus, isAmbiguousCommitStatus } from "../errors";
import { socialFetch, type SocialRequest, type SocialResponse } from "../http";
import { parseResponse } from "../parse";
import type { Secret } from "../types";

import { LINKEDIN_API_HOST, linkedinApiVersion } from "./constants";

/** Raw LinkedIn REST calls with the version headers and error mapping. */

/** `{status, code?, message, serviceErrorCode?}`; OAuth endpoints use `{error, error_description}`. */
const errorSchema = z.object({
  status: z.number().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
  serviceErrorCode: z.number().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

function categoryOf(status: number, code: string | undefined): ErrorCategory {
  // Our own configuration is wrong (version header): retrying cannot help.
  if (code === "VERSION_MISSING" || code === "NONEXISTENT_VERSION" || status === 426) return "validation";
  // Any 401 means the member must reconnect (expired, revoked or empty token). LinkedIn
  // documents no finer codes. 403 is a missing permission or role, not a dead token.
  return categoryFromHttpStatus(status);
}

export function linkedinErrorFromResponse(
  response: SocialResponse,
  request: Pick<SocialRequest, "pathTemplate" | "commit">,
  options: { oauth?: boolean } = {},
): SocialApiError {
  const parsed = errorSchema.safeParse(response.json);
  const body = parsed.success ? parsed.data : {};
  const code = body.code ?? body.error ?? (body.serviceErrorCode === undefined ? undefined : String(body.serviceErrorCode));
  // On the token endpoint a refused grant means the stored login is no longer valid.
  const refusedGrant = options.oauth === true && (body.error === "invalid_grant" || body.error === "invalid_request");
  return new SocialApiError({
    category: refusedGrant ? "auth" : categoryOf(response.status, body.code),
    platform: "linkedin",
    code: code ?? null,
    httpStatus: response.status,
    endpoint: request.pathTemplate,
    // LinkedIn documents no Retry-After; it is used when present.
    retryAfterSeconds: response.rateLimit.retryAfterSeconds,
    resetAt: response.rateLimit.resetAt,
    outcomeUnknown: request.commit === true && isAmbiguousCommitStatus(response.status),
    message: body.message ?? body.error_description ?? `The LinkedIn API answered with HTTP ${response.status}.`,
  });
}

export type LinkedInCall = {
  method: SocialRequest["method"];
  /**
   * Path below the API host, INCLUDING any query string. Rest.li queries use `(`, `)`, `,`
   * and `:` literally, so they are written by hand and not passed through URL encoding.
   */
  path: string;
  pathTemplate: string;
  accessToken: Secret;
  json?: unknown;
  /** Extra headers, for example `X-RestLi-Method`. */
  headers?: Readonly<Record<string, string>>;
  commit?: boolean;
  now?: () => Date;
};

/** A call that returns the raw response (for endpoints whose result is a header). */
export async function linkedinRaw(call: LinkedInCall): Promise<SocialResponse> {
  const versioned = call.path.startsWith("/rest/");
  const response = await socialFetch({
    platform: "linkedin",
    method: call.method,
    url: `${LINKEDIN_API_HOST}${call.path}`,
    pathTemplate: call.pathTemplate,
    accessToken: call.accessToken,
    headers: {
      "X-Restli-Protocol-Version": "2.0.0",
      ...(versioned ? { "Linkedin-Version": linkedinApiVersion() } : {}),
      ...call.headers,
    },
    body: call.json === undefined ? undefined : { type: "json", value: call.json },
    commit: call.commit,
    now: call.now,
  });
  if (!response.ok) throw linkedinErrorFromResponse(response, call);
  return response;
}

export async function linkedinCall<Schema extends z.ZodType>(
  call: LinkedInCall,
  schema: Schema,
): Promise<z.output<Schema>> {
  const response = await linkedinRaw(call);
  return parseResponse(schema, response.json, {
    platform: "linkedin",
    endpoint: call.pathTemplate,
    httpStatus: response.status,
    commit: call.commit,
  });
}
