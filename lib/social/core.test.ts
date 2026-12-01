// @vitest-environment node
import { inspect } from "node:util";

import { describe, expect, it, vi } from "vitest";

import { logger } from "@/lib/logger";

import {
  SocialApiError,
  categoryFromHttpStatus,
  notSupportedError,
  sanitizeErrorText,
  toSocialApiError,
} from "./errors";
import {
  applyBaseUrlOverride,
  assertPlatformUrl,
  fetchMediaBytes,
  parseRateLimitHeaders,
  parseRetryAfter,
  socialFetch,
} from "./http";
import { computeCodeChallenge, generateCodeVerifier, generateState, hashState } from "./oauth/pkce";
import { classifyPublishError, runPublishStep } from "./publish-outcome";
import { FAKE_ACCESS_TOKEN, fakeContext, fakePost, jsonResponse, queueFetch, timeoutError, installSocialTestEnv } from "./testing/test-env";
import { Secret, type SocialAdapter } from "./types";

installSocialTestEnv();

describe("Secret", () => {
  it("never shows its value except through reveal()", () => {
    const secret = new Secret("super-secret-value");
    expect(secret.reveal()).toBe("super-secret-value");
    expect(String(secret)).toBe("[REDACTED]");
    expect(`${secret}`).toBe("[REDACTED]");
    expect(JSON.stringify({ secret })).toBe('{"secret":"[REDACTED]"}');
    expect(inspect({ secret })).not.toContain("super-secret-value");
    expect(Object.keys(secret)).toEqual([]);
  });
});

describe("errors", () => {
  it("removes credentials from messages", () => {
    const text = sanitizeErrorText(
      "Failed GET https://graph.example.test/me?access_token=abc123&x=1 with Bearer abc.def-123 and client_secret=shh",
    );
    expect(text).not.toContain("abc123");
    expect(text).not.toContain("abc.def-123");
    expect(text).not.toContain("shh");
    expect(text).toContain("https://graph.example.test/me?[REDACTED]");
  });

  it("truncates very long messages", () => {
    expect(sanitizeErrorText("x".repeat(2000)).length).toBeLessThanOrEqual(501);
  });

  it("maps HTTP statuses to categories", () => {
    expect(categoryFromHttpStatus(401)).toBe("auth");
    expect(categoryFromHttpStatus(429)).toBe("rate_limit");
    expect(categoryFromHttpStatus(400)).toBe("validation");
    expect(categoryFromHttpStatus(403)).toBe("validation");
    expect(categoryFromHttpStatus(500)).toBe("platform");
    expect(categoryFromHttpStatus(503)).toBe("platform");
    expect(categoryFromHttpStatus(408)).toBe("network");
    expect(categoryFromHttpStatus(302)).toBe("unknown");
  });

  it("computes the retry time from the reset time or retry-after", () => {
    const now = new Date("2026-11-29T12:00:00Z");
    const reset = new Date("2026-11-29T13:00:00Z");
    expect(new SocialApiError({ category: "rate_limit", message: "m", resetAt: reset }).retryAt(now)).toEqual(reset);
    expect(
      new SocialApiError({ category: "rate_limit", message: "m", retryAfterSeconds: 90 }).retryAt(now),
    ).toEqual(new Date("2026-11-29T12:01:30Z"));
    expect(new SocialApiError({ category: "platform", message: "m" }).retryAt(now)).toBeNull();
  });

  it("wraps unknown errors and serialises safely", () => {
    const wrapped = toSocialApiError(new Error("boom token=abc"), "facebook");
    expect(wrapped.category).toBe("unknown");
    expect(wrapped.platform).toBe("facebook");
    expect(JSON.stringify(wrapped)).not.toContain("abc");
    const same = new SocialApiError({ category: "auth", message: "m" });
    expect(toSocialApiError(same)).toBe(same);
    expect(same.needsReauth).toBe(true);
    expect(notSupportedError("youtube", "polls").category).toBe("validation");
  });
});

describe("pkce", () => {
  it("matches the RFC 7636 appendix B vector", () => {
    expect(computeCodeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("generates verifiers and states of the right shape", () => {
    expect(generateCodeVerifier()).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(generateState()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateState()).not.toBe(generateState());
    expect(hashState("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("http", () => {
  it("sends the bearer token, the query and a JSON body, and parses the answer", async () => {
    const { calls } = queueFetch(jsonResponse({ id: "1" }, 200, { "x-rate-limit-remaining": "7" }));
    const response = await socialFetch({
      platform: "facebook",
      method: "POST",
      url: "https://graph.example.test/v1/123/feed",
      pathTemplate: "/{page-id}/feed",
      query: { a: "b", skip: undefined },
      accessToken: new Secret(FAKE_ACCESS_TOKEN),
      body: { type: "json", value: { message: "hi" } },
    });
    expect(response.status).toBe(200);
    expect(response.json).toEqual({ id: "1" });
    expect(response.rateLimit.remaining).toBe(7);
    const call = calls[0]!;
    expect(call.url.toString()).toBe("https://graph.example.test/v1/123/feed?a=b");
    expect(call.headers.get("authorization")).toBe(`Bearer ${FAKE_ACCESS_TOKEN}`);
    expect(call.headers.get("content-type")).toBe("application/json");
    expect(call.body).toBe('{"message":"hi"}');
  });

  it("returns non-2xx answers without throwing and tolerates non-JSON bodies", async () => {
    queueFetch(new Response("<html>bad gateway</html>", { status: 502 }));
    const response = await socialFetch({
      platform: "youtube",
      method: "GET",
      url: "https://api.example.test/x",
      pathTemplate: "/x",
    });
    expect(response.ok).toBe(false);
    expect(response.json).toBeUndefined();
  });

  it("logs only method, host, path template and status", async () => {
    const lines: unknown[] = [];
    vi.spyOn(logger, "debug").mockImplementation((message, context) => void lines.push({ message, context }));
    queueFetch(jsonResponse({}));
    await socialFetch({
      platform: "facebook",
      method: "GET",
      url: "https://graph.example.test/v1/123456/feed",
      pathTemplate: "/{page-id}/feed",
      query: { access_token: "query-secret" },
      accessToken: new Secret(FAKE_ACCESS_TOKEN),
    });
    const logged = JSON.stringify(lines);
    expect(logged).toContain("/{page-id}/feed");
    expect(logged).toContain("graph.example.test");
    expect(logged).not.toContain("123456");
    expect(logged).not.toContain("query-secret");
    expect(logged).not.toContain(FAKE_ACCESS_TOKEN);
  });

  it("turns a timeout into a network error; a commit request has an unknown outcome", async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    queueFetch(timeoutError(), new TypeError("fetch failed"));
    const base = { platform: "instagram", method: "POST", url: "https://api.example.test/p", pathTemplate: "/p" } as const;
    const read = await socialFetch(base).catch((error: unknown) => error);
    expect(read).toBeInstanceOf(SocialApiError);
    expect(read).toMatchObject({ category: "network", code: "timeout", outcomeUnknown: false });
    const commit = await socialFetch({ ...base, commit: true }).catch((error: unknown) => error);
    expect(commit).toMatchObject({ category: "network", code: "network_error", outcomeUnknown: true });
  });

  it("redirects to the mock server when the override is set", () => {
    expect(applyBaseUrlOverride("https://graph.facebook.com/v1/me?x=1")).toBe("https://graph.facebook.com/v1/me?x=1");
    vi.stubEnv("SOCIAL_API_BASE_URL_OVERRIDE", "http://127.0.0.1:4010/");
    // The env cache was filled by the line above: reset through a fresh import of the config.
    return import("@/config/env").then(({ resetEnvCache }) => {
      resetEnvCache();
      expect(applyBaseUrlOverride("https://graph.facebook.com/v1/me?x=1")).toBe(
        "http://127.0.0.1:4010/graph.facebook.com/v1/me?x=1",
      );
    });
  });

  it("parses Retry-After and x-rate-limit headers", () => {
    const now = new Date("2026-11-29T12:00:00Z");
    expect(parseRetryAfter(new Headers({ "retry-after": "120" }), now)).toBe(120);
    expect(parseRetryAfter(new Headers({ "retry-after": "Sun, 29 Nov 2026 12:00:30 GMT" }), now)).toBe(30);
    expect(parseRetryAfter(new Headers({ "retry-after": "soon" }), now)).toBeNull();
    expect(parseRetryAfter(new Headers(), now)).toBeNull();
    const info = parseRateLimitHeaders(
      new Headers({ "x-rate-limit-limit": "100", "x-rate-limit-remaining": "0", "x-rate-limit-reset": "1795953900" }),
      now,
    );
    expect(info).toMatchObject({ limit: 100, remaining: 0 });
    expect(info.resetAt).toEqual(new Date(1795953900 * 1000));
    expect(parseRateLimitHeaders(new Headers({ "retry-after": "60" }), now).resetAt).toEqual(
      new Date("2026-11-29T12:01:00Z"),
    );
  });

  it("reads media byte ranges and reports storage failures as media errors", async () => {
    const file = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
    const { calls } = queueFetch(
      new Response(file.slice(2, 5), { status: 206 }),
      new Response(file, { status: 200 }),
      new Response("gone", { status: 404 }),
    );
    const url = "https://storage.example.test/f.mp4?token=signed";
    expect([...(await fetchMediaBytes("youtube", url, { start: 2, end: 4 }))]).toEqual([2, 3, 4]);
    expect(calls[0]!.headers.get("range")).toBe("bytes=2-4");
    // A server that ignores Range returns everything: the wanted part is cut out.
    expect([...(await fetchMediaBytes("youtube", url, { start: 2, end: 4 }))]).toEqual([2, 3, 4]);
    await expect(fetchMediaBytes("youtube", url, null)).rejects.toMatchObject({ category: "media" });
  });

  it("accepts upload URLs only on documented HTTPS hosts", () => {
    expect(assertPlatformUrl("youtube", "https://www.googleapis.com/upload?x=1", ["googleapis.com"])).toContain("googleapis");
    for (const bad of ["http://www.googleapis.com/u", "https://evilgoogleapis.com/u", "https://example.test/u", "nonsense"]) {
      expect(() => assertPlatformUrl("youtube", bad, ["googleapis.com"])).toThrow(SocialApiError);
    }
  });
});

describe("publish outcome", () => {
  const baseAdapter = {
    platform: "facebook",
    validatePost: () => [],
  } as unknown as SocialAdapter;
  const ctx = fakeContext({ platform: "facebook" });

  it("classifies thrown errors", () => {
    const now = new Date("2026-11-29T12:00:00Z");
    expect(classifyPublishError(new SocialApiError({ category: "auth", message: "m" })).kind).toBe("permanent");
    expect(classifyPublishError(new SocialApiError({ category: "validation", message: "m" })).kind).toBe("permanent");
    expect(classifyPublishError(new SocialApiError({ category: "platform", message: "m" })).kind).toBe("retryable");
    expect(classifyPublishError(new Error("x")).kind).toBe("retryable");
    expect(
      classifyPublishError(new SocialApiError({ category: "rate_limit", message: "m", retryAfterSeconds: 60 }), now),
    ).toMatchObject({ kind: "retryable", retryAt: new Date("2026-11-29T12:01:00Z") });
    // Unknown outcome wins over the category: never retried blindly.
    expect(
      classifyPublishError(new SocialApiError({ category: "network", message: "m", outcomeUnknown: true })).kind,
    ).toBe("unknown_outcome");
  });

  it("validates before the first step and does not call the platform on errors", async () => {
    const publish = vi.fn();
    const adapter = {
      ...baseAdapter,
      publish,
      validatePost: () => [
        { code: "note", field: "text", message: "only a warning", severity: "warning" },
        { code: "text_too_long", field: "text", message: "Too long", severity: "error" },
      ],
    } as unknown as SocialAdapter;
    const outcome = await runPublishStep(adapter, ctx, fakePost(), null);
    expect(outcome).toMatchObject({ kind: "permanent", error: { category: "validation", code: "text_too_long" } });
    expect(publish).not.toHaveBeenCalled();
  });

  it("passes results through and skips validation when resuming", async () => {
    const adapter = {
      ...baseAdapter,
      validatePost: () => [{ code: "x", field: "text", message: "bad", severity: "error" }],
      publish: async () => ({ kind: "done", externalPostId: "1", externalPostUrl: null }),
    } as unknown as SocialAdapter;
    expect(await runPublishStep(adapter, ctx, fakePost(), { step: "x" })).toEqual({
      kind: "done",
      externalPostId: "1",
      externalPostUrl: null,
    });
    const failing = {
      ...baseAdapter,
      publish: async () => {
        throw new SocialApiError({ category: "network", message: "m", outcomeUnknown: true });
      },
    } as unknown as SocialAdapter;
    expect((await runPublishStep(failing, ctx, fakePost(), null)).kind).toBe("unknown_outcome");
  });
});
