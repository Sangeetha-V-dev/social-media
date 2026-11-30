// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  verifyCronRequest: vi.fn(),
  runPublishDuePosts: vi.fn(),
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
vi.mock("@/features/scheduler/worker", () => ({ runPublishDuePosts: mocks.runPublishDuePosts }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { GET, maxDuration, POST } from "./route";

function request(method: "GET" | "POST") {
  return new Request("https://app.example/api/cron/publish", { method });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.logger.child.mockReturnValue(mocks.logger);
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  mocks.runPublishDuePosts.mockResolvedValue({ claimed: 0 });
});

describe("/api/cron/publish", () => {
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
    expect(mocks.runPublishDuePosts).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["POST", POST],
    ["GET", GET],
  ] as const)("answers 202 to %s at once and publishes afterwards", async (method, handler) => {
    mocks.verifyCronRequest.mockReturnValue(true);
    const response = handler(request(method));

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ accepted: true, runId: expect.any(String) });
    // Nothing has run yet: the work is handed to after().
    expect(mocks.runPublishDuePosts).not.toHaveBeenCalled();

    const scheduled = mocks.after.mock.calls[0]?.[0] as () => Promise<void>;
    await scheduled();
    expect(mocks.rpc).toHaveBeenCalledWith("start_job_run", expect.objectContaining({ p_job_name: "publish-due-posts" }));
    expect(mocks.runPublishDuePosts).toHaveBeenCalledTimes(1);
    expect(mocks.runPublishDuePosts.mock.calls[0]?.[0]).toMatchObject({ runId: expect.any(String), elapsedMs: expect.any(Function) });
    // The cron context only: the route never passes a trigger or test dependencies.
    expect(mocks.runPublishDuePosts.mock.calls[0]).toHaveLength(1);
    expect(mocks.rpc).toHaveBeenCalledWith("finish_job_run", expect.objectContaining({ p_status: "succeeded" }));
  });

  it("records a failed run when the publisher throws, without failing the request", async () => {
    mocks.verifyCronRequest.mockReturnValue(true);
    mocks.runPublishDuePosts.mockRejectedValue(new Error("database unavailable"));
    expect(POST(request("POST")).status).toBe(202);
    const scheduled = mocks.after.mock.calls[0]?.[0] as () => Promise<void>;
    await expect(scheduled()).resolves.toBeUndefined();
    expect(mocks.rpc).toHaveBeenCalledWith("finish_job_run", expect.objectContaining({ p_status: "failed" }));
  });
});
