import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetEnvCache } from "@/config/env";

import { AIError, AINotConfiguredError, isAINotConfiguredError, isAIUnavailableError } from "./errors";
import { getAIAvailability, getAIProvider } from "./registry";

const API_KEY = "registry-test-key-NEVER-SHOWN";

function stubEnv(values: Record<string, string>): void {
  // Blank values count as "not set" in config/env.ts.
  for (const name of ["AI_PROVIDER", "AI_API_KEY", "AI_MODEL_DEFAULT", "AI_MODEL_FAST", "VERCEL_ENV"]) {
    vi.stubEnv(name, "");
  }
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
  resetEnvCache();
}

function captureNotConfigured(): AINotConfiguredError {
  try {
    getAIProvider();
  } catch (error) {
    if (isAINotConfiguredError(error)) return error;
    throw error;
  }
  throw new Error("Expected getAIProvider() to throw");
}

beforeEach(() => {
  stubEnv({});
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe("getAIProvider", () => {
  it("throws a typed 'not configured' error when the key is missing", () => {
    stubEnv({ AI_MODEL_DEFAULT: "some-model" });
    const error = captureNotConfigured();
    expect(error).toBeInstanceOf(AIError);
    expect(error.code).toBe("not_configured");
    expect(error.reason).toBe("missing_api_key");
    expect(error.variable).toBe("AI_API_KEY");
    expect(isAIUnavailableError(error)).toBe(true);
  });

  it("throws when the default model is not configured, without showing the key", () => {
    stubEnv({ AI_API_KEY: API_KEY });
    const error = captureNotConfigured();
    expect(error.reason).toBe("missing_model");
    expect(error.variable).toBe("AI_MODEL_DEFAULT");
    expect(`${error.message} ${JSON.stringify(error)}`).not.toContain(API_KEY);
  });

  it("builds the Anthropic provider with the configured models", () => {
    stubEnv({ AI_API_KEY: API_KEY, AI_MODEL_DEFAULT: "model-a", AI_MODEL_FAST: "model-b" });
    const provider = getAIProvider();
    expect(provider.name).toBe("anthropic");
    expect(provider.modelFor("default")).toBe("model-a");
    expect(provider.modelFor("fast")).toBe("model-b");
    expect(JSON.stringify(provider)).not.toContain(API_KEY);
  });

  it("uses the default model for the fast tier when no fast model is set", () => {
    stubEnv({ AI_API_KEY: API_KEY, AI_MODEL_DEFAULT: "model-a" });
    expect(getAIProvider().modelFor("fast")).toBe("model-a");
  });

  it("selects the fake provider only when AI_PROVIDER=fake", () => {
    stubEnv({ AI_PROVIDER: "fake" });
    expect(getAIProvider().name).toBe("fake");
    stubEnv({ AI_PROVIDER: "anthropic", AI_API_KEY: API_KEY, AI_MODEL_DEFAULT: "model-a" });
    expect(getAIProvider().name).toBe("anthropic");
    stubEnv({ AI_API_KEY: API_KEY, AI_MODEL_DEFAULT: "model-a" });
    expect(getAIProvider().name).toBe("anthropic");
  });

  it("refuses the fake provider in a production deployment", () => {
    stubEnv({ AI_PROVIDER: "fake", VERCEL_ENV: "production" });
    expect(captureNotConfigured().reason).toBe("fake_provider_in_production");
    stubEnv({ AI_PROVIDER: "fake", VERCEL_ENV: "preview" });
    expect(getAIProvider().name).toBe("fake");
  });

  it("rejects an unknown provider without echoing its name", () => {
    stubEnv({ AI_PROVIDER: "mystery-llm", AI_API_KEY: API_KEY });
    const error = captureNotConfigured();
    expect(error.reason).toBe("unknown_provider");
    expect(error.message).not.toContain("mystery-llm");
  });
});

describe("getAIAvailability", () => {
  it("reports unavailable with the reason instead of throwing", () => {
    expect(getAIAvailability()).toEqual({ available: false, reason: "missing_api_key" });
  });

  it("reports the real provider as not synthetic and the fake one as synthetic", () => {
    stubEnv({ AI_API_KEY: API_KEY, AI_MODEL_DEFAULT: "model-a" });
    expect(getAIAvailability()).toEqual({ available: true, provider: "anthropic", synthetic: false });
    stubEnv({ AI_PROVIDER: "fake" });
    expect(getAIAvailability()).toEqual({ available: true, provider: "fake", synthetic: true });
  });
});
