import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminSupabaseClient } from "@/lib/supabase/admin";

import { AIError } from "./errors";
import { generateCaptions } from "./features";
import { createFakeProvider } from "./providers/fake";
import {
  checkCredits,
  consumeCredits,
  currentUsagePeriodStart,
  generationRecordFromError,
  generationRecordFromResult,
  parsePlanCreditLimits,
  recordGeneration,
  refundCredits,
  tryConsumeCredits,
} from "./usage";

// The real admin client needs the secret key; these tests never create one.
const createAdminClientMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: createAdminClientMock }));

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";

type DbError = { code: string; message: string } | null;

function mockClient(results: {
  insert?: { data: { id: string } | null; error: DbError };
  counter?: { data: { value: number } | null; error: DbError };
  rpc?: { data: unknown; error: DbError };
}) {
  const calls = {
    from: [] as string[],
    insert: [] as unknown[],
    select: [] as string[],
    eq: [] as [string, unknown][],
    rpc: [] as [string, unknown][],
  };
  const insertChain = {
    select: (columns: string) => {
      calls.select.push(columns);
      return { single: async () => results.insert ?? { data: { id: "generation-1" }, error: null } };
    },
  };
  const selectChain = {
    eq: (column: string, value: unknown) => {
      calls.eq.push([column, value]);
      return selectChain;
    },
    maybeSingle: async () => results.counter ?? { data: null, error: null },
  };
  const client = {
    from: (table: string) => {
      calls.from.push(table);
      return {
        insert: (row: unknown) => {
          calls.insert.push(row);
          return insertChain;
        },
        select: (columns: string) => {
          calls.select.push(columns);
          return selectChain;
        },
      };
    },
    rpc: async (name: string, args: unknown) => {
      calls.rpc.push([name, args]);
      return results.rpc ?? { data: 1, error: null };
    },
  };
  return { client: client as unknown as AdminSupabaseClient, calls };
}

beforeEach(() => {
  createAdminClientMock.mockReset();
});

describe("recordGeneration", () => {
  it("inserts a succeeded row for the trusted workspace and returns its ID", async () => {
    const { client, calls } = mockClient({});
    const result = await recordGeneration(
      { workspaceId: WORKSPACE_ID, userId: USER_ID },
      {
        kind: "caption",
        provider: "anthropic",
        model: "configured-model",
        promptVersion: "caption.v1",
        input: { topic: "Bread" },
        output: { captions: ["A"] },
        usage: { inputTokens: 100, outputTokens: 20 },
        status: "succeeded",
        latencyMs: 812.4,
        finishReason: "stop",
        providerRequestId: "req_123",
        repaired: true,
      },
      client,
    );

    expect(result).toEqual({ id: "generation-1" });
    expect(calls.from).toEqual(["ai_generations"]);
    expect(calls.select).toEqual(["id"]);
    expect(calls.insert).toEqual([
      {
        workspace_id: WORKSPACE_ID,
        user_id: USER_ID,
        kind: "caption",
        provider: "anthropic",
        model: "configured-model",
        prompt_version: "caption.v1",
        input: { topic: "Bread" },
        output: { captions: ["A"] },
        input_tokens: 100,
        output_tokens: 20,
        credits_used: 1,
        status: "succeeded",
        error_message: null,
        latency_ms: 812,
        finish_reason: "stop",
        provider_request_id: "req_123",
        repaired: true,
      },
    ]);
    expect(createAdminClientMock).not.toHaveBeenCalled();
  });

  it("records failures with no credits, null tokens and a capped message", async () => {
    const { client, calls } = mockClient({});
    await recordGeneration(
      { workspaceId: WORKSPACE_ID, userId: null },
      {
        kind: "reply",
        provider: "anthropic",
        model: "m",
        promptVersion: "reply.v1",
        input: {},
        status: "failed",
        errorMessage: "x".repeat(900),
      },
      client,
    );
    expect(calls.insert[0]).toMatchObject({
      user_id: null,
      output: null,
      input_tokens: null,
      output_tokens: null,
      credits_used: 0,
      status: "failed",
      // Nothing was reported: stored as missing, never as zero.
      latency_ms: null,
      finish_reason: null,
      provider_request_id: null,
      repaired: false,
    });
    expect((calls.insert[0] as { error_message: string }).error_message).toHaveLength(500);
  });

  it("stores a clean latency and a capped request ID", async () => {
    const { client, calls } = mockClient({});
    const base = { kind: "ideas", provider: "p", model: "m", promptVersion: "ideas.v1", input: {}, status: "succeeded" } as const;
    await recordGeneration({ workspaceId: WORKSPACE_ID, userId: USER_ID }, { ...base, latencyMs: -5, providerRequestId: "r".repeat(900) }, client);
    await recordGeneration({ workspaceId: WORKSPACE_ID, userId: USER_ID }, { ...base, latencyMs: Number.NaN, finishReason: "other" }, client);

    expect(calls.insert[0]).toMatchObject({ latency_ms: 0 });
    expect((calls.insert[0] as { provider_request_id: string }).provider_request_id).toHaveLength(200);
    expect(calls.insert[1]).toMatchObject({ latency_ms: null, finish_reason: "other", provider_request_id: null });
  });

  it("charges nothing for sentiment classification", async () => {
    const { client, calls } = mockClient({});
    await recordGeneration(
      { workspaceId: WORKSPACE_ID, userId: null },
      { kind: "sentiment", provider: "p", model: "m", promptVersion: "sentiment.v1", input: {}, status: "succeeded" },
      client,
    );
    expect(calls.insert[0]).toMatchObject({ credits_used: 0 });
  });

  it("creates the admin client itself when none is passed", async () => {
    const { client } = mockClient({});
    createAdminClientMock.mockReturnValue(client);
    await recordGeneration(
      { workspaceId: WORKSPACE_ID, userId: USER_ID },
      { kind: "ideas", provider: "p", model: "m", promptVersion: "ideas.v1", input: {}, status: "succeeded" },
    );
    expect(createAdminClientMock).toHaveBeenCalledTimes(1);
  });

  it("throws when the insert fails", async () => {
    const { client } = mockClient({ insert: { data: null, error: { code: "23503", message: "fk" } } });
    await expect(
      recordGeneration(
        { workspaceId: WORKSPACE_ID, userId: USER_ID },
        { kind: "ideas", provider: "p", model: "m", promptVersion: "ideas.v1", input: {}, status: "succeeded" },
        client,
      ),
    ).rejects.toThrow("The AI generation could not be recorded.");
  });

  it("turns a feature result into a row", async () => {
    const result = await generateCaptions(
      { topic: "Bread", tone: "friendly", platform: "instagram", count: 2 },
      { provider: createFakeProvider() },
    );
    expect(generationRecordFromResult(result)).toEqual({
      kind: "caption",
      provider: "fake",
      model: "fake-default",
      promptVersion: "caption.v1",
      input: { topic: "Bread", tone: "friendly", platform: "instagram", length: "medium", count: 2 },
      output: { captions: result.data.captions },
      usage: result.usage,
      creditsUsed: 1,
      status: "succeeded",
      latencyMs: result.latencyMs,
      finishReason: "stop",
      providerRequestId: null,
      repaired: false,
    });
  });
});

describe("generationRecordFromError", () => {
  const context = { kind: "caption", promptVersion: "caption.v1", provider: "anthropic", model: "m" } as const;

  it("marks guardrail and refusal errors as blocked", () => {
    for (const code of ["refused", "output_rejected", "input_rejected"] as const) {
      const error = new AIError(code, "Blocked.", { usage: { inputTokens: 5, outputTokens: 1 } });
      error.context = context;
      expect(generationRecordFromError(error, { topic: "x" })).toMatchObject({
        status: "blocked",
        creditsUsed: 0,
        output: null,
        usage: { inputTokens: 5, outputTokens: 1 },
        errorMessage: `${code}: Blocked.`,
        promptVersion: "caption.v1",
      });
    }
  });

  it("marks technical errors as failed", () => {
    const error = new AIError("timeout", "Too slow.");
    error.context = context;
    expect(generationRecordFromError(error, {})?.status).toBe("failed");
  });

  it("keeps the provider's request ID of a failed call", () => {
    const error = new AIError("truncated", "Cut off.", { requestId: "req_failed" });
    error.context = context;
    expect(generationRecordFromError(error, {})).toMatchObject({ providerRequestId: "req_failed" });
    const unknown = new AIError("timeout", "Too slow.");
    unknown.context = context;
    expect(generationRecordFromError(unknown, {})).toMatchObject({ providerRequestId: null });
  });

  it("returns null when the provider was never reached", () => {
    expect(generationRecordFromError(new AIError("not_configured", "Off."), {})).toBeNull();
  });
});

describe("credits", () => {
  const now = new Date("2026-03-17T23:30:00.000Z");

  it("uses the first day of the current UTC month as the period", () => {
    expect(currentUsagePeriodStart(now)).toBe("2026-03-01");
    expect(currentUsagePeriodStart(new Date("2026-12-31T23:59:59.999Z"))).toBe("2026-12-01");
  });

  it("reads plan limits and fails closed", () => {
    expect(parsePlanCreditLimits({ ai_credits_per_month: 500, max_members: 10 })).toEqual({ aiCreditsPerMonth: 500 });
    expect(parsePlanCreditLimits({})).toEqual({ aiCreditsPerMonth: 0 });
    expect(parsePlanCreditLimits({ ai_credits_per_month: "lots" })).toEqual({ aiCreditsPerMonth: 0 });
    expect(parsePlanCreditLimits(null)).toEqual({ aiCreditsPerMonth: 0 });
  });

  it("filters the counter by workspace, metric and period", async () => {
    const { client, calls } = mockClient({ counter: { data: { value: 7 }, error: null } });
    const check = await checkCredits(WORKSPACE_ID, { aiCreditsPerMonth: 20 }, { client, now });
    expect(check).toEqual({ allowed: true, used: 7, limit: 20, remaining: 13, periodStart: "2026-03-01" });
    expect(calls.from).toEqual(["usage_counters"]);
    expect(calls.select).toEqual(["value"]);
    expect(calls.eq).toEqual([
      ["workspace_id", WORKSPACE_ID],
      ["metric", "ai_credits"],
      ["period_start", "2026-03-01"],
    ]);
  });

  it("allows the last credit and refuses the one after it", async () => {
    const at = (value: number) => mockClient({ counter: { data: { value }, error: null } }).client;
    expect((await checkCredits(WORKSPACE_ID, { aiCreditsPerMonth: 20 }, { client: at(19), now })).allowed).toBe(true);
    const full = await checkCredits(WORKSPACE_ID, { aiCreditsPerMonth: 20 }, { client: at(20), now });
    expect(full).toMatchObject({ allowed: false, remaining: 0 });
    expect((await checkCredits(WORKSPACE_ID, { aiCreditsPerMonth: 20 }, { client: at(19), now, cost: 2 })).allowed).toBe(false);
  });

  it("treats a missing counter as zero used, and a zero limit as no credits", async () => {
    const { client } = mockClient({});
    expect(await checkCredits(WORKSPACE_ID, { aiCreditsPerMonth: 5 }, { client, now })).toMatchObject({ allowed: true, used: 0 });
    expect(await checkCredits(WORKSPACE_ID, { aiCreditsPerMonth: 0 }, { client, now })).toMatchObject({ allowed: false });
  });

  it("supports unlimited plans", async () => {
    const { client } = mockClient({ counter: { data: { value: 99_999 }, error: null } });
    expect(await checkCredits(WORKSPACE_ID, { aiCreditsPerMonth: null }, { client, now })).toMatchObject({
      allowed: true,
      limit: null,
      remaining: null,
    });
  });

  it("throws when the counter cannot be read", async () => {
    const { client } = mockClient({ counter: { data: null, error: { code: "PGRST000", message: "down" } } });
    await expect(checkCredits(WORKSPACE_ID, { aiCreditsPerMonth: 5 }, { client, now })).rejects.toThrow(
      "AI credit usage could not be read.",
    );
  });

  describe("tryConsumeCredits", () => {
    const answer = (data: unknown) => mockClient({ rpc: { data, error: null } });

    it("checks and consumes in one database call for the trusted workspace", async () => {
      const { client, calls } = answer({ allowed: true, used: 8, limit: 20, remaining: 12 });
      const result = await tryConsumeCredits(WORKSPACE_ID, { aiCreditsPerMonth: 20 }, { client, now });

      expect(result).toEqual({ allowed: true, used: 8, limit: 20, remaining: 12, periodStart: "2026-03-01" });
      expect(calls.rpc).toEqual([["consume_ai_credits", { p_workspace_id: WORKSPACE_ID, p_amount: 1, p_limit: 20 }]]);
      // No separate read of the counter: the check is the function's.
      expect(calls.from).toEqual([]);
    });

    it("passes the cost of the call", async () => {
      const { client, calls } = answer({ allowed: true, used: 3, limit: 20, remaining: 17 });
      await tryConsumeCredits(WORKSPACE_ID, { aiCreditsPerMonth: 20 }, { client, cost: 3 });
      expect(calls.rpc[0]?.[1]).toMatchObject({ p_amount: 3 });
    });

    it("reports a refusal without throwing", async () => {
      const { client } = answer({ allowed: false, used: 20, limit: 20, remaining: 0 });
      expect(await tryConsumeCredits(WORKSPACE_ID, { aiCreditsPerMonth: 20 }, { client, now })).toEqual({
        allowed: false,
        used: 20,
        limit: 20,
        remaining: 0,
        periodStart: "2026-03-01",
      });
    });

    it("sends no limit for an unlimited plan", async () => {
      const { client, calls } = answer({ allowed: true, used: 100_000, limit: null, remaining: null });
      const result = await tryConsumeCredits(WORKSPACE_ID, { aiCreditsPerMonth: null }, { client, now });

      expect(result).toMatchObject({ allowed: true, limit: null, remaining: null });
      expect(calls.rpc[0]?.[1]).toEqual({ p_workspace_id: WORKSPACE_ID, p_amount: 1 });
    });

    it("sends a zero limit as zero, not as unlimited", async () => {
      const { client, calls } = answer({ allowed: false, used: 0, limit: 0, remaining: 0 });
      expect((await tryConsumeCredits(WORKSPACE_ID, { aiCreditsPerMonth: 0 }, { client })).allowed).toBe(false);
      expect(calls.rpc[0]?.[1]).toMatchObject({ p_limit: 0 });
    });

    it("rejects a negative or fractional cost before calling the database", async () => {
      const { client, calls } = answer({ allowed: true, used: 0, limit: 5, remaining: 5 });
      await expect(tryConsumeCredits(WORKSPACE_ID, { aiCreditsPerMonth: 5 }, { client, cost: -1 })).rejects.toBeInstanceOf(AIError);
      await expect(tryConsumeCredits(WORKSPACE_ID, { aiCreditsPerMonth: 5 }, { client, cost: 1.5 })).rejects.toBeInstanceOf(AIError);
      expect(calls.rpc).toHaveLength(0);
    });

    it("fails closed when the database refuses or answers with something else", async () => {
      const refused = mockClient({ rpc: { data: null, error: { code: "42501", message: "denied" } } }).client;
      await expect(tryConsumeCredits(WORKSPACE_ID, { aiCreditsPerMonth: 5 }, { client: refused })).rejects.toThrow(
        "AI credit usage could not be updated.",
      );
      for (const data of [null, 7, { allowed: "yes", used: 1, limit: 5, remaining: 4 }, { allowed: true, used: -1, limit: 5, remaining: 4 }]) {
        await expect(tryConsumeCredits(WORKSPACE_ID, { aiCreditsPerMonth: 5 }, { client: answer(data).client })).rejects.toThrow(
          "AI credit usage could not be updated.",
        );
      }
    });

    it("creates the admin client itself when none is passed", async () => {
      createAdminClientMock.mockReturnValue(answer({ allowed: true, used: 1, limit: 5, remaining: 4 }).client);
      await tryConsumeCredits(WORKSPACE_ID, { aiCreditsPerMonth: 5 });
      expect(createAdminClientMock).toHaveBeenCalledTimes(1);
    });
  });

  it("consumes credits through the increment_usage RPC", async () => {
    const { client, calls } = mockClient({ rpc: { data: 8, error: null } });
    expect(await consumeCredits(WORKSPACE_ID, 1, client)).toBe(8);
    expect(calls.rpc).toEqual([
      ["increment_usage", { p_workspace_id: WORKSPACE_ID, p_metric: "ai_credits", p_amount: 1 }],
    ]);
  });

  it("refunds with a negative amount", async () => {
    const { client, calls } = mockClient({ rpc: { data: 6, error: null } });
    expect(await refundCredits(WORKSPACE_ID, 2, client)).toBe(6);
    expect(calls.rpc[0]?.[1]).toMatchObject({ p_amount: -2 });
  });

  it("rejects negative and fractional amounts before calling the database", async () => {
    const { client, calls } = mockClient({});
    await expect(consumeCredits(WORKSPACE_ID, -1, client)).rejects.toBeInstanceOf(AIError);
    await expect(refundCredits(WORKSPACE_ID, 0.5, client)).rejects.toBeInstanceOf(AIError);
    expect(calls.rpc).toHaveLength(0);
  });

  it("throws when the RPC fails", async () => {
    const { client } = mockClient({ rpc: { data: null, error: { code: "42501", message: "denied" } } });
    await expect(consumeCredits(WORKSPACE_ID, 1, client)).rejects.toThrow("AI credit usage could not be updated.");
  });
});
