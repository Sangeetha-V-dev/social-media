// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { fakeContext, fakeSupabase, TEST_IDS, type FakeResult } from "@/features/workspaces/test-support";

import { assertWithinLimit, currentUsagePeriod, getLimitUsage, planLimitFor } from "./limits";

const FREE_LIMITS = {
  max_social_accounts: 3,
  max_members: 2,
  max_scheduled_posts_per_month: 30,
  ai_credits_per_month: 20,
  storage_mb: 500,
  max_automations: 1,
};

const plan = (limits: unknown = FREE_LIMITS): FakeResult => ({ data: { name: "Free", limits } });

function setup(tables: Record<string, FakeResult | FakeResult[]>) {
  const supabase = fakeSupabase(tables);
  return { supabase, ctx: fakeContext("admin", supabase.client) };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("planLimitFor", () => {
  it("reads each metric from its plan key", () => {
    expect(planLimitFor(FREE_LIMITS, "members")).toBe(2);
    expect(planLimitFor(FREE_LIMITS, "social_accounts")).toBe(3);
    expect(planLimitFor(FREE_LIMITS, "automations")).toBe(1);
    expect(planLimitFor(FREE_LIMITS, "scheduled_posts")).toBe(30);
    expect(planLimitFor(FREE_LIMITS, "ai_credits")).toBe(20);
    expect(planLimitFor(FREE_LIMITS, "storage_bytes")).toBe(500 * 1024 * 1024);
  });

  it("treats a missing or null limit as no limit", () => {
    expect(planLimitFor({}, "members")).toBeNull();
    expect(planLimitFor({ max_members: null, storage_mb: null }, "members")).toBeNull();
    expect(planLimitFor({ storage_mb: null }, "storage_bytes")).toBeNull();
  });
});

describe("currentUsagePeriod", () => {
  it("is the first day of the UTC month", () => {
    expect(currentUsagePeriod(new Date("2026-03-31T23:59:59.000Z"))).toBe("2026-03-01");
    expect(currentUsagePeriod(new Date("2026-12-01T00:00:00.000Z"))).toBe("2026-12-01");
  });
});

describe("assertWithinLimit", () => {
  it("counts members plus pending invitations of this workspace", async () => {
    const { ctx, supabase } = setup({
      subscription_plans: plan(),
      workspace_members: { count: 1 },
      workspace_invitations: { count: 0 },
    });

    const result = await assertWithinLimit(ctx, "members");

    expect(result).toEqual({ ok: true, metric: "members", limit: 2, used: 1, planName: "Free" });
    expect(supabase.queriesFor("subscription_plans")[0]?.has("eq", "id", TEST_IDS.plan)).toBe(true);
    expect(supabase.queriesFor("workspace_members")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    const invitations = supabase.queriesFor("workspace_invitations")[0];
    expect(invitations?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(invitations?.has("eq", "status", "pending")).toBe(true);
  });

  it("returns LIMIT_REACHED when a pending invitation holds the last seat", async () => {
    const { ctx } = setup({
      subscription_plans: plan(),
      workspace_members: { count: 1 },
      workspace_invitations: { count: 1 },
    });

    const result = await assertWithinLimit(ctx, "members");

    expect(result).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    if (!result.ok) {
      expect(result.error.message).toContain("Free plan");
      expect(result.error.message).toContain("2 members");
    }
  });

  it("allows everything when the plan sets no limit", async () => {
    const { ctx } = setup({
      subscription_plans: plan({ max_members: null }),
      workspace_members: { count: 5000 },
      workspace_invitations: { count: 10 },
    });
    expect(await assertWithinLimit(ctx, "members")).toMatchObject({ ok: true, limit: null });
  });

  it("reads monthly usage from the counter of the current month", async () => {
    const { ctx, supabase } = setup({
      subscription_plans: plan(),
      usage_counters: { data: { value: 29 } },
    });

    expect(await assertWithinLimit(ctx, "scheduled_posts")).toMatchObject({ ok: true, used: 29 });
    expect(await assertWithinLimit(ctx, "scheduled_posts", 2)).toMatchObject({
      ok: false,
      error: { code: "LIMIT_REACHED" },
    });

    const query = supabase.queriesFor("usage_counters")[0];
    expect(query?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(query?.has("eq", "metric", "scheduled_posts")).toBe(true);
    expect(query?.has("eq", "period_start", currentUsagePeriod())).toBe(true);
  });

  it("treats a missing counter row as zero", async () => {
    const { ctx } = setup({ subscription_plans: plan(), usage_counters: { data: null } });
    expect(await assertWithinLimit(ctx, "ai_credits")).toMatchObject({ ok: true, used: 0, limit: 20 });
  });

  it("compares storage in bytes against the fixed period", async () => {
    const { ctx, supabase } = setup({
      subscription_plans: plan(),
      usage_counters: { data: { value: 500 * 1024 * 1024 - 10 } },
    });

    expect(await assertWithinLimit(ctx, "storage_bytes", 10)).toMatchObject({ ok: true });
    expect(await assertWithinLimit(ctx, "storage_bytes", 11)).toMatchObject({
      ok: false,
      error: { code: "LIMIT_REACHED" },
    });
    expect(supabase.queriesFor("usage_counters")[0]?.has("eq", "period_start", "1970-01-01")).toBe(true);
  });

  it("does not count disconnected social accounts", async () => {
    const { ctx, supabase } = setup({ subscription_plans: plan(), social_accounts: { count: 3 } });

    expect(await assertWithinLimit(ctx, "social_accounts")).toMatchObject({
      ok: false,
      error: { code: "LIMIT_REACHED" },
    });
    expect(supabase.queriesFor("social_accounts")[0]?.has("neq", "status", "disconnected")).toBe(true);
  });

  it("counts automations", async () => {
    const { ctx } = setup({ subscription_plans: plan(), automation_workflows: { count: 0 } });
    expect(await assertWithinLimit(ctx, "automations")).toMatchObject({ ok: true, limit: 1, used: 0 });
  });

  it("fails closed when the plan cannot be read", async () => {
    const { ctx } = setup({ subscription_plans: { error: { message: "timeout", code: "57014" } } });

    const result = await assertWithinLimit(ctx, "members");

    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    if (!result.ok) expect(result.error.message).not.toContain("timeout");
    expect(mocks.logger.error).toHaveBeenCalled();
  });

  it("fails closed when the plan row is not visible or has a broken shape", async () => {
    const hidden = setup({ subscription_plans: { data: null } });
    expect(await assertWithinLimit(hidden.ctx, "members")).toMatchObject({
      ok: false,
      error: { code: "INTERNAL" },
    });

    const broken = setup({ subscription_plans: plan({ max_members: "many" }) });
    expect(await assertWithinLimit(broken.ctx, "members")).toMatchObject({
      ok: false,
      error: { code: "INTERNAL" },
    });
  });

  it("fails closed when usage cannot be read", async () => {
    const { ctx } = setup({
      subscription_plans: plan(),
      workspace_members: { error: { message: "boom" } },
      workspace_invitations: { count: 0 },
    });
    expect(await assertWithinLimit(ctx, "members")).toMatchObject({
      ok: false,
      error: { code: "INTERNAL" },
    });
  });
});

describe("getLimitUsage", () => {
  it("returns the numbers for a usage display, or null when they cannot be read", async () => {
    const ok = setup({
      subscription_plans: plan(),
      workspace_members: { count: 2 },
      workspace_invitations: { count: 0 },
    });
    expect(await getLimitUsage(ok.ctx, "members")).toEqual({
      metric: "members",
      limit: 2,
      used: 2,
      planName: "Free",
    });

    const failed = setup({ subscription_plans: { error: { message: "x" } } });
    expect(await getLimitUsage(failed.ctx, "members")).toBeNull();
  });
});
