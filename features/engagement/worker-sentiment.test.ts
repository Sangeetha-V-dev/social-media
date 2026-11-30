import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EngagementDb } from "./ingest";
import { FakeEngagementDb } from "./testing/fake-db";
import { runSyncEngagement } from "./worker";

vi.mock("@/lib/logger", () => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => logger };
  return { logger };
});
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    throw new Error("The admin client must be injected in tests.");
  },
}));

/** The injected sentiment step of the `sync-engagement` job (`deps.runSentiment`). */
describe("runSyncEngagement: sentiment step", () => {
  let db: FakeEngagementDb;
  const cron = (elapsedMs = 0) => ({ runId: "run-1", elapsedMs: () => elapsedMs });
  const deps = () => ({
    admin: db as unknown as EngagementDb,
    // An adapter lookup is given, so the run does not depend on which platforms are enabled.
    getAdapter: () => ({ platform: "youtube" }) as never,
    timeBudgetMs: 60_000,
  });

  beforeEach(() => {
    db = new FakeEngagementDb();
  });

  it("does not run a sentiment step unless one is injected", async () => {
    const stats = await runSyncEngagement(cron(), deps());

    expect(stats).toMatchObject({ accounts: 0, stoppedEarly: false });
    expect(stats).not.toHaveProperty("sentimentClassified");
  });

  it("runs it after the sync with what is left of the time budget and adds its counters", async () => {
    const runSentiment = vi.fn(async () => ({ sentimentClassified: 7, sentimentSkipped: false }));

    const stats = await runSyncEngagement(cron(45_000), { ...deps(), runSentiment });

    expect(runSentiment).toHaveBeenCalledTimes(1);
    expect(runSentiment).toHaveBeenCalledWith({ remainingMs: 15_000 });
    expect(stats).toMatchObject({ accounts: 0, sentimentClassified: 7, sentimentSkipped: false });
  });

  it("never reports a negative budget", async () => {
    const runSentiment = vi.fn(async () => ({}));

    await runSyncEngagement(cron(90_000), { ...deps(), runSentiment });

    expect(runSentiment).toHaveBeenCalledWith({ remainingMs: 0 });
  });

  it("keeps the sync result when the sentiment step fails", async () => {
    const runSentiment = vi.fn(async () => {
      throw new Error("provider down");
    });

    const stats = await runSyncEngagement(cron(), { ...deps(), runSentiment });

    expect(stats).toMatchObject({ accounts: 0, accountsFailed: 0 });
  });
});
