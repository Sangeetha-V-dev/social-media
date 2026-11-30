import "server-only";

import { env } from "@/config/env";
import type { PlatformId } from "@/config/platforms";
import { logger } from "@/lib/logger";

import { SocialApiError } from "./errors";
import type { Secret } from "./types";

/**
 * The only place adapters call `fetch`.
 *
 * - Timeout on every request.
 * - `SOCIAL_API_BASE_URL_OVERRIDE` (tests only) sends every call to a mock server:
 *   `https://graph.facebook.com/v27.0/me` becomes `<override>/graph.facebook.com/v27.0/me`.
 * - Logs method, host, path template, status and duration. Never the query string, headers or body.
 * - A non-2xx answer is returned, not thrown: each platform maps its own error body.
 * - A request that got no answer throws `SocialApiError` with category `network`. When the
 *   request was a `commit` (it creates something public), `outcomeUnknown` is set.
 * - No automatic retries: the scheduler owns retries, so a publish is never sent twice here.
 */

export const DEFAULT_TIMEOUT_MS = 30_000;
export const UPLOAD_TIMEOUT_MS = 120_000;

export type SocialRequestBody =
  | { type: "json"; value: unknown }
  | { type: "form"; value: Readonly<Record<string, string>> }
  | { type: "bytes"; value: Uint8Array; contentType: string };

export type QueryValue = string | number | boolean | null | undefined;

export type SocialRequest = {
  platform: PlatformId;
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** Absolute URL without secrets. Put parameters in `query`. */
  url: string;
  /** Path with ids replaced by placeholders, for logs: `/{page-id}/feed`. */
  pathTemplate: string;
  query?: Readonly<Record<string, QueryValue>>;
  headers?: Readonly<Record<string, string>>;
  /** Sent as `Authorization: Bearer …` (or the scheme in `authScheme`). */
  accessToken?: Secret;
  /** Meta's upload host documents `Authorization: OAuth <token>`. Default `Bearer`. */
  authScheme?: "Bearer" | "OAuth";
  body?: SocialRequestBody;
  timeoutMs?: number;
  /**
   * True for the one request of a flow that makes content public (or sends a message).
   * If it gets no answer, the outcome is unknown.
   */
  commit?: boolean;
  /** Clock, for tests. */
  now?: () => Date;
};

export type RateLimitInfo = {
  limit: number | null;
  remaining: number | null;
  resetAt: Date | null;
  retryAfterSeconds: number | null;
};

export type SocialResponse = {
  status: number;
  ok: boolean;
  headers: Headers;
  /** Raw body. May be empty. */
  text: string;
  /** Parsed body when it is JSON, otherwise `undefined`. Unvalidated: pass it through a Zod schema. */
  json: unknown;
  rateLimit: RateLimitInfo;
};

/** Rewrites an absolute URL to the mock server when the test override is set. */
export function applyBaseUrlOverride(url: string): string {
  const override = env.SOCIAL_API_BASE_URL_OVERRIDE;
  if (!override) return url;
  const parsed = new URL(url);
  return `${override.replace(/\/+$/, "")}/${parsed.host}${parsed.pathname}${parsed.search}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid-url";
  }
}

function buildUrl(url: string, query: SocialRequest["query"]): string {
  const target = new URL(applyBaseUrlOverride(url));
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null) continue;
    target.searchParams.set(key, String(value));
  }
  return target.toString();
}

/** `Retry-After`: delta seconds or an HTTP date. */
export function parseRetryAfter(headers: Headers, now: Date = new Date()): number | null {
  const raw = headers.get("retry-after")?.trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Number(raw);
  const date = Date.parse(raw);
  if (Number.isNaN(date)) return null;
  return Math.max(0, Math.ceil((date - now.getTime()) / 1000));
}

function headerNumber(headers: Headers, names: readonly string[]): number | null {
  for (const name of names) {
    const raw = headers.get(name)?.trim();
    if (raw && /^\d+(\.\d+)?$/.test(raw)) return Number(raw);
  }
  return null;
}

/**
 * Generic rate-limit headers: `Retry-After` and the `x-rate-limit-*` / `x-ratelimit-*` family
 * (reset as epoch seconds). Platform-specific headers (Meta usage headers) are parsed by the
 * platform's own code.
 */
export function parseRateLimitHeaders(headers: Headers, now: Date = new Date()): RateLimitInfo {
  const retryAfterSeconds = parseRetryAfter(headers, now);
  const reset = headerNumber(headers, ["x-rate-limit-reset", "x-ratelimit-reset"]);
  let resetAt: Date | null = null;
  if (reset !== null) {
    // Epoch seconds when it looks like a timestamp, otherwise seconds from now.
    resetAt = reset > 1_000_000_000 ? new Date(reset * 1000) : new Date(now.getTime() + reset * 1000);
  } else if (retryAfterSeconds !== null) {
    resetAt = new Date(now.getTime() + retryAfterSeconds * 1000);
  }
  return {
    limit: headerNumber(headers, ["x-rate-limit-limit", "x-ratelimit-limit"]),
    remaining: headerNumber(headers, ["x-rate-limit-remaining", "x-ratelimit-remaining"]),
    resetAt,
    retryAfterSeconds,
  };
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

async function runFetch(
  request: Pick<SocialRequest, "platform" | "method" | "pathTemplate" | "commit" | "timeoutMs"> & {
    logHost: string;
  },
  target: string,
  init: RequestInit,
): Promise<Response> {
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    // `manual`: a redirect is returned as it is, never followed (the Authorization header must
    // not travel to another host, and YouTube's `308 Resume Incomplete` is a normal answer).
    return await fetch(target, { ...init, signal: controller.signal, redirect: "manual" });
  } catch (error) {
    const timedOut = isAbortError(error);
    logger.warn("social.http.no_response", {
      platform: request.platform,
      method: request.method,
      host: request.logHost,
      path: request.pathTemplate,
      reason: timedOut ? "timeout" : "network",
      durationMs: Date.now() - startedAt,
    });
    throw new SocialApiError({
      category: "network",
      platform: request.platform,
      code: timedOut ? "timeout" : "network_error",
      endpoint: request.pathTemplate,
      outcomeUnknown: request.commit === true,
      message: timedOut
        ? `The ${request.platform} API did not answer within ${Math.round(timeoutMs / 1000)} seconds.`
        : `The ${request.platform} API could not be reached.`,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function socialFetch(request: SocialRequest): Promise<SocialResponse> {
  const target = buildUrl(request.url, request.query);
  const logHost = hostOf(request.url);
  const headers = new Headers(request.headers);
  if (!headers.has("accept")) headers.set("accept", "application/json");
  if (request.accessToken) {
    headers.set("authorization", `${request.authScheme ?? "Bearer"} ${request.accessToken.reveal()}`);
  }

  let body: BodyInit | undefined;
  if (request.body?.type === "json") {
    headers.set("content-type", "application/json");
    body = JSON.stringify(request.body.value);
  } else if (request.body?.type === "form") {
    headers.set("content-type", "application/x-www-form-urlencoded");
    body = new URLSearchParams(request.body.value).toString();
  } else if (request.body?.type === "bytes") {
    headers.set("content-type", request.body.contentType);
    // Copy into a fresh ArrayBuffer-backed view: `BodyInit` does not accept a SharedArrayBuffer view.
    body = new Uint8Array(request.body.value);
  }

  const startedAt = Date.now();
  const response = await runFetch({ ...request, logHost }, target, {
    method: request.method,
    headers,
    body,
  });

  let text: string;
  try {
    text = await response.text();
  } catch {
    // The status line arrived but the body did not: for a commit the outcome is still unknown.
    throw new SocialApiError({
      category: "network",
      platform: request.platform,
      code: "body_read_failed",
      httpStatus: response.status,
      endpoint: request.pathTemplate,
      outcomeUnknown: request.commit === true,
      message: `The answer from the ${request.platform} API was cut off.`,
    });
  }

  let json: unknown;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }

  logger.debug("social.http", {
    platform: request.platform,
    method: request.method,
    host: logHost,
    path: request.pathTemplate,
    status: response.status,
    durationMs: Date.now() - startedAt,
  });

  return {
    status: response.status,
    ok: response.ok,
    headers: response.headers,
    text,
    json,
    rateLimit: parseRateLimitHeaders(response.headers, request.now?.() ?? new Date()),
  };
}

/**
 * Reads a byte range of a media file from its signed Storage URL (for platforms that need
 * the bytes uploaded). `end` is inclusive. The URL is never logged and never overridden.
 */
export async function fetchMediaBytes(
  platform: PlatformId,
  mediaUrl: string,
  range: { start: number; end: number } | null,
  timeoutMs: number = UPLOAD_TIMEOUT_MS,
): Promise<Uint8Array> {
  const headers = new Headers();
  if (range) headers.set("range", `bytes=${range.start}-${range.end}`);
  const pathTemplate = "/{media-file}";
  let response: Response;
  try {
    response = await runFetch(
      { platform, method: "GET", pathTemplate, timeoutMs, logHost: hostOf(mediaUrl) },
      mediaUrl,
      { method: "GET", headers },
    );
  } catch (error) {
    // Our own storage could not be read: a media problem, retried on the media schedule.
    throw new SocialApiError({
      category: "media",
      platform,
      code: "media_fetch_failed",
      endpoint: pathTemplate,
      message: "The media file could not be read from storage.",
      cause: error,
    });
  }
  const expected = range ? 206 : 200;
  if (response.status !== expected && !(range && response.status === 200)) {
    throw new SocialApiError({
      category: "media",
      platform,
      code: "media_fetch_failed",
      httpStatus: response.status,
      endpoint: pathTemplate,
      message: "The media file could not be read from storage.",
    });
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    throw new SocialApiError({
      category: "media",
      platform,
      code: "media_fetch_failed",
      endpoint: pathTemplate,
      message: "The media file could not be read from storage.",
      cause: error,
    });
  }
  // A server that ignores `Range` answers 200 with the whole file: cut the wanted part.
  if (range && response.status === 200) return bytes.slice(range.start, range.end + 1);
  return bytes;
}

/**
 * Checks a URL that a platform handed back (upload session, upload target) before a token
 * or file is sent to it: HTTPS and a host the platform documents.
 */
export function assertPlatformUrl(
  platform: PlatformId,
  url: string,
  allowedHostSuffixes: readonly string[],
): string {
  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }
  const host = parsed?.hostname.toLowerCase() ?? "";
  const allowed =
    parsed?.protocol === "https:" &&
    allowedHostSuffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  if (!allowed) {
    throw new SocialApiError({
      category: "platform",
      platform,
      code: "unexpected_upload_host",
      message: `The ${platform} API returned an upload address on an unexpected host.`,
    });
  }
  return url;
}
