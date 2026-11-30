// @vitest-environment node
import { randomBytes } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EnvValidationError,
  MissingEnvError,
  env,
  getEnv,
  getEnvWarnings,
  parseServerEnv,
  requireEnv,
  resetEnvCache,
} from "./env";

const key = () => randomBytes(32).toString("base64");

const MINIMAL = {
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
};

/** Variables that failed, or [] when parsing succeeded. */
function failedVariables(source: Record<string, string | undefined>): string[] {
  try {
    parseServerEnv(source);
  } catch (error) {
    if (error instanceof EnvValidationError) return error.issues.map((issue) => issue.variable);
    throw error;
  }
  return [];
}

function errorMessage(source: Record<string, string | undefined>): string {
  try {
    parseServerEnv(source);
  } catch (error) {
    return error instanceof Error ? error.message : "";
  }
  return "";
}

describe("parseServerEnv — valid input", () => {
  it("starts with only the Supabase URL and publishable key, and applies defaults", () => {
    const parsed = parseServerEnv(MINIMAL);
    expect(parsed).toMatchObject({
      NODE_ENV: "development",
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      NEXT_PUBLIC_AUTH_PROVIDERS: [],
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
      TOKEN_ENCRYPTION_ACTIVE_VERSION: 1,
      PUBLISH_BATCH_SIZE: 10,
      PUBLISH_TIME_BUDGET_SECONDS: 240,
      PUBLISHING_PAUSED: false,
      ENABLED_PLATFORMS: [],
      AI_PROVIDER: "anthropic",
    });
    for (const name of [
      "SUPABASE_SECRET_KEY",
      "TOKEN_ENCRYPTION_KEYS",
      "CRON_SECRET",
      "CRON_SECRET_PREVIOUS",
      "AI_API_KEY",
      "META_APP_SECRET",
      "EMAIL_API_KEY",
      "SOCIAL_API_BASE_URL_OVERRIDE",
    ] as const) {
      expect(parsed[name]).toBeUndefined();
    }
  });

  it("accepts a copy of .env.example with its blank values and the empty key placeholder", () => {
    const parsed = parseServerEnv({
      ...MINIMAL,
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      NEXT_PUBLIC_AUTH_PROVIDERS: "",
      SUPABASE_SECRET_KEY: "",
      TOKEN_ENCRYPTION_KEYS: '{"1":""}',
      TOKEN_ENCRYPTION_ACTIVE_VERSION: "1",
      CRON_SECRET: "",
      CRON_SECRET_PREVIOUS: "",
      PUBLISH_BATCH_SIZE: "10",
      PUBLISH_TIME_BUDGET_SECONDS: "240",
      PUBLISHING_PAUSED: "false",
      ENABLED_PLATFORMS: "facebook,instagram,linkedin,youtube",
      AI_PROVIDER: "anthropic",
      AI_API_KEY: "",
      META_GRAPH_VERSION: "",
      LINKEDIN_API_VERSION: "   ",
      EMAIL_FROM: "SocialFlow AI <no-reply@example.com>",
      SOCIAL_API_BASE_URL_OVERRIDE: "",
    });
    expect(parsed.TOKEN_ENCRYPTION_KEYS).toBeUndefined();
    expect(parsed.SUPABASE_SECRET_KEY).toBeUndefined();
    expect(parsed.ENABLED_PLATFORMS).toEqual(["facebook", "instagram", "linkedin", "youtube"]);
    expect(parsed.EMAIL_FROM).toBe("SocialFlow AI <no-reply@example.com>");
  });

  it("parses every typed value", () => {
    const k1 = randomBytes(32);
    const k2 = randomBytes(32);
    const parsed = parseServerEnv({
      ...MINIMAL,
      NODE_ENV: "production",
      NEXT_PUBLIC_APP_URL: "https://app.example.com/",
      NEXT_PUBLIC_AUTH_PROVIDERS: " Google , github ,google",
      SUPABASE_SECRET_KEY: "sb_secret_test",
      TOKEN_ENCRYPTION_KEYS: JSON.stringify({ "1": k1.toString("base64"), "2": k2.toString("base64url") }),
      TOKEN_ENCRYPTION_ACTIVE_VERSION: "2",
      CRON_SECRET: "a".repeat(64),
      CRON_SECRET_PREVIOUS: "b".repeat(32),
      PUBLISH_BATCH_SIZE: "25",
      PUBLISH_TIME_BUDGET_SECONDS: "120",
      PUBLISHING_PAUSED: "true",
      ENABLED_PLATFORMS: "youtube, Facebook,x",
      META_GRAPH_VERSION: "v27.0",
      LINKEDIN_API_VERSION: "202606",
      SOCIAL_API_BASE_URL_OVERRIDE: "http://127.0.0.1:4010",
    });

    expect(parsed.NEXT_PUBLIC_APP_URL).toBe("https://app.example.com");
    expect(parsed.NEXT_PUBLIC_AUTH_PROVIDERS).toEqual(["google", "github"]);
    expect(parsed.TOKEN_ENCRYPTION_ACTIVE_VERSION).toBe(2);
    expect(parsed.TOKEN_ENCRYPTION_KEYS?.size).toBe(2);
    expect(parsed.TOKEN_ENCRYPTION_KEYS?.get(1)?.equals(k1)).toBe(true);
    expect(parsed.TOKEN_ENCRYPTION_KEYS?.get(2)?.equals(k2)).toBe(true);
    expect(parsed.PUBLISH_BATCH_SIZE).toBe(25);
    expect(parsed.PUBLISH_TIME_BUDGET_SECONDS).toBe(120);
    expect(parsed.PUBLISHING_PAUSED).toBe(true);
    // Registry order, whatever the order in the variable.
    expect(parsed.ENABLED_PLATFORMS).toEqual(["facebook", "youtube", "x"]);
    expect(parsed.META_GRAPH_VERSION).toBe("v27.0");
    expect(Object.isFrozen(parsed)).toBe(true);
  });

  it("ignores variables it does not know", () => {
    expect(() => parseServerEnv({ ...MINIMAL, PATH: "/usr/bin", SOMETHING_ELSE: "1" })).not.toThrow();
  });
});

describe("parseServerEnv — missing required", () => {
  it("names each missing required variable", () => {
    expect(failedVariables({})).toEqual([
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    ]);
    expect(failedVariables({ NEXT_PUBLIC_SUPABASE_URL: MINIMAL.NEXT_PUBLIC_SUPABASE_URL })).toEqual([
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    ]);
    expect(failedVariables({ ...MINIMAL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "   " })).toEqual([
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    ]);
    const message = errorMessage({});
    expect(message).toContain("NEXT_PUBLIC_SUPABASE_URL: Required but not set");
    expect(message).toContain("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: Required but not set");
  });
});

describe("parseServerEnv — TOKEN_ENCRYPTION_KEYS", () => {
  it.each([
    ["not JSON", "not-json"],
    ["truncated JSON", '{"1":"abc"'],
    ["a JSON string", '"abc"'],
    ["a JSON array", '["abc"]'],
    ["a JSON number", "5"],
    ["JSON null", "null"],
    ["a non-numeric version", JSON.stringify({ current: key() })],
    ["version zero", JSON.stringify({ "0": key() })],
    ["a negative version", JSON.stringify({ "-1": key() })],
    ["a non-string key", '{"1":12345}'],
    ["a nested object", '{"1":{"key":"abc"}}'],
    ["characters outside base64", '{"1":"not base64 !!!"}'],
  ])("rejects malformed input: %s", (_name, value) => {
    expect(failedVariables({ ...MINIMAL, TOKEN_ENCRYPTION_KEYS: value })).toEqual([
      "TOKEN_ENCRYPTION_KEYS",
    ]);
  });

  it.each([
    ["16 bytes", 16],
    ["24 bytes", 24],
    ["31 bytes", 31],
    ["33 bytes", 33],
    ["64 bytes", 64],
  ])("rejects a key of the wrong length: %s", (_name, bytes) => {
    const encoded = randomBytes(bytes).toString("base64");
    const source = { ...MINIMAL, TOKEN_ENCRYPTION_KEYS: JSON.stringify({ "1": encoded }) };
    expect(failedVariables(source)).toEqual(["TOKEN_ENCRYPTION_KEYS"]);
    const message = errorMessage(source);
    expect(message).toContain("Key version 1 must decode to exactly 32 bytes");
    expect(message).not.toContain(encoded);
  });

  it("rejects a hex-encoded 32-byte key (it decodes to 48 bytes as base64)", () => {
    const hex = randomBytes(32).toString("hex");
    expect(failedVariables({ ...MINIMAL, TOKEN_ENCRYPTION_KEYS: JSON.stringify({ "1": hex }) })).toEqual([
      "TOKEN_ENCRYPTION_KEYS",
    ]);
  });

  it("rejects an active version that has no key", () => {
    const keys = JSON.stringify({ "1": key() });
    expect(
      failedVariables({ ...MINIMAL, TOKEN_ENCRYPTION_KEYS: keys, TOKEN_ENCRYPTION_ACTIVE_VERSION: "2" }),
    ).toEqual(["TOKEN_ENCRYPTION_ACTIVE_VERSION"]);
    // One real key plus a blank placeholder for the active version is the same mistake.
    expect(
      failedVariables({
        ...MINIMAL,
        TOKEN_ENCRYPTION_KEYS: JSON.stringify({ "1": key(), "2": "" }),
        TOKEN_ENCRYPTION_ACTIVE_VERSION: "2",
      }),
    ).toEqual(["TOKEN_ENCRYPTION_ACTIVE_VERSION"]);
  });

  it("never echoes a secret value in the error message", () => {
    const secret = "sk-very-secret-value-1234567890";
    const message = errorMessage({
      NEXT_PUBLIC_SUPABASE_URL: "not a url",
      SUPABASE_SECRET_KEY: secret,
      CRON_SECRET: "short-cron-secret",
      TOKEN_ENCRYPTION_KEYS: `{"1":"${secret}"}`,
      AI_API_KEY: secret,
    });
    expect(message).toContain("TOKEN_ENCRYPTION_KEYS");
    expect(message).toContain("CRON_SECRET");
    expect(message).not.toContain(secret);
    expect(message).not.toContain("short-cron-secret");
  });
});

describe("parseServerEnv — other invalid values", () => {
  it.each([
    ["NEXT_PUBLIC_SUPABASE_URL", "not a url"],
    ["NEXT_PUBLIC_SUPABASE_URL", "ftp://example.com"],
    ["NEXT_PUBLIC_APP_URL", "localhost:3000"],
    ["NEXT_PUBLIC_APP_URL", "https://app.example.com/some/path"],
    ["NEXT_PUBLIC_APP_URL", "javascript:alert(1)"],
    ["NEXT_PUBLIC_AUTH_PROVIDERS", "google,git hub"],
    ["NODE_ENV", "staging"],
    ["CRON_SECRET", "too-short"],
    ["CRON_SECRET_PREVIOUS", "old-secret"],
    ["CRON_SECRET_PREVIOUS", "c".repeat(31)],
    ["TOKEN_ENCRYPTION_ACTIVE_VERSION", "0"],
    ["TOKEN_ENCRYPTION_ACTIVE_VERSION", "one"],
    ["PUBLISH_BATCH_SIZE", "0"],
    ["PUBLISH_BATCH_SIZE", "1000"],
    ["PUBLISH_BATCH_SIZE", "ten"],
    ["PUBLISH_BATCH_SIZE", "2.5"],
    ["PUBLISH_TIME_BUDGET_SECONDS", "300"],
    ["PUBLISH_TIME_BUDGET_SECONDS", "-5"],
    ["PUBLISHING_PAUSED", "yes"],
    ["PUBLISHING_PAUSED", "ture"],
    ["ENABLED_PLATFORMS", "facebook,myspace"],
    ["ENABLED_PLATFORMS", "tiktok"],
    ["META_GRAPH_VERSION", "27"],
    ["LINKEDIN_API_VERSION", "2026-06"],
    ["SOCIAL_API_BASE_URL_OVERRIDE", "mock-server"],
  ])("rejects %s=%s", (name, value) => {
    expect(failedVariables({ ...MINIMAL, [name]: value })).toEqual([name]);
  });

  it("refuses the test-only API override on a Vercel production deployment", () => {
    const override = { ...MINIMAL, SOCIAL_API_BASE_URL_OVERRIDE: "http://127.0.0.1:4010" };
    expect(failedVariables({ ...override, VERCEL_ENV: "production" })).toEqual([
      "SOCIAL_API_BASE_URL_OVERRIDE",
    ]);
    expect(failedVariables({ ...override, VERCEL_ENV: "preview" })).toEqual([]);
    expect(failedVariables(override)).toEqual([]);
  });

  it("reports every problem at once", () => {
    expect(
      failedVariables({ PUBLISH_BATCH_SIZE: "0", PUBLISHING_PAUSED: "maybe", CRON_SECRET: "short" }).sort(),
    ).toEqual(
      [
        "CRON_SECRET",
        "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
        "NEXT_PUBLIC_SUPABASE_URL",
        "PUBLISHING_PAUSED",
        "PUBLISH_BATCH_SIZE",
      ].sort(),
    );
  });
});

describe("env, getEnv and requireEnv", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  function stub(values: Record<string, string>): void {
    for (const name of ["SUPABASE_SECRET_KEY", "CRON_SECRET", "TOKEN_ENCRYPTION_KEYS", "ENABLED_PLATFORMS"]) {
      vi.stubEnv(name, "");
    }
    for (const [name, value] of Object.entries({ ...MINIMAL, ...values })) vi.stubEnv(name, value);
    resetEnvCache();
  }

  it("importing the module does not validate; the first read does", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
    resetEnvCache();
    // Reaching this line proves the import at the top of the file did not throw.
    expect(() => env.NEXT_PUBLIC_SUPABASE_URL).toThrow(EnvValidationError);
    expect(() => getEnv()).toThrow(/NEXT_PUBLIC_SUPABASE_URL/);
  });

  it("reads process.env lazily and caches the result", () => {
    stub({ PUBLISH_BATCH_SIZE: "7", ENABLED_PLATFORMS: "linkedin" });
    expect(env.PUBLISH_BATCH_SIZE).toBe(7);
    expect(env.ENABLED_PLATFORMS).toEqual(["linkedin"]);
    expect(env.NEXT_PUBLIC_SUPABASE_URL).toBe(MINIMAL.NEXT_PUBLIC_SUPABASE_URL);
    expect("PUBLISH_BATCH_SIZE" in env).toBe(true);
    expect(Object.keys(env)).toContain("NEXT_PUBLIC_APP_URL");

    vi.stubEnv("PUBLISH_BATCH_SIZE", "9");
    expect(env.PUBLISH_BATCH_SIZE).toBe(7);
    resetEnvCache();
    expect(env.PUBLISH_BATCH_SIZE).toBe(9);
  });

  it("cannot be written to", () => {
    stub({});
    expect(() => {
      (env as { PUBLISH_BATCH_SIZE: number }).PUBLISH_BATCH_SIZE = 99;
    }).toThrow(TypeError);
    expect(env.PUBLISH_BATCH_SIZE).toBe(10);
  });

  it("requireEnv returns a present value and throws an error naming a missing one", () => {
    stub({ SUPABASE_SECRET_KEY: "sb_secret_test" });
    expect(requireEnv("SUPABASE_SECRET_KEY")).toBe("sb_secret_test");
    expect(requireEnv("PUBLISH_BATCH_SIZE")).toBe(10);

    expect(() => requireEnv("CRON_SECRET")).toThrow(MissingEnvError);
    expect(() => requireEnv("CRON_SECRET")).toThrow(/CRON_SECRET/);
    expect(() => requireEnv("TOKEN_ENCRYPTION_KEYS")).toThrow(/TOKEN_ENCRYPTION_KEYS/);
    try {
      requireEnv("AI_API_KEY");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(MissingEnvError);
      expect((error as MissingEnvError).variable).toBe("AI_API_KEY");
    }
  });
});

describe("getEnvWarnings", () => {
  it("is silent outside production", () => {
    expect(getEnvWarnings(parseServerEnv(MINIMAL))).toEqual([]);
  });

  it("lists missing core secrets in production, by name only", () => {
    const warnings = getEnvWarnings(parseServerEnv({ ...MINIMAL, NODE_ENV: "production" }));
    expect(warnings).toEqual([
      "SUPABASE_SECRET_KEY is not set",
      "TOKEN_ENCRYPTION_KEYS is not set",
      "CRON_SECRET is not set",
      "NEXT_PUBLIC_APP_URL is not set; using http://localhost:3000",
    ]);
  });

  it("is silent in production when everything is configured", () => {
    const parsed = parseServerEnv({
      ...MINIMAL,
      NODE_ENV: "production",
      NEXT_PUBLIC_APP_URL: "https://app.example.com",
      SUPABASE_SECRET_KEY: "sb_secret_test",
      TOKEN_ENCRYPTION_KEYS: JSON.stringify({ "1": key() }),
      CRON_SECRET: "a".repeat(64),
    });
    expect(getEnvWarnings(parsed)).toEqual([]);
  });
});
