import { describe, expect, it } from "vitest";

import { formatStorage, formatUsageText, usageVariant } from "./usage";

const MB = 1024 * 1024;

describe("plan usage formatting", () => {
  it("formats storage in the unit that fits", () => {
    expect(formatStorage(0)).toBe("0 MB");
    expect(formatStorage(1000)).toBe("Less than 1 MB");
    expect(formatStorage(120 * MB)).toBe("120 MB");
    expect(formatStorage(1536 * MB)).toBe("1.5 GB");
    expect(formatStorage(10240 * MB)).toBe("10 GB");
  });

  it("writes usage against the limit", () => {
    expect(formatUsageText("members", 3, 10)).toBe("3 of 10");
    expect(formatUsageText("scheduled_posts", 1200, 5000)).toBe("1,200 of 5,000");
    expect(formatUsageText("storage_bytes", 120 * MB, 10240 * MB)).toBe("120 MB of 10 GB");
    expect(formatUsageText("automations", 2, null)).toBe("2 (no limit)");
  });

  it("colours the bar by how close the limit is", () => {
    expect(usageVariant(0, 10)).toBe("primary");
    expect(usageVariant(7, 10)).toBe("primary");
    expect(usageVariant(8, 10)).toBe("warning");
    expect(usageVariant(10, 10)).toBe("danger");
    expect(usageVariant(12, 10)).toBe("danger");
    expect(usageVariant(0, 0)).toBe("danger");
  });
});
