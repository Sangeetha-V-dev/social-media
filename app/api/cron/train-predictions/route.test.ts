import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET, maxDuration, POST } from "./route";

const mocks = vi.hoisted(() => ({ handleCronRequest: vi.fn(), runTrainPredictions: vi.fn() }));

vi.mock("@/lib/cron/run-job", () => ({ handleCronRequest: mocks.handleCronRequest }));
vi.mock("@/features/predictions/worker", () => ({ runTrainPredictions: mocks.runTrainPredictions }));

beforeEach(() => {
  mocks.handleCronRequest.mockReset();
  mocks.runTrainPredictions.mockReset();
});

describe("/api/cron/train-predictions", () => {
  it("allows the full five minutes", () => {
    expect(maxDuration).toBe(300);
  });

  it.each([
    ["POST", POST],
    ["GET", GET],
  ])("%s goes through handleCronRequest, which checks the secret before any work", async (_method, handler) => {
    const refused = Response.json({ error: "unauthorized" }, { status: 401 });
    mocks.handleCronRequest.mockReturnValue(refused);
    const request = new Request("http://localhost:3000/api/cron/train-predictions", { method: "POST" });

    const response = handler(request);

    expect(response).toBe(refused);
    expect(mocks.handleCronRequest).toHaveBeenCalledWith(request, "train-predictions", expect.any(Function));
    expect(mocks.runTrainPredictions).not.toHaveBeenCalled();

    const job = mocks.handleCronRequest.mock.calls[0]?.[2] as (ctx: unknown) => unknown;
    const ctx = { runId: "run-1", elapsedMs: () => 0 };
    await job(ctx);
    expect(mocks.runTrainPredictions).toHaveBeenCalledWith(ctx);
  });
});
