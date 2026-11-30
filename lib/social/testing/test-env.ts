import "server-only";

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, vi } from "vitest";

import { resetEnvCache } from "@/config/env";

import { Secret, type AdapterContext, type PublishInput, type PublishMedia, type TokenSet } from "../types";

/** Test helpers for lib/social. Nothing here talks to a real platform. */

export const TEST_ENV: Readonly<Record<string, string>> = {
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  TOKEN_ENCRYPTION_KEYS: JSON.stringify({ "1": randomBytes(32).toString("base64") }),
  TOKEN_ENCRYPTION_ACTIVE_VERSION: "1",
  ENABLED_PLATFORMS: "facebook,instagram,linkedin,youtube",
  META_APP_ID: "1000000000000001",
  META_APP_SECRET: "fake-meta-app-secret",
  META_WEBHOOK_VERIFY_TOKEN: "fake-verify-token",
  INSTAGRAM_APP_ID: "2000000000000002",
  INSTAGRAM_APP_SECRET: "fake-instagram-app-secret",
  LINKEDIN_CLIENT_ID: "fake-linkedin-client-id",
  LINKEDIN_CLIENT_SECRET: "fake-linkedin-client-secret",
  GOOGLE_CLIENT_ID: "fake-google-client-id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "fake-google-client-secret",
};

/** Registers hooks that give every test a valid, fake environment. Call at the top of a test file. */
export function installSocialTestEnv(overrides: Readonly<Record<string, string>> = {}): void {
  beforeEach(() => {
    for (const [name, value] of Object.entries({ ...TEST_ENV, ...overrides })) vi.stubEnv(name, value);
    resetEnvCache();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetEnvCache();
  });
}

export type RecordedRequest = {
  url: URL;
  method: string;
  headers: Headers;
  /** Text bodies as text; byte bodies as `Uint8Array`. */
  body: string | Uint8Array | undefined;
};

type Reply = Response | Error | ((request: RecordedRequest) => Response);

/**
 * Replaces global `fetch` with a queue of replies. An `Error` reply rejects (network failure).
 * A request with no reply left fails the test.
 */
export function queueFetch(...replies: Reply[]): { calls: RecordedRequest[] } {
  const calls: RecordedRequest[] = [];
  const queue = [...replies];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawBody = init?.body;
    const recorded: RecordedRequest = {
      url: new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body:
        typeof rawBody === "string" || rawBody instanceof Uint8Array || rawBody === undefined
          ? (rawBody as string | Uint8Array | undefined)
          : String(rawBody),
    };
    calls.push(recorded);
    const reply = queue.shift();
    if (reply === undefined) {
      throw new Error(`Unexpected request in test: ${recorded.method} ${recorded.url.host}${recorded.url.pathname}`);
    }
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply(recorded) : reply;
  });
  return { calls };
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/** What `fetch` rejects with when the `AbortController` timer fires. */
export function timeoutError(): Error {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

/** Loads `tests/fixtures/<platform>/<name>.json`. */
export function loadFixture(platform: string, name: string): unknown {
  const path = join(process.cwd(), "tests", "fixtures", platform, `${name}.json`);
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

export const FAKE_ACCESS_TOKEN = "FAKE-ACCESS-TOKEN-not-real-0001";

export function fakeContext(overrides: Partial<AdapterContext> & Pick<AdapterContext, "platform">): AdapterContext {
  return {
    socialAccountId: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    externalAccountId: "100000000000001",
    accessToken: new Secret(FAKE_ACCESS_TOKEN),
    grantedScopes: [],
    metadata: {},
    now: () => new Date("2026-11-29T12:00:00.000Z"),
    ...overrides,
  };
}

export function fakeTokenSet(overrides: Partial<TokenSet> = {}): TokenSet {
  return {
    accessToken: new Secret(FAKE_ACCESS_TOKEN),
    refreshToken: null,
    tokenType: "bearer",
    accessTokenExpiresAt: null,
    refreshTokenExpiresAt: null,
    scopes: [],
    obtainedAt: new Date("2026-11-29T12:00:00.000Z"),
    ...overrides,
  };
}

export function fakeImage(overrides: Partial<PublishMedia> = {}): PublishMedia {
  return {
    kind: "image",
    url: "https://storage.example.test/media/fake-image.jpg?token=fake-signed",
    mimeType: "image/jpeg",
    sizeBytes: 500_000,
    width: 1080,
    height: 1080,
    durationMs: null,
    altText: null,
    ...overrides,
  };
}

export function fakeVideo(overrides: Partial<PublishMedia> = {}): PublishMedia {
  return {
    kind: "video",
    url: "https://storage.example.test/media/fake-video.mp4?token=fake-signed",
    mimeType: "video/mp4",
    sizeBytes: 5_000_000,
    width: 1080,
    height: 1920,
    durationMs: 30_000,
    altText: null,
    ...overrides,
  };
}

export function fakePost(overrides: Partial<PublishInput> = {}): PublishInput {
  return {
    text: "Hello from a test",
    linkUrl: null,
    media: [],
    options: {},
    idempotencyKey: "33333333-3333-4333-8333-333333333333",
    ...overrides,
  };
}
