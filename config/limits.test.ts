import { describe, expect, it } from "vitest";

import {
  PAGINATION,
  PASSWORD_MIN_LENGTH,
  PUBLISH_DEFAULTS,
  RATE_LIMITS,
  SCHEDULING_LIMITS,
  rateLimitKey,
} from "./limits";

describe("rate limits (docs/SECURITY_ARCHITECTURE.md section 10)", () => {
  it.each([
    ["aiGeneration", 20, 60, "user"],
    ["postWrite", 60, 60, "user"],
    ["oauthConnectStart", 10, 3600, "user"],
    ["teamInvitation", 20, 3600, "workspace"],
    ["teamInvitationByUser", 30, 3600, "user"],
    ["invitationAccept", 10, 600, "user"],
    ["workspaceCreate", 5, 3600, "user"],
    ["passwordChange", 5, 900, "user"],
    ["accountSelection", 20, 3600, "user"],
    ["engagementReply", 30, 60, "user"],
    ["engagementTriage", 120, 60, "user"],
    ["automationWrite", 30, 60, "user"],
    ["predictDraft", 30, 60, "user"],
    ["dataExport", 5, 3600, "user"],
  ] as const)("%s: %d per %d seconds per %s", (name, max, windowSeconds, scope) => {
    expect(RATE_LIMITS[name]).toEqual({ max, windowSeconds, scope });
  });

  it("has exactly the fourteen documented limits", () => {
    expect(Object.keys(RATE_LIMITS)).toHaveLength(14);
  });

  it("builds counter keys", () => {
    expect(rateLimitKey("postWrite", "user-1")).toBe("postWrite:user:user-1");
    expect(rateLimitKey("teamInvitation", "ws-1")).toBe("teamInvitation:workspace:ws-1");
    expect(rateLimitKey("teamInvitationByUser", "user-1")).toBe("teamInvitationByUser:user:user-1");
    expect(rateLimitKey("predictDraft", "user-1")).toBe("predictDraft:user:user-1");
  });
});

describe("worker and paging defaults", () => {
  it("matches docs/PROJECT_ARCHITECTURE.md section 6.4", () => {
    expect(PUBLISH_DEFAULTS).toEqual({
      batchSize: 10,
      timeBudgetSeconds: 240,
      maxDurationSeconds: 300,
      lockSeconds: 360,
      concurrency: 3,
      maxAttempts: 5,
    });
    expect(SCHEDULING_LIMITS).toEqual({ minLeadTimeSeconds: 120, missedWindowSeconds: 86_400 });
  });

  it("keeps the time budget below the function limit and the lock above it", () => {
    expect(PUBLISH_DEFAULTS.timeBudgetSeconds).toBeLessThan(PUBLISH_DEFAULTS.maxDurationSeconds);
    expect(PUBLISH_DEFAULTS.lockSeconds).toBeGreaterThan(PUBLISH_DEFAULTS.maxDurationSeconds);
  });

  it("pagination and password", () => {
    expect(PAGINATION).toEqual({ defaultLimit: 25, maxLimit: 100 });
    expect(PASSWORD_MIN_LENGTH).toBe(10);
  });
});
