// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  verifyCronRequest: vi.fn(),
  runRefreshTokens: vi.fn(),
  rpc: vi.fn(),
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn(),
  },
}));

vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/security/cron-auth", () => ({ verifyCronRequest: mocks.verifyCronRequest }));
vi.mock("@/features/accounts/worker", () => ({ runRefreshTokens: mocks.runRefreshTokens }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { GET, maxDuration, POST } from "./route";

function request(method: "GET" | "POST") {
  return new Request("https://app.example/api/cron/refresh-tokens", { method });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.logger.child.mockReturnValue(mocks.logger);
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  mocks.runRefreshTokens.mockResolvedValue({ checked: 0 });
});

describe("/api/cron/refresh-tokens", () => {
  it("allows the job five minutes", () => {
    expect(maxDuration).toBe(300);
  });

  it.each([
    ["POST", POST],
    ["GET", GET],
  ] as const)("answers 401 to %s without the cron secret and runs nothing", async (method, handler) => {
    mocks.verifyCronRequest.mockReturnValue(false);
    const response = handler(request(method));
    expect(response.status).toBe(401);
    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.runRefreshTokens).not.toHaveBeenCalled();
  });

  it.each([
    ["POST", POST],
    ["GET", GET],
  ] as const)("answers 202 to %s at once and runs the refresh job afterwards", async (method, handler) => {
    mocks.verifyCronRequest.mockReturnValue(true);
    const response = handler(request(method));

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ accepted: true, runId: expect.any(String) });
    // Nothing has run yet: the work is handed to after().
    expect(mocks.runRefreshTokens).not.toHaveBeenCalled();

    const scheduled = mocks.after.mock.calls[0]?.[0] as () => Promise<void>;
    await scheduled();
    expect(mocks.rpc).toHaveBeenCalledWith("start_job_run", expect.objectContaining({ p_job_name: "refresh-tokens" }));
    expect(mocks.runRefreshTokens).toHaveBeenCalledTimes(1);
    expect(mocks.runRefreshTokens.mock.calls[0]?.[0]).toMatchObject({ runId: expect.any(String) });
    // The job gets the cron context only; test-only dependencies are never passed by the route.
    expect(mocks.runRefreshTokens.mock.calls[0]).toHaveLength(1);
  });
});
