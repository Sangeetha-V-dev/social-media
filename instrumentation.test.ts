// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import { resetEnvCache } from "@/config/env";
import { setMinLogLevel } from "@/lib/logger";

import { onRequestError, register } from "./instrumentation";

// Note: the shared Vitest config only collects tests under app/, components/, config/,
// features/, hooks/ and lib/, so this root-level file runs only when the config's
// `include` lists it (see the hand-off note for this module).

type RequestInfo = Parameters<typeof onRequestError>[1];
type ErrorContext = Parameters<typeof onRequestError>[2];

const context: ErrorContext = {
  routerKind: "App Router",
  routePath: "/w/[workspaceSlug]/posts",
  routeType: "render",
  renderSource: "react-server-components",
  revalidateReason: undefined,
};

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
  setMinLogLevel("debug");
});

describe("onRequestError", () => {
  it("logs route and digest, and never headers, cookies or the query string", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const request: RequestInfo = {
      path: "/w/acme/posts?token_hash=TOKENHASH123&code=OAUTHCODE456",
      method: "GET",
      headers: {
        cookie: "sb-access-token=COOKIEVALUE789",
        authorization: "Bearer HEADERSECRET000",
        "user-agent": "vitest",
      },
    };
    const error = Object.assign(new Error("Database unavailable for jane@example.com"), {
      digest: "1234567890",
    });

    await onRequestError(error, request, context);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const line = String(errorSpy.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({
      level: "error",
      message: "Request error",
      digest: "1234567890",
      method: "GET",
      path: "/w/acme/posts",
      routePath: "/w/[workspaceSlug]/posts",
      routeType: "render",
      routerKind: "App Router",
      error: { name: "Error", message: "Database unavailable for j***@example.com" },
    });
    for (const secret of [
      "TOKENHASH123",
      "OAUTHCODE456",
      "COOKIEVALUE789",
      "HEADERSECRET000",
      "user-agent",
      "jane@example.com",
    ]) {
      expect(line).not.toContain(secret);
    }
  });

  it("handles a thrown value that is not an Error", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await onRequestError("plain string failure", { path: "/api/cron/publish", method: "POST", headers: {} }, {
      ...context,
      routePath: "/api/cron/publish",
      routeType: "route",
    });
    expect(JSON.parse(String(errorSpy.mock.calls[0]?.[0]))).toMatchObject({
      path: "/api/cron/publish",
      routeType: "route",
      error: "plain string failure",
    });
  });
});

describe("register", () => {
  function stub(values: Record<string, string>): void {
    for (const [name, value] of Object.entries({
      NEXT_RUNTIME: "nodejs",
      NEXT_PHASE: "",
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
      ...values,
    })) {
      vi.stubEnv(name, value);
    }
    resetEnvCache();
  }

  it("passes with a valid environment", async () => {
    stub({});
    await expect(register()).resolves.toBeUndefined();
  });

  it("fails at startup with an error naming the variable, without printing values", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    stub({ NEXT_PUBLIC_SUPABASE_URL: "", CRON_SECRET: "short-secret-value" });

    await expect(register()).rejects.toThrow(/NEXT_PUBLIC_SUPABASE_URL/);

    const line = String(errorSpy.mock.calls[0]?.[0]);
    expect(line).toContain("Environment validation failed");
    expect(line).toContain("CRON_SECRET");
    expect(line).not.toContain("short-secret-value");
  });

  it("does not validate during next build or outside the Node.js runtime", async () => {
    stub({ NEXT_PUBLIC_SUPABASE_URL: "", NEXT_PHASE: "phase-production-build" });
    await expect(register()).resolves.toBeUndefined();

    stub({ NEXT_PUBLIC_SUPABASE_URL: "", NEXT_RUNTIME: "edge" });
    await expect(register()).resolves.toBeUndefined();
  });

  it("warns about missing core secrets in production", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    stub({ NODE_ENV: "production", SUPABASE_SECRET_KEY: "", TOKEN_ENCRYPTION_KEYS: "", CRON_SECRET: "" });
    await register();
    const text = warnSpy.mock.calls.map((call) => String(call[0])).join("\n");
    expect(text).toContain("SUPABASE_SECRET_KEY is not set");
    expect(text).toContain("CRON_SECRET is not set");
  });
});
