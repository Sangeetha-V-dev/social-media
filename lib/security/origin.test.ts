// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import { resetEnvCache } from "@/config/env";

import { isSameOrigin, verifyRequestOrigin } from "./origin";

const APP_URL = "https://app.socialflow.example";

function requestWithOrigin(origin?: string): Request {
  const headers = new Headers();
  if (origin !== undefined) headers.set("origin", origin);
  return new Request(`${APP_URL}/api/exports/analytics`, { method: "POST", headers });
}

describe("isSameOrigin", () => {
  it.each([
    [APP_URL, APP_URL],
    ["http://localhost:3000", "http://localhost:3000"],
    ["https://app.socialflow.example", "https://app.socialflow.example/"],
    ["https://app.socialflow.example", "https://app.socialflow.example:443"],
  ])("accepts %s for app URL %s", (origin, appUrl) => {
    expect(isSameOrigin(origin, appUrl)).toBe(true);
  });

  it.each([
    ["other host", "https://evil.example"],
    ["subdomain", "https://evil.app.socialflow.example"],
    ["suffix trick", "https://app.socialflow.example.evil.example"],
    ["prefix trick", "https://app.socialflow.example@evil.example"],
    ["other scheme", "http://app.socialflow.example"],
    ["other port", "https://app.socialflow.example:8443"],
    ["with path", "https://app.socialflow.example/path"],
    ["trailing slash", "https://app.socialflow.example/"],
    ["opaque origin", "null"],
    ["empty", ""],
    ["not a URL", "app.socialflow.example"],
    ["non-http scheme", "chrome-extension://abcdef"],
  ])("rejects %s", (_name, origin) => {
    expect(isSameOrigin(origin, APP_URL)).toBe(false);
  });

  it("rejects a missing origin and an unusable app URL", () => {
    expect(isSameOrigin(null, APP_URL)).toBe(false);
    expect(isSameOrigin(undefined, APP_URL)).toBe(false);
    expect(isSameOrigin(APP_URL, "not a url")).toBe(false);
    expect(isSameOrigin("null", "null")).toBe(false);
  });
});

describe("verifyRequestOrigin", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it("checks the Origin header against the given app URL", () => {
    expect(verifyRequestOrigin(requestWithOrigin(APP_URL), APP_URL)).toBe(true);
    expect(verifyRequestOrigin(requestWithOrigin("https://evil.example"), APP_URL)).toBe(false);
    expect(verifyRequestOrigin(requestWithOrigin(), APP_URL)).toBe(false);
  });

  it("defaults to NEXT_PUBLIC_APP_URL", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", `${APP_URL}/`);
    resetEnvCache();
    expect(verifyRequestOrigin(requestWithOrigin(APP_URL))).toBe(true);
    expect(verifyRequestOrigin(requestWithOrigin("http://localhost:3000"))).toBe(false);
  });
});
