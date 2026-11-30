import "server-only";

import { z } from "zod";

import { DEFAULT_APP_URL, normalizeAppUrl, parseAuthProviders } from "@/config/env.client";
import { PUBLISH_DEFAULTS } from "@/config/limits";
import { parseEnabledPlatforms, type PlatformId } from "@/config/platforms";

/**
 * Server environment. The only server module that reads `process.env`.
 *
 * - Required everywhere: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
 * - Every secret is optional at parse time so the app starts in local development.
 *   Code that needs one calls `requireEnv('NAME')`, which throws an error naming the variable.
 * - Parsing is lazy: nothing is read until `env` (or `getEnv()`) is first used, so importing
 *   this module during `next build` cannot fail. `instrumentation.ts` validates at server start.
 * - Error messages name variables and never include their values.
 */

/** AES-256 keys by version, decoded from `TOKEN_ENCRYPTION_KEYS`. */
export type TokenEncryptionKeys = ReadonlyMap<number, Buffer>;

const AES_256_KEY_BYTES = 32;
const BASE64_PATTERN = /^[A-Za-z0-9+/_-]+={0,2}$/;
const KEY_VERSION_PATTERN = /^[1-9]\d{0,8}$/;

const optionalString = z.string().optional();

// Not z.httpUrl(): that refuses IP addresses and localhost, which local Supabase uses.
const httpUrl = z.url({ protocol: /^https?$/, error: "Expected an http(s) URL" });

const positiveInt = (min: number, max: number, fallback: number) =>
  z
    .string()
    .regex(/^\d+$/, "Expected a whole number")
    .transform(Number)
    .pipe(z.number().int().min(min).max(max))
    .default(fallback);

const tokenEncryptionKeysSchema = z
  .string()
  .transform((value, ctx): TokenEncryptionKeys | undefined => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      ctx.issues.push({ code: "custom", message: "Expected a JSON object", input: "" });
      return z.NEVER;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      ctx.issues.push({
        code: "custom",
        message: "Expected a JSON object of version -> base64 key",
        input: "",
      });
      return z.NEVER;
    }

    const keys = new Map<number, Buffer>();
    let failed = false;
    for (const [version, encoded] of Object.entries(parsed)) {
      if (!KEY_VERSION_PATTERN.test(version)) {
        // The version label is not secret, but it is still left out in case the JSON was mis-pasted.
        ctx.issues.push({
          code: "custom",
          message: "Key versions must be positive integers",
          input: "",
        });
        failed = true;
        continue;
      }
      // `{"1":""}` is the placeholder from .env.example: treat it as "not configured yet".
      if (encoded === "") continue;
      if (typeof encoded !== "string" || !BASE64_PATTERN.test(encoded)) {
        ctx.issues.push({
          code: "custom",
          message: `Key version ${version} is not a base64 string`,
          input: "",
        });
        failed = true;
        continue;
      }
      const key = Buffer.from(encoded, "base64");
      if (key.length !== AES_256_KEY_BYTES) {
        ctx.issues.push({
          code: "custom",
          message: `Key version ${version} must decode to exactly ${AES_256_KEY_BYTES} bytes`,
          input: "",
        });
        failed = true;
        continue;
      }
      keys.set(Number(version), key);
    }
    if (failed) return z.NEVER;
    return keys.size > 0 ? keys : undefined;
  })
  .optional();

const baseSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** Set by Vercel: `production`, `preview` or `development`. */
  VERCEL_ENV: optionalString,

  // Application
  NEXT_PUBLIC_APP_URL: z
    .string()
    .transform((value, ctx) => {
      const origin = normalizeAppUrl(value);
      if (origin === undefined) {
        ctx.issues.push({
          code: "custom",
          message: "Expected an http(s) origin without a path or trailing segment",
          input: "",
        });
        return z.NEVER;
      }
      return origin;
    })
    .default(DEFAULT_APP_URL),
  NEXT_PUBLIC_AUTH_PROVIDERS: z
    .string()
    .optional()
    .transform((value) => parseAuthProviders(value))
    .pipe(z.array(z.string().regex(/^[a-z0-9_]+$/, "Provider ids are lower-case words"))),

  // Supabase
  NEXT_PUBLIC_SUPABASE_URL: httpUrl,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string(),
  SUPABASE_SECRET_KEY: optionalString,

  // Token encryption
  TOKEN_ENCRYPTION_KEYS: tokenEncryptionKeysSchema,
  TOKEN_ENCRYPTION_ACTIVE_VERSION: positiveInt(1, 999_999_999, 1),

  // Scheduled jobs
  CRON_SECRET: z.string().min(32, "Must be at least 32 characters").optional(),
  // The previous secret is accepted exactly like the current one while it is set, so it
  // must be as strong.
  CRON_SECRET_PREVIOUS: z.string().min(32, "Must be at least 32 characters").optional(),
  PUBLISH_BATCH_SIZE: positiveInt(1, 100, PUBLISH_DEFAULTS.batchSize),
  PUBLISH_TIME_BUDGET_SECONDS: positiveInt(
    10,
    PUBLISH_DEFAULTS.maxDurationSeconds - 20,
    PUBLISH_DEFAULTS.timeBudgetSeconds,
  ),
  // Strict on purpose: a typo in the incident switch must not silently mean "not paused".
  PUBLISHING_PAUSED: z
    .enum(["true", "false"], "Expected true or false")
    .default("false")
    .transform((value) => value === "true"),

  // Platform feature flags. Missing means no platform is enabled.
  ENABLED_PLATFORMS: z
    .string()
    .optional()
    .transform((value, ctx): PlatformId[] => {
      const { platforms, unknown } = parseEnabledPlatforms(value);
      if (unknown.length > 0) {
        ctx.issues.push({
          code: "custom",
          message: `Unknown platform(s): ${unknown.join(", ")}`,
          input: "",
        });
        return z.NEVER;
      }
      return platforms;
    }),

  // AI provider
  AI_PROVIDER: z.string().default("anthropic"),
  AI_API_KEY: optionalString,
  AI_MODEL_DEFAULT: optionalString,
  AI_MODEL_FAST: optionalString,

  // Meta (Facebook Pages, shared webhook settings, WhatsApp)
  META_APP_ID: optionalString,
  META_APP_SECRET: optionalString,
  META_WEBHOOK_VERIFY_TOKEN: optionalString,
  META_GRAPH_VERSION: z
    .string()
    .regex(/^v\d+\.\d+$/, "Expected a Graph API version such as v27.0")
    .optional(),
  INSTAGRAM_APP_ID: optionalString,
  INSTAGRAM_APP_SECRET: optionalString,
  THREADS_APP_ID: optionalString,
  THREADS_APP_SECRET: optionalString,
  WHATSAPP_CONFIG_ID: optionalString,

  // LinkedIn
  LINKEDIN_CLIENT_ID: optionalString,
  LINKEDIN_CLIENT_SECRET: optionalString,
  LINKEDIN_API_VERSION: z.string().regex(/^\d{6}$/, "Expected the format YYYYMM").optional(),
  LINKEDIN_PAGES_CLIENT_ID: optionalString,
  LINKEDIN_PAGES_CLIENT_SECRET: optionalString,

  // YouTube (Google OAuth)
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
  /** `hub.secret` of YouTube push subscriptions. When unset it is derived from the client secret. */
  YOUTUBE_PUSH_SECRET: z.string().min(32, "Must be at least 32 characters").optional(),

  // X, Pinterest, Reddit
  X_CLIENT_ID: optionalString,
  X_CLIENT_SECRET: optionalString,
  PINTEREST_APP_ID: optionalString,
  PINTEREST_APP_SECRET: optionalString,
  REDDIT_CLIENT_ID: optionalString,
  REDDIT_CLIENT_SECRET: optionalString,
  REDDIT_USER_AGENT: optionalString,

  // Email
  EMAIL_FROM: optionalString,
  EMAIL_PROVIDER: optionalString,
  EMAIL_API_KEY: optionalString,

  // Testing only
  VERCEL_AUTOMATION_BYPASS_SECRET: optionalString,
  SOCIAL_API_BASE_URL_OVERRIDE: httpUrl.optional(),
});

const serverSchema = baseSchema.check((ctx) => {
  const value = ctx.value;
  if (
    value.TOKEN_ENCRYPTION_KEYS !== undefined &&
    !value.TOKEN_ENCRYPTION_KEYS.has(value.TOKEN_ENCRYPTION_ACTIVE_VERSION)
  ) {
    ctx.issues.push({
      code: "custom",
      message: "The active version has no key in TOKEN_ENCRYPTION_KEYS",
      path: ["TOKEN_ENCRYPTION_ACTIVE_VERSION"],
      input: "",
    });
  }
  if (value.SOCIAL_API_BASE_URL_OVERRIDE !== undefined && value.VERCEL_ENV === "production") {
    ctx.issues.push({
      code: "custom",
      message: "Testing only: must not be set in a production deployment",
      path: ["SOCIAL_API_BASE_URL_OVERRIDE"],
      input: "",
    });
  }
});

export type ServerEnv = Readonly<z.output<typeof baseSchema>>;
export type ServerEnvName = keyof ServerEnv;

export type EnvIssue = { readonly variable: string; readonly message: string };

/** Thrown when the environment fails validation. Lists variable names, never values. */
export class EnvValidationError extends Error {
  readonly issues: readonly EnvIssue[];

  constructor(issues: readonly EnvIssue[]) {
    super(
      `Invalid environment variables:\n${issues
        .map((issue) => `  - ${issue.variable}: ${issue.message}`)
        .join("\n")}\nSee .env.example for the meaning of each variable.`,
    );
    this.name = "EnvValidationError";
    this.issues = issues;
  }
}

/** Thrown by `requireEnv` when a feature needs a variable that is not set. */
export class MissingEnvError extends Error {
  readonly variable: string;

  constructor(variable: string) {
    super(
      `Missing environment variable ${variable}. This feature cannot run without it; see .env.example.`,
    );
    this.name = "MissingEnvError";
    this.variable = variable;
  }
}

const ENV_NAMES = Object.keys(baseSchema.shape) as ServerEnvName[];

/**
 * Validates a raw environment (for example `process.env`). Pure: no caching, no globals.
 * Blank values are treated as missing, because `.env.example` lists optional variables as `NAME=`.
 */
export function parseServerEnv(source: Readonly<Record<string, string | undefined>>): ServerEnv {
  const input: Record<string, string> = {};
  for (const name of ENV_NAMES) {
    const value = source[name]?.trim();
    if (value) input[name] = value;
  }

  const result = serverSchema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const variable = String(issue.path[0] ?? "(environment)");
      const missing = issue.code === "invalid_type" && !(variable in input);
      return { variable, message: missing ? "Required but not set" : issue.message };
    });
    throw new EnvValidationError(issues);
  }
  return Object.freeze(result.data);
}

let cached: ServerEnv | undefined;

/** Parses `process.env` on first use and caches the result. Throws `EnvValidationError`. */
export function getEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}

/** Clears the cache so the next read parses `process.env` again. For tests. */
export function resetEnvCache(): void {
  cached = undefined;
}

/**
 * Typed environment. Reads are lazy: the first property access validates `process.env`.
 * Optional values are `undefined` when not set; use `requireEnv` when a feature needs one.
 */
export const env: ServerEnv = new Proxy({} as ServerEnv, {
  get(_target, property) {
    if (typeof property !== "string") return undefined;
    return getEnv()[property as ServerEnvName];
  },
  has(_target, property) {
    return typeof property === "string" && property in getEnv();
  },
  ownKeys() {
    return Reflect.ownKeys(getEnv());
  },
  getOwnPropertyDescriptor(_target, property) {
    const descriptor = Reflect.getOwnPropertyDescriptor(getEnv(), property);
    return descriptor ? { ...descriptor, configurable: true } : undefined;
  },
  set() {
    return false;
  },
});

/**
 * Returns a variable that the calling feature cannot work without.
 * Throws `MissingEnvError` (naming the variable) when it is not set.
 *
 * @example const secretKey = requireEnv('SUPABASE_SECRET_KEY');
 */
export function requireEnv<Name extends ServerEnvName>(name: Name): NonNullable<ServerEnv[Name]> {
  const value = getEnv()[name];
  if (value === undefined || value === null) {
    throw new MissingEnvError(name);
  }
  return value;
}

/**
 * Non-fatal problems worth a log line at startup in production: the app starts without
 * these values, but the features that need them will fail. Names only, never values.
 */
export function getEnvWarnings(value: ServerEnv = getEnv()): string[] {
  if (value.NODE_ENV !== "production") return [];
  const warnings: string[] = [];
  for (const name of ["SUPABASE_SECRET_KEY", "TOKEN_ENCRYPTION_KEYS", "CRON_SECRET"] as const) {
    if (value[name] === undefined) warnings.push(`${name} is not set`);
  }
  if (value.NEXT_PUBLIC_APP_URL === DEFAULT_APP_URL) {
    warnings.push(`NEXT_PUBLIC_APP_URL is not set; using ${DEFAULT_APP_URL}`);
  }
  return warnings;
}
