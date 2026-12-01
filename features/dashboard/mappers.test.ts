import { describe, expect, it } from "vitest";

import {
  isEmptyWorkspace,
  mapDashboardSummary,
  mapEngagementSummary,
  postLabel,
  toCountStat,
  toEngagementStat,
} from "./mappers";

const FULL = {
  posts_draft: 2,
  posts_pending_approval: 1,
  posts_scheduled: 4,
  posts_published_30d: 12,
  posts_failed: 1,
  variants_needing_verification: 0,
  next_scheduled_at: "2026-12-01T09:00:00+00:00",
  accounts_connected: 3,
  accounts_needing_attention: 1,
  comments_new: 7,
  conversations_open: 5,
  conversations_unread: 2,
  ai_replies_pending_approval: 0,
  notifications_unread: 9,
};

const ALL_NULL = {
  postsDraft: null,
  postsPendingApproval: null,
  postsScheduled: null,
  postsPublished30d: null,
  postsFailed: null,
  variantsNeedingVerification: null,
  nextScheduledAt: null,
  accountsConnected: null,
  accountsNeedingAttention: null,
  commentsNew: null,
  conversationsOpen: null,
  conversationsUnread: null,
  aiRepliesPendingApproval: null,
  notificationsUnread: null,
};

describe("mapDashboardSummary", () => {
  it("maps a full summary, keeping measured zeros as zeros", () => {
    expect(mapDashboardSummary(FULL)).toEqual({
      postsDraft: 2,
      postsPendingApproval: 1,
      postsScheduled: 4,
      postsPublished30d: 12,
      postsFailed: 1,
      variantsNeedingVerification: 0,
      nextScheduledAt: "2026-12-01T09:00:00+00:00",
      accountsConnected: 3,
      accountsNeedingAttention: 1,
      commentsNew: 7,
      conversationsOpen: 5,
      conversationsUnread: 2,
      aiRepliesPendingApproval: 0,
      notificationsUnread: 9,
    });
  });

  it("keeps missing keys as null instead of 0", () => {
    expect(mapDashboardSummary({ posts_scheduled: 4, conversations_unread: 0 })).toEqual({
      ...ALL_NULL,
      postsScheduled: 4,
      conversationsUnread: 0,
    });
  });

  it("maps an empty object to a summary without any value", () => {
    expect(mapDashboardSummary({})).toEqual(ALL_NULL);
  });

  it("drops values that are not counts", () => {
    const summary = mapDashboardSummary({
      ...FULL,
      posts_draft: "2",
      posts_scheduled: -1,
      posts_failed: 1.5,
      comments_new: null,
      conversations_unread: Number.NaN,
      next_scheduled_at: "soon",
      unknown_key: 99,
    });
    expect(summary).toMatchObject({
      postsDraft: null,
      postsScheduled: null,
      postsFailed: null,
      commentsNew: null,
      conversationsUnread: null,
      nextScheduledAt: null,
      // Untouched keys still come through.
      postsPublished30d: 12,
      accountsConnected: 3,
    });
    expect(summary).not.toHaveProperty("unknown_key");
  });

  it.each([
    ["null (the caller is not a member)", null],
    ["undefined", undefined],
    ["a string", "{}"],
    ["a number", 3],
    ["an array", [FULL]],
  ])("returns null for %s", (_label, value) => {
    expect(mapDashboardSummary(value)).toBeNull();
  });
});

describe("toCountStat", () => {
  it("shows a measured zero as a value", () => {
    expect(toCountStat(0)).toEqual({ value: 0, missingReason: null });
    expect(toCountStat(12)).toEqual({ value: 12, missingReason: null });
  });

  it("gives a reason, not a number, for a missing count", () => {
    for (const missing of [null, undefined, Number.NaN]) {
      const stat = toCountStat(missing);
      expect(stat.value).toBeNull();
      expect(stat.missingReason).toMatch(/not available/);
    }
  });
});

describe("engagement", () => {
  it("averages only the days that reported a rate", () => {
    const summary = mapEngagementSummary(
      [
        { snapshot_date: "2026-11-28", avg_engagement_rate: 0.02 },
        { snapshot_date: "2026-11-29", avg_engagement_rate: null },
        { snapshot_date: "2026-11-30", avg_engagement_rate: 0.04 },
      ],
      7,
    );
    expect(summary.daysReporting).toBe(2);
    expect(summary.averageRate).toBeCloseTo(0.03);
    expect(summary.periodDays).toBe(7);
  });

  it("keeps a reported zero rate as a measurement", () => {
    expect(mapEngagementSummary([{ snapshot_date: "2026-11-30", avg_engagement_rate: 0 }], 7)).toEqual({
      averageRate: 0,
      daysReporting: 1,
      periodDays: 7,
    });
  });

  it.each([
    ["no rows", []],
    ["null", null],
    ["rows without a rate", [{ snapshot_date: "2026-11-30", avg_engagement_rate: null }]],
    ["rows with a malformed rate", [{ snapshot_date: "2026-11-30", avg_engagement_rate: "high" }]],
    ["something that is not a list", { rows: 3 }],
  ])("has no rate for %s", (_label, rows) => {
    expect(mapEngagementSummary(rows, 7)).toEqual({ averageRate: null, daysReporting: 0, periodDays: 7 });
  });

  it("explains a missing rate", () => {
    const none = { averageRate: null, daysReporting: 0, periodDays: 7 };
    expect(toEngagementStat(none, 0)).toEqual({
      value: null,
      missingReason: "Connect an account to collect analytics.",
    });
    expect(toEngagementStat(none, 3).missingReason).toMatch(/last 7 days/);
    expect(toEngagementStat(none, null).value).toBeNull();
    expect(toEngagementStat({ averageRate: 0.031, daysReporting: 4, periodDays: 7 }, 3)).toEqual({
      value: 0.031,
      missingReason: null,
    });
  });
});

describe("postLabel", () => {
  it("prefers the title, then the text, then a neutral name", () => {
    expect(postLabel("  Launch day ", "Body")).toBe("Launch day");
    expect(postLabel(null, "First line\n\nsecond   line")).toBe("First line second line");
    expect(postLabel("", "   ")).toBe("Untitled post");
  });

  it("shortens long text", () => {
    const label = postLabel(null, "x".repeat(200));
    expect(label).toHaveLength(80);
    expect(label.endsWith("…")).toBe(true);
  });
});

describe("isEmptyWorkspace", () => {
  it("is empty only when both counts are a measured zero", () => {
    expect(isEmptyWorkspace({ connectedAccounts: 0, posts: 0 })).toBe(true);
    expect(isEmptyWorkspace({ connectedAccounts: 1, posts: 0 })).toBe(false);
    expect(isEmptyWorkspace({ connectedAccounts: 0, posts: 3 })).toBe(false);
    expect(isEmptyWorkspace({ connectedAccounts: null, posts: 0 })).toBe(false);
    expect(isEmptyWorkspace({ connectedAccounts: 0, posts: null })).toBe(false);
  });
});
