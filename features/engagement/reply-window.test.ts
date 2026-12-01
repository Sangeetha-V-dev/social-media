import { describe, expect, it } from "vitest";

import {
  computeReplyWindowExpiry,
  describeReplyWindow,
  formatRemaining,
  getReplyWindowHours,
  getReplyWindowState,
} from "./reply-window";

const LAST_INBOUND = new Date("2026-11-29T12:00:00.000Z");
const HOUR = 3_600_000;
const MINUTE = 60_000;

const at = (offsetMs: number) => new Date(LAST_INBOUND.getTime() + offsetMs);

describe("getReplyWindowState", () => {
  it.each([
    // label, time since the last inbound message, status, canSend, remaining
    ["the moment the person wrote", 0, "open", true, 24 * HOUR],
    ["one hour in", HOUR, "open", true, 23 * HOUR],
    ["21 hours in", 21 * HOUR, "open", true, 3 * HOUR],
    ["one millisecond more than an hour left", 23 * HOUR - 1, "open", true, HOUR + 1],
    ["exactly one hour left", 23 * HOUR, "closing_soon", true, HOUR],
    ["one minute left", 24 * HOUR - MINUTE, "closing_soon", true, MINUTE],
    ["one millisecond left", 24 * HOUR - 1, "closing_soon", true, 1],
    ["exactly 24 hours (the platform refuses from here)", 24 * HOUR, "closed", false, 0],
    ["one millisecond late", 24 * HOUR + 1, "closed", false, 0],
    ["three days late", 72 * HOUR, "closed", false, 0],
  ] as const)("%s → %s", (_label, offset, status, canSend, remainingMs) => {
    for (const platform of ["facebook", "instagram"] as const) {
      const state = getReplyWindowState({ platform, lastInboundAt: LAST_INBOUND, now: at(offset) });
      expect(state.status).toBe(status);
      expect(state.canSend).toBe(canSend);
      expect(state.remainingMs).toBe(remainingMs);
      expect(state.expiresAt?.toISOString()).toBe("2026-11-30T12:00:00.000Z");
      expect(state.windowHours).toBe(24);
    }
  });

  it("accepts the stored ISO string as well as a Date", () => {
    const state = getReplyWindowState({
      platform: "instagram",
      lastInboundAt: "2026-11-29T12:00:00+00:00",
      now: at(2 * HOUR),
    });
    expect(state.status).toBe("open");
    expect(state.remainingMs).toBe(22 * HOUR);
  });

  it.each([null, undefined, "not a date"])("has no window to reply in when the last inbound time is %s", (value) => {
    const state = getReplyWindowState({ platform: "facebook", lastInboundAt: value, now: at(0) });
    expect(state).toEqual({
      status: "never_opened",
      canSend: false,
      expiresAt: null,
      remainingMs: null,
      windowHours: 24,
    });
  });

  it("applies no window rule to a platform without one", () => {
    const state = getReplyWindowState({ platform: "telegram", lastInboundAt: null, now: at(0) });
    expect(state.status).toBe("no_window");
    expect(state.canSend).toBe(true);
    expect(state.remainingMs).toBeNull();
  });

  it("treats a clock that is behind the message time as an open window", () => {
    const state = getReplyWindowState({ platform: "facebook", lastInboundAt: LAST_INBOUND, now: at(-5 * MINUTE) });
    expect(state.status).toBe("open");
    expect(state.canSend).toBe(true);
  });
});

describe("computeReplyWindowExpiry", () => {
  it("adds 24 hours for Messenger and Instagram", () => {
    expect(computeReplyWindowExpiry("facebook", LAST_INBOUND)?.toISOString()).toBe("2026-11-30T12:00:00.000Z");
    expect(computeReplyWindowExpiry("instagram", LAST_INBOUND)?.toISOString()).toBe("2026-11-30T12:00:00.000Z");
  });

  it("is null without a rule or without an inbound message", () => {
    expect(computeReplyWindowExpiry("youtube", LAST_INBOUND)).toBeNull();
    expect(computeReplyWindowExpiry("facebook", null)).toBeNull();
    expect(getReplyWindowHours("linkedin")).toBeNull();
  });
});

describe("formatRemaining", () => {
  it.each([
    [24 * HOUR, "24h"],
    [3 * HOUR + 59 * MINUTE, "3h"],
    [HOUR, "1h"],
    [HOUR - 1, "60m"],
    [45 * MINUTE, "45m"],
    [MINUTE + 1, "2m"],
    [MINUTE, "1m"],
    [1, "1m"],
  ])("%d ms → %s", (remaining, text) => {
    expect(formatRemaining(remaining)).toBe(text);
  });
});

describe("describeReplyWindow", () => {
  it("says how long is left while the window is open", () => {
    const state = getReplyWindowState({ platform: "instagram", lastInboundAt: LAST_INBOUND, now: at(21 * HOUR) });
    expect(describeReplyWindow(state, "Instagram")).toBe("Reply window closes in 3h");
  });

  it("explains a closed window and what opens it again", () => {
    const state = getReplyWindowState({ platform: "facebook", lastInboundAt: LAST_INBOUND, now: at(30 * HOUR) });
    const text = describeReplyWindow(state, "Facebook");
    expect(text).toContain("The reply window is closed");
    expect(text).toContain("Facebook allows a reply only within 24 hours");
    expect(text).toContain("after they write to you");
  });

  it("explains that the person has to write first", () => {
    const state = getReplyWindowState({ platform: "instagram", lastInboundAt: null, now: at(0) });
    expect(describeReplyWindow(state, "Instagram")).toContain("has not written yet");
  });
});
