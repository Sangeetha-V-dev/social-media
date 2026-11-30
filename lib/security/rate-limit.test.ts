import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  createAdminClient: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/logger", () => ({
  logger: { warn: mocks.warn, error: mocks.error, info: vi.fn(), debug: vi.fn() },
}));

import { RATE_LIMITS } from "@/config/limits";

import { rateLimit, secondsUntilWindowEnds } from "./rate-limit";

const WORKSPACE_ID = "aaaaaaaa-0000-4000-8000-000000000001";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createAdminClient.mockReturnValue({ rpc: mocks.rpc });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("secondsUntilWindowEnds", () => {
  it("returns the time left in the fixed, epoch-aligned window", () => {
    expect(secondsUntilWindowEnds(60, 0)).toBe(60);
    expect(secondsUntilWindowEnds(60, 59_999)).toBe(1);
    expect(secondsUntilWindowEnds(60, 60_000)).toBe(60);
    expect(secondsUntilWindowEnds(3600, 3_600_000 + 600_000)).toBe(3000);
  });
});

describe("rateLimit", () => {
  it("calls check_rate_limit with the configured rule and the scoped key", async () => {
    mocks.rpc.mockResolvedValue({ data: true, error: null });

    await expect(rateLimit("teamInvitation", WORKSPACE_ID)).resolves.toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
    expect(mocks.rpc).toHaveBeenCalledWith("check_rate_limit", {
      p_key: `teamInvitation:workspace:${WORKSPACE_ID}`,
      p_max: RATE_LIMITS.teamInvitation.max,
      p_window_seconds: RATE_LIMITS.teamInvitation.windowSeconds,
    });
  });

  it("refuses with the seconds left in the window when the limit is exceeded", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T10:20:00.000Z"));
    mocks.rpc.mockResolvedValue({ data: false, error: null });

    await expect(rateLimit("teamInvitation", WORKSPACE_ID)).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 40 * 60,
    });
    expect(mocks.warn).toHaveBeenCalled();
  });

  it("keeps the retry time inside the window for per-minute rules", async () => {
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    const result = await rateLimit("postWrite", "a0000000-0000-4000-8000-000000000001");
    expect(result.allowed).toBe(false);
    expect(result.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(result.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("fails open and logs when the database returns an error", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "denied" } });
    await expect(rateLimit("teamInvitation", WORKSPACE_ID)).resolves.toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
    expect(mocks.error).toHaveBeenCalled();
  });

  it("fails open and logs when the admin client cannot be created", async () => {
    mocks.createAdminClient.mockImplementation(() => {
      throw new Error("Missing environment variable SUPABASE_SECRET_KEY");
    });
    await expect(rateLimit("teamInvitation", WORKSPACE_ID)).resolves.toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
    expect(mocks.error).toHaveBeenCalled();
  });
});
