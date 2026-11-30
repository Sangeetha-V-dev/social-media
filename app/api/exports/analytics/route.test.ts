import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AnalyticsOverviewDto } from "@/features/analytics/types";
import type { Role } from "@/lib/dal/permissions";

import { GET } from "./route";

const WORKSPACE_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const USER_ID = "a0000000-0000-4000-8000-000000000003";
const ACCOUNT_ID = "aaaaaaaa-0000-4000-8000-0000000000a1";

const mocks = vi.hoisted(() => ({
  lookupWorkspace: vi.fn(),
  getAnalyticsOverview: vi.fn(),
  rateLimit: vi.fn(),
  logActivity: vi.fn(),
}));

vi.mock("@/lib/dal/workspace", () => ({ lookupWorkspace: mocks.lookupWorkspace }));
vi.mock("@/features/analytics/queries", () => ({ getAnalyticsOverview: mocks.getAnalyticsOverview }));
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const QUERY = "workspace=acme&from=2026-11-01&to=2026-11-02&format=csv";

function request(query: string = QUERY): Request {
  return new Request(`http://localhost:3000/api/exports/analytics?${query}`);
}

function member(role: Role) {
  mocks.lookupWorkspace.mockResolvedValue({
    status: "ok",
    ctx: { user: { id: USER_ID }, workspace: { id: WORKSPACE_ID, slug: "acme" }, role },
  });
}

const OVERVIEW: AnalyticsOverviewDto = {
  range: { from: "2026-11-01", to: "2026-11-02" },
  accountIds: [],
  points: [
    {
      date: "2026-11-01",
      accountsReporting: 2,
      metrics: {
        impressions: null,
        views: 1200,
        reach: 800,
        likes: 40,
        comments_count: 6,
        shares: null,
        saves: null,
        clicks: 0,
        followers: 5000,
      },
      engagementRate: 0.03833,
    },
  ],
};

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.logActivity.mockResolvedValue(true);
  mocks.getAnalyticsOverview.mockResolvedValue(OVERVIEW);
});

describe("GET /api/exports/analytics", () => {
  it("answers 401 without a session", async () => {
    mocks.lookupWorkspace.mockResolvedValue({ status: "unauthenticated" });

    const response = await GET(request());

    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.getAnalyticsOverview).not.toHaveBeenCalled();
    expect(mocks.rateLimit).not.toHaveBeenCalled();
  });

  it("answers 401, not 400, to a signed-out caller with a bad query", async () => {
    mocks.lookupWorkspace.mockResolvedValue({ status: "unauthenticated" });

    const response = await GET(request("workspace=acme&from=nonsense"));

    expect(response.status).toBe(401);
  });

  it("answers 404 for a workspace the caller is not a member of", async () => {
    mocks.lookupWorkspace.mockResolvedValue({ status: "not_found" });

    const response = await GET(request("workspace=globex&from=2026-11-01&to=2026-11-02"));

    expect(response.status).toBe(404);
    expect(mocks.lookupWorkspace).toHaveBeenCalledWith("globex");
    expect(mocks.getAnalyticsOverview).not.toHaveBeenCalled();
  });

  it.each(["viewer", "contributor"] as const)("answers 403 for a %s and exports nothing", async (role) => {
    member(role);

    const response = await GET(request());

    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("2026-11-01,");
    expect(mocks.getAnalyticsOverview).not.toHaveBeenCalled();
    expect(mocks.rateLimit).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it.each([
    ["a missing date", "workspace=acme&from=2026-11-01"],
    ["a reversed range", "workspace=acme&from=2026-11-02&to=2026-11-01"],
    ["a range that is too long", "workspace=acme&from=2020-01-01&to=2026-11-01"],
    ["a bad account id", "workspace=acme&from=2026-11-01&to=2026-11-02&accounts=1%20or%201=1"],
    ["another format", "workspace=acme&from=2026-11-01&to=2026-11-02&format=xlsx"],
  ])("answers 400 for %s", async (_label, query) => {
    member("editor");

    const response = await GET(request(query));

    expect(response.status).toBe(400);
    expect(mocks.getAnalyticsOverview).not.toHaveBeenCalled();
    expect(mocks.rateLimit).not.toHaveBeenCalled();
  });

  it("answers 429 with Retry-After when the user is over the export limit", async () => {
    member("editor");
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 1800 });

    const response = await GET(request());

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("1800");
    expect(mocks.rateLimit).toHaveBeenCalledWith("dataExport", USER_ID);
    expect(mocks.getAnalyticsOverview).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it.each(["owner", "admin", "editor"] as const)("sends a CSV attachment to a %s and writes the audit log", async (role) => {
    member(role);

    const response = await GET(request(`${QUERY}&accounts=${ACCOUNT_ID}`));

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toBe(
      'attachment; filename="analytics-acme-2026-11-01_2026-11-02.csv"',
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");

    // A metric nobody reported is an empty cell; a reported 0 stays 0.
    expect(await response.text()).toBe(
      "date,accounts_reporting,impressions,views,reach,likes,comments_count,shares,saves,clicks,followers,avg_engagement_rate\r\n" +
        "2026-11-01,2,,1200,800,40,6,,,0,5000,0.03833\r\n",
    );

    expect(mocks.getAnalyticsOverview).toHaveBeenCalledWith("acme", { from: "2026-11-01", to: "2026-11-02" }, [ACCOUNT_ID]);
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.objectContaining({ workspace: expect.objectContaining({ id: WORKSPACE_ID }) }),
      "analytics.exported",
      { type: "analytics_export" },
      { from: "2026-11-01", to: "2026-11-02", account_count: 1, format: "csv", rows: 1 },
    );
  });

  it("answers 500 without details and writes no audit entry when the read fails", async () => {
    member("editor");
    mocks.getAnalyticsOverview.mockRejectedValue(new Error("relation analytics_snapshots is on fire"));

    const response = await GET(request());

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("on fire");
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});
