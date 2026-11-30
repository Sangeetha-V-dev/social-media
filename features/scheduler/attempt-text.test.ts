// @vitest-environment node
import { describe, expect, it } from "vitest";

import { attemptExplanation, attemptHeadline, categoryReason, formatDuration, jobSummary, triggerLabel } from "./attempt-text";
import { ATTEMPT_STATUSES, ATTEMPT_TRIGGERS, JOB_STATUSES, type VariantPublishingDto } from "./types";
import { ERROR_CATEGORIES } from "@/lib/utils/retry";

type Job = NonNullable<VariantPublishingDto["job"]>;

const job = (overrides: Partial<Job>): Job => ({
  id: "job",
  status: "pending",
  scheduledAt: "2026-12-01T09:30:00Z",
  nextAttemptAt: "2026-12-01T09:35:00Z",
  attemptCount: 0,
  maxAttempts: 5,
  lastErrorCategory: null,
  lastErrorMessage: null,
  ...overrides,
});
const time = (iso: string) => `<${iso}>`;

describe("attempt wording", () => {
  it("has a plain sentence for every error category, and a generic one for anything else", () => {
    for (const category of [...ERROR_CATEGORIES, "missed_window"]) {
      expect(categoryReason(category).length).toBeGreaterThan(20);
      expect(categoryReason(category)).not.toMatch(/HTTP|\b\d{3}\b|exception|null/i);
    }
    expect(categoryReason("brand_new")).toBe(categoryReason("unknown"));
    expect(categoryReason(null)).toBe(categoryReason("unknown"));
    expect(categoryReason("auth")).toMatch(/Reconnect/);
  });

  it("has a headline for every attempt status and a label for every trigger", () => {
    for (const status of ATTEMPT_STATUSES) expect(attemptHeadline(status).label).toBeTruthy();
    for (const trigger of ATTEMPT_TRIGGERS) expect(triggerLabel(trigger)).toBeTruthy();
    expect(attemptHeadline("unknown").tone).toBe("warning");
    expect(attemptHeadline("failed_permanent").tone).toBe("danger");
  });

  it("explains an attempt without platform jargon", () => {
    expect(attemptExplanation({ status: "succeeded", errorCategory: null })).toBeNull();
    expect(attemptExplanation({ status: "unknown", errorCategory: "unknown" })).toMatch(/may or may not/);
    expect(attemptExplanation({ status: "continued", errorCategory: null })).toMatch(/still processing/);
    expect(attemptExplanation({ status: "failed_retryable", errorCategory: "rate_limit" })).toBe(categoryReason("rate_limit"));
    expect(attemptExplanation({ status: "failed_permanent", errorCategory: "validation" })).toBe(categoryReason("validation"));
  });

  it("formats durations and leaves missing ones out", () => {
    expect(formatDuration(350)).toBe("350 ms");
    expect(formatDuration(1240)).toBe("1.2 s");
    expect(formatDuration(null)).toBeNull();
    expect(formatDuration(-5)).toBeNull();
  });

  it("summarises every job status in one sentence", () => {
    for (const status of JOB_STATUSES) expect(jobSummary(job({ status }), time)).toMatch(/\.$/);
    expect(jobSummary(job({ status: "pending" }), time)).toContain("<2026-12-01T09:30:00Z>");
    expect(jobSummary(job({ status: "retry_wait", attemptCount: 2, lastErrorCategory: "platform" }), time)).toMatch(
      /Next try at <2026-12-01T09:35:00Z> \(try 3 of 5\)/,
    );
    expect(jobSummary(job({ status: "retry_wait", attemptCount: 0 }), time)).toMatch(/still working on it/);
    expect(jobSummary(job({ status: "failed", lastErrorCategory: "missed_window" }), time)).toMatch(/time passed/);
    expect(jobSummary(job({ status: "needs_verification" }), time)).toMatch(/check the account/);
  });
});
