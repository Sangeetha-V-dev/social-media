import { beforeEach, describe, expect, it, vi } from "vitest";

import { fakeContext, fakeSupabase, TEST_IDS, type AuthState, type FakeSupabase } from "@/features/workspaces/test-support";
import { AIError, AINotConfiguredError } from "@/lib/ai/errors";
import { generateCaptions } from "@/lib/ai/features";
import { FAKE_OUTPUT_MARKER, createFakeProvider } from "@/lib/ai/providers/fake";
import type { AIProvider } from "@/lib/ai/types";
import type { Role } from "@/lib/dal/permissions";

import { aiPlatformLimits, runAi } from "./run-ai";
import { generateCaptionsSchema } from "./schemas";

const mocks = vi.hoisted(() => ({
  auth: { signedIn: true, ctx: null } as { signedIn: boolean; ctx: unknown },
  order: [] as string[],
  rateLimit: vi.fn(),
  availability: vi.fn(),
  provider: vi.fn(),
  tryConsumeCredits: vi.fn(),
  refundCredits: vi.fn(),
  recordGeneration: vi.fn(),
}));

vi.mock("@/lib/dal/workspace", async () => {
  const support = await import("@/features/workspaces/test-support");
  return {
    authorizeAction: (slug: string, permission: Parameters<ReturnType<typeof support.authorizeWith>>[1]) => {
      mocks.order.push("authorize");
      return support.authorizeWith(mocks.auth as AuthState)(slug, permission);
    },
  };
});
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/lib/ai/registry", () => ({ getAIAvailability: mocks.availability, getAIProvider: mocks.provider }));
vi.mock("@/lib/ai/usage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/usage")>()),
  tryConsumeCredits: mocks.tryConsumeCredits,
  refundCredits: mocks.refundCredits,
  recordGeneration: mocks.recordGeneration,
}));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const GENERATION_ID = "90000000-0000-4000-8000-000000000001";
const input = { workspaceSlug: "acme", topic: "Our spring sale", tone: "friendly", platform: "instagram" };

function signIn(role: Role, limits: unknown = { ai_credits_per_month: 50 }): FakeSupabase {
  const supabase = fakeSupabase({ subscription_plans: { data: { limits } } });
  mocks.auth.signedIn = true;
  mocks.auth.ctx = fakeContext(role, supabase.client);
  return supabase;
}

/** Runs the caption feature through the wrapper, with the provider the registry mock returns. */
function run(raw: unknown = input, feature = vi.fn(generateCaptions)) {
  const call = runAi({
    kind: "caption",
    input: raw,
    schema: generateCaptionsSchema,
    run: ({ parsed }, options) => {
      mocks.order.push("feature");
      return feature({ topic: parsed.topic, tone: parsed.tone, platform: parsed.platform, count: parsed.count }, options);
    },
  });
  return { call, feature };
}

function failingProvider(error: Error): AIProvider {
  return {
    name: "stub",
    modelFor: (tier) => `stub-${tier}`,
    generateText: async () => {
      throw error;
    },
    generateObject: async () => {
      throw error;
    },
  };
}

function expectNothingSpent() {
  expect(mocks.tryConsumeCredits).not.toHaveBeenCalled();
  expect(mocks.refundCredits).not.toHaveBeenCalled();
  expect(mocks.recordGeneration).not.toHaveBeenCalled();
  expect(mocks.order).not.toContain("feature");
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.order.length = 0;
  mocks.rateLimit.mockImplementation(async () => {
    mocks.order.push("rateLimit");
    return { allowed: true, retryAfterSeconds: 0 };
  });
  mocks.availability.mockImplementation(() => {
    mocks.order.push("availability");
    return { available: true, provider: "fake", synthetic: true };
  });
  mocks.provider.mockImplementation(() => createFakeProvider());
  mocks.tryConsumeCredits.mockImplementation(async () => {
    mocks.order.push("credits");
    return { allowed: true, used: 8, limit: 50, remaining: 42, periodStart: "2026-11-01" };
  });
  mocks.refundCredits.mockImplementation(async () => {
    mocks.order.push("refund");
    return 7;
  });
  mocks.recordGeneration.mockImplementation(async () => {
    mocks.order.push("log");
    return { id: GENERATION_ID };
  });
});

describe("runAi: guards, in order", () => {
  it("refuses a signed-out caller before anything else", async () => {
    mocks.auth.signedIn = false;
    mocks.auth.ctx = null;

    const result = await run().call;

    expect(result).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    expect(mocks.rateLimit).not.toHaveBeenCalled();
    expect(mocks.availability).not.toHaveBeenCalled();
    expectNothingSpent();
  });

  it("refuses a member of another workspace", async () => {
    signIn("owner");

    const result = await run({ ...input, workspaceSlug: "other" }).call;

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expectNothingSpent();
  });

  it("refuses a viewer: the role does not hold ai.use", async () => {
    const supabase = signIn("viewer");

    const result = await run().call;

    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(supabase.from).not.toHaveBeenCalled();
    expect(mocks.rateLimit).not.toHaveBeenCalled();
    expectNothingSpent();
  });

  it("refuses a role that lacks an extra permission of the action", async () => {
    signIn("contributor");

    const result = await runAi({
      kind: "caption",
      input,
      schema: generateCaptionsSchema,
      permissions: ["engagement.approve_ai_reply"],
      run: () => {
        throw new Error("must not run");
      },
    });

    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expectNothingSpent();
  });

  it.each([
    ["an empty topic", { ...input, topic: "   " }, "topic"],
    ["a topic over the length cap", { ...input, topic: "x".repeat(501) }, "topic"],
    ["an unknown platform", { ...input, platform: "myspace" }, "platform"],
    ["too many variants", { ...input, count: 6 }, "count"],
  ])("refuses %s before the rate limit and the credits", async (_name, raw, field) => {
    signIn("editor");

    const result = await run(raw).call;

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) expect(result.error.fieldErrors).toHaveProperty(field);
    expect(mocks.rateLimit).not.toHaveBeenCalled();
    expectNothingSpent();
  });

  it("refuses when the user is over the rate limit, per user", async () => {
    signIn("editor");
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 17 });

    const result = await run().call;

    expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 17 } });
    expect(mocks.rateLimit).toHaveBeenCalledWith("aiGeneration", TEST_IDS.user);
    expect(mocks.availability).not.toHaveBeenCalled();
    expectNothingSpent();
  });

  it("answers with a clear message when AI is not configured, and takes no credit", async () => {
    signIn("editor");
    mocks.availability.mockReturnValue({ available: false, reason: "missing_api_key" });

    const result = await run().call;

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    if (!result.ok) expect(result.error.message).toMatch(/not set up/i);
    expectNothingSpent();
  });

  it("stops in the prepare step before a credit is taken", async () => {
    signIn("editor");

    const result = await runAi({
      kind: "caption",
      input,
      schema: generateCaptionsSchema,
      prepare: async () => ({ ok: false, error: { code: "NOT_FOUND", message: "Gone." } }),
      run: () => {
        throw new Error("must not run");
      },
    });

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expectNothingSpent();
  });

  it("refuses when the credits are used up: nothing is called and nothing is consumed", async () => {
    signIn("editor");
    mocks.tryConsumeCredits.mockResolvedValue({ allowed: false, used: 50, limit: 50, remaining: 0, periodStart: "2026-11-01" });

    const { call, feature } = run();
    const result = await call;

    expect(result).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    expect(feature).not.toHaveBeenCalled();
    expect(mocks.provider).not.toHaveBeenCalled();
    expect(mocks.refundCredits).not.toHaveBeenCalled();
    expect(mocks.recordGeneration).not.toHaveBeenCalled();
  });

  it("fails closed when the plan cannot be read", async () => {
    const supabase = fakeSupabase({ subscription_plans: { data: null, error: { message: "boom", code: "XX000" } } });
    mocks.auth.ctx = fakeContext("editor", supabase.client);

    const result = await run().call;

    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    expectNothingSpent();
  });

  it("fails closed when the credit counter cannot be reached", async () => {
    signIn("editor");
    mocks.tryConsumeCredits.mockRejectedValue(new Error("AI credit usage could not be updated."));

    const { call, feature } = run();

    expect(await call).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    expect(feature).not.toHaveBeenCalled();
  });
});

describe("runAi: provider outcomes", () => {
  it("returns the result, charges once and logs it with tokens", async () => {
    const supabase = signIn("contributor");

    const result = await run().call;

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mocks.order).toEqual(["authorize", "rateLimit", "availability", "credits", "feature", "log"]);
    expect(result.result.data.captions[0]).toContain(FAKE_OUTPUT_MARKER);
    expect(result.synthetic).toBe(true);
    expect(result.generationId).toBe(GENERATION_ID);
    expect(result.usage).toEqual({ used: 8, limit: 50, remaining: 42, periodStart: "2026-11-01" });

    // Credits: the workspace of the verified membership, the plan's limit, the cost of the kind.
    expect(supabase.queriesFor("subscription_plans")[0]?.has("eq", "id", TEST_IDS.plan)).toBe(true);
    expect(mocks.tryConsumeCredits).toHaveBeenCalledWith(TEST_IDS.workspace, { aiCreditsPerMonth: 50 }, { cost: 1 });
    expect(mocks.refundCredits).not.toHaveBeenCalled();

    expect(mocks.recordGeneration).toHaveBeenCalledTimes(1);
    const [context, record] = mocks.recordGeneration.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(context).toEqual({ workspaceId: TEST_IDS.workspace, userId: TEST_IDS.user });
    expect(record).toMatchObject({ kind: "caption", status: "succeeded", provider: "fake", creditsUsed: 1 });
    const usage = record.usage as { inputTokens: number; outputTokens: number };
    expect(usage.inputTokens).toBeGreaterThan(0);
    expect(usage.outputTokens).toBeGreaterThan(0);
  });

  it("passes the platform limits of the capability matrix to the feature", async () => {
    signIn("editor");

    const { call, feature } = run();
    await call;

    const options = feature.mock.calls[0]?.[1];
    expect(options?.platformLimits).toEqual(aiPlatformLimits());
    expect(aiPlatformLimits().instagram).toMatchObject({ maxTextLength: 2200 });
  });

  it("treats an unreadable plan limit as zero credits, never as unlimited", async () => {
    signIn("editor", { ai_credits_per_month: "lots" });

    await run().call;

    expect(mocks.tryConsumeCredits).toHaveBeenCalledWith(TEST_IDS.workspace, { aiCreditsPerMonth: 0 }, { cost: 1 });
  });

  it("refunds the credit and logs the failure when the provider fails", async () => {
    signIn("editor");
    mocks.provider.mockReturnValue(failingProvider(new AIError("provider_error", "The AI provider had an internal error.")));

    const result = await run().call;

    expect(result).toMatchObject({ ok: false, error: { code: "PLATFORM_ERROR" } });
    if (!result.ok) expect(result.error.message).toMatch(/temporarily unavailable/i);
    expect(mocks.order).toEqual(["authorize", "rateLimit", "availability", "credits", "feature", "refund", "log"]);
    expect(mocks.refundCredits).toHaveBeenCalledWith(TEST_IDS.workspace, 1);
    const [context, record] = mocks.recordGeneration.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(context).toEqual({ workspaceId: TEST_IDS.workspace, userId: TEST_IDS.user });
    expect(record).toMatchObject({ kind: "caption", status: "failed", creditsUsed: 0 });
    expect(String(record.errorMessage)).toContain("provider_error");
    // The stored request is the user's own input, without the workspace slug.
    expect(record.input).toMatchObject({ topic: "Our spring sale", platform: "instagram" });
    expect(record.input).not.toHaveProperty("workspaceSlug");
  });

  it("logs a refused generation as blocked and refunds it", async () => {
    signIn("editor");
    mocks.provider.mockReturnValue(failingProvider(new AIError("refused", "The AI provider declined to answer.")));

    const result = await run().call;

    expect(result).toMatchObject({ ok: false, error: { code: "PLATFORM_ERROR" } });
    expect(mocks.refundCredits).toHaveBeenCalledWith(TEST_IDS.workspace, 1);
    expect(mocks.recordGeneration.mock.calls[0]?.[1]).toMatchObject({ status: "blocked" });
  });

  it("refunds without a log row when the provider was never reached", async () => {
    signIn("editor");
    mocks.provider.mockImplementation(() => {
      throw new AINotConfiguredError("missing_api_key", "AI is not configured: AI_API_KEY is not set.", "AI_API_KEY");
    });

    const result = await run().call;

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    expect(mocks.refundCredits).toHaveBeenCalledWith(TEST_IDS.workspace, 1);
    expect(mocks.recordGeneration).not.toHaveBeenCalled();
  });

  it("maps a provider rate limit to RATE_LIMITED with the wait time", async () => {
    signIn("editor");
    mocks.provider.mockReturnValue(failingProvider(new AIError("rate_limited", "Slow down.", { retryAfterSeconds: 9 })));

    const result = await run().call;

    expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 9 } });
    expect(mocks.refundCredits).toHaveBeenCalledTimes(1);
  });

  it("refunds and answers INTERNAL when the feature crashes with an unknown error", async () => {
    signIn("editor");

    const result = await run(input, vi.fn(async () => Promise.reject(new TypeError("boom")))).call;

    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    expect(mocks.refundCredits).toHaveBeenCalledWith(TEST_IDS.workspace, 1);
    expect(mocks.recordGeneration).not.toHaveBeenCalled();
  });

  it("never throws: a failing refund and a failing log still give an answer", async () => {
    signIn("editor");
    mocks.provider.mockReturnValue(failingProvider(new AIError("timeout", "The AI provider did not answer in time.")));
    mocks.refundCredits.mockRejectedValue(new Error("down"));
    mocks.recordGeneration.mockRejectedValue(new Error("down"));

    await expect(run().call).resolves.toMatchObject({ ok: false, error: { code: "PLATFORM_ERROR" } });
  });

  it("returns a paid result even when its log row could not be written", async () => {
    signIn("editor");
    mocks.recordGeneration.mockRejectedValue(new Error("down"));

    const result = await run().call;

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.generationId).toBeNull();
    expect(mocks.refundCredits).not.toHaveBeenCalled();
  });
});
