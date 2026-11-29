import { describe, expect, it } from "vitest";

import { ERROR_CATEGORIES, getRetryDecision, isErrorCategory, type ErrorCategory } from "./retry";

const MIN = 60_000;
const now = new Date("2025-06-01T12:00:00.000Z");
const noJitter = () => 0.5;

function delayOf(
  category: ErrorCategory,
  attempt: number,
  extra: { resetAt?: Date | null; random?: () => number; maxAttempts?: number } = {},
): number | string {
  const decision = getRetryDecision({ category, attempt, now, random: noJitter, ...extra });
  return decision.retry ? decision.delayMs : decision.reason;
}

describe("getRetryDecision", () => {
  it.each<[ErrorCategory, number, number | string]>([
    ["network", 1, 1 * MIN],
    ["network", 2, 5 * MIN],
    ["network", 3, 15 * MIN],
    ["network", 4, 60 * MIN],
    ["network", 5, "max_attempts_reached"],
    ["platform", 1, 1 * MIN],
    ["platform", 2, 5 * MIN],
    ["platform", 3, 15 * MIN],
    ["platform", 4, 60 * MIN],
    ["platform", 5, "max_attempts_reached"],
    ["media", 1, 2 * MIN],
    ["media", 2, 10 * MIN],
    ["media", 3, 30 * MIN],
    ["media", 4, "category_retries_exhausted"],
    ["media", 5, "max_attempts_reached"],
    ["unknown", 1, 5 * MIN],
    ["unknown", 2, "category_retries_exhausted"],
    ["auth", 1, "not_retryable"],
    ["auth", 3, "not_retryable"],
    ["validation", 1, "not_retryable"],
    ["validation", 5, "not_retryable"],
  ])("%s, attempt %d -> %s", (category, attempt, expected) => {
    expect(delayOf(category, attempt)).toBe(expected);
  });

  it.each<ErrorCategory>(["rate_limit", "quota"])("%s waits until the platform reset time", (category) => {
    const resetAt = new Date(now.getTime() + 17 * MIN);
    const decision = getRetryDecision({ category, attempt: 1, resetAt, now });
    expect(decision).toEqual({ retry: true, delayMs: 17 * MIN, retryAt: resetAt });
  });

  it.each<ErrorCategory>(["rate_limit", "quota"])("%s waits at least one minute", (category) => {
    expect(delayOf(category, 1, { resetAt: new Date(now.getTime() + 5_000) })).toBe(1 * MIN);
    expect(delayOf(category, 1, { resetAt: new Date(now.getTime() - 60 * MIN) })).toBe(1 * MIN);
  });

  it.each<ErrorCategory>(["rate_limit", "quota"])(
    "%s falls back to 15 minutes without a usable reset time and stops at max attempts",
    (category) => {
      expect(delayOf(category, 1)).toBe(15 * MIN);
      expect(delayOf(category, 2, { resetAt: null })).toBe(15 * MIN);
      expect(delayOf(category, 2, { resetAt: new Date(Number.NaN) })).toBe(15 * MIN);
      expect(delayOf(category, 5, { resetAt: new Date(now.getTime() + 10 * MIN) })).toBe(
        "max_attempts_reached",
      );
    },
  );

  it("covers every category", () => {
    for (const category of ERROR_CATEGORIES) {
      expect(["number", "string"]).toContain(typeof delayOf(category, 1));
    }
    expect([...ERROR_CATEGORIES].sort()).toEqual(
      ["auth", "media", "network", "platform", "quota", "rate_limit", "unknown", "validation"].sort(),
    );
  });

  it("applies ±20% jitter to network and platform only, from the injected source", () => {
    expect(delayOf("network", 1, { random: () => 0 })).toBe(0.8 * MIN);
    expect(delayOf("network", 4, { random: () => 0 })).toBe(48 * MIN);
    expect(delayOf("platform", 2, { random: () => 0.999999 })).toBeCloseTo(6 * MIN, -2);
    expect(delayOf("platform", 2, { random: () => 0.75 })).toBe(5.5 * MIN);
    // A misbehaving source cannot push the delay outside the band.
    expect(delayOf("network", 1, { random: () => 7 })).toBe(1.2 * MIN);
    expect(delayOf("network", 1, { random: () => -3 })).toBe(0.8 * MIN);
    // No jitter elsewhere.
    expect(delayOf("media", 1, { random: () => 0 })).toBe(2 * MIN);
    expect(delayOf("unknown", 1, { random: () => 0 })).toBe(5 * MIN);
    expect(delayOf("rate_limit", 1, { random: () => 0 })).toBe(15 * MIN);
  });

  it("stays inside the jitter band with the default random source", () => {
    for (let index = 0; index < 50; index += 1) {
      const decision = getRetryDecision({ category: "network", attempt: 2, now });
      expect(decision.retry).toBe(true);
      if (decision.retry) {
        expect(decision.delayMs).toBeGreaterThanOrEqual(4 * MIN);
        expect(decision.delayMs).toBeLessThanOrEqual(6 * MIN);
      }
    }
  });

  it("returns retryAt = now + delay", () => {
    const decision = getRetryDecision({ category: "media", attempt: 2, now });
    expect(decision).toEqual({
      retry: true,
      delayMs: 10 * MIN,
      retryAt: new Date("2025-06-01T12:10:00.000Z"),
    });
  });

  it("honours a custom maxAttempts", () => {
    expect(delayOf("network", 2, { maxAttempts: 2 })).toBe("max_attempts_reached");
    expect(delayOf("network", 7, { maxAttempts: 10 })).toBe(60 * MIN);
    expect(delayOf("media", 4, { maxAttempts: 10 })).toBe("category_retries_exhausted");
  });

  it("treats a nonsensical attempt number as the first failure", () => {
    expect(delayOf("network", 0)).toBe(1 * MIN);
    expect(delayOf("network", -4)).toBe(1 * MIN);
    expect(delayOf("media", Number.NaN)).toBe(2 * MIN);
  });

  it("does not retry a category it does not know", () => {
    expect(delayOf("mystery" as ErrorCategory, 1)).toBe("not_retryable");
  });

  it("isErrorCategory", () => {
    expect(isErrorCategory("quota")).toBe(true);
    expect(isErrorCategory("timeout")).toBe(false);
    expect(isErrorCategory(undefined)).toBe(false);
  });
});
