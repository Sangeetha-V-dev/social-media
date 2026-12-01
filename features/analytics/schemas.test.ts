import { describe, expect, it } from "vitest";

import {
  accountIdsSchema,
  addDays,
  analyticsExportQuerySchema,
  analyticsExportUrl,
  analyticsPageQuery,
  analyticsRangeSchema,
  daysInRange,
  defaultRange,
  isIsoDate,
  parseAnalyticsSearchParams,
  presetRange,
  rangeLength,
} from "./schemas";

const NOW = new Date("2026-11-30T15:30:00.000Z");
const A = "aaaaaaaa-0000-4000-8000-0000000000a1";
const B = "aaaaaaaa-0000-4000-8000-0000000000a2";

describe("dates", () => {
  it("accepts only real calendar days", () => {
    expect(isIsoDate("2026-11-30")).toBe(true);
    expect(isIsoDate("2024-02-29")).toBe(true);
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("30/11/2026")).toBe(false);
    expect(isIsoDate("2026-11-30T00:00:00Z")).toBe(false);
  });

  it("adds days across months and years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("the default range is the last 28 UTC days ending today", () => {
    expect(defaultRange(NOW)).toEqual({ from: "2026-11-03", to: "2026-11-30" });
    expect(rangeLength(defaultRange(NOW))).toBe(28);
    expect(presetRange(7, NOW)).toEqual({ from: "2026-11-24", to: "2026-11-30" });
  });

  it("lists every day of a range", () => {
    expect(daysInRange({ from: "2026-11-29", to: "2026-12-01" })).toEqual(["2026-11-29", "2026-11-30", "2026-12-01"]);
    expect(daysInRange({ from: "2026-12-01", to: "2026-11-29" })).toEqual([]);
  });
});

describe("analyticsRangeSchema", () => {
  it("accepts a one-day range and a full year", () => {
    expect(analyticsRangeSchema.safeParse({ from: "2026-11-30", to: "2026-11-30" }).success).toBe(true);
    expect(analyticsRangeSchema.safeParse({ from: "2025-11-30", to: "2026-11-30" }).success).toBe(true);
  });

  it.each([
    ["an end before the start", { from: "2026-11-30", to: "2026-11-01" }],
    ["more than 366 days", { from: "2024-01-01", to: "2026-11-30" }],
    ["a date that does not exist", { from: "2026-02-30", to: "2026-03-01" }],
    ["a missing end", { from: "2026-11-01" }],
    ["SQL in a date", { from: "2026-11-01'; drop table x;--", to: "2026-11-02" }],
  ])("refuses %s", (_label, input) => {
    expect(analyticsRangeSchema.safeParse(input).success).toBe(false);
  });
});

describe("accountIdsSchema", () => {
  it("reads nothing, a list, a repeated parameter and removes duplicates", () => {
    expect(accountIdsSchema.parse(undefined)).toEqual([]);
    expect(accountIdsSchema.parse("")).toEqual([]);
    expect(accountIdsSchema.parse([])).toEqual([]);
    expect(accountIdsSchema.parse(`${A},${B}`)).toEqual([A, B]);
    expect(accountIdsSchema.parse([A, `${B},${A.toUpperCase()}`])).toEqual([A, B]);
  });

  it("refuses anything that is not a UUID", () => {
    expect(accountIdsSchema.safeParse("42").success).toBe(false);
    expect(accountIdsSchema.safeParse(`${A},or.1=1`).success).toBe(false);
    expect(accountIdsSchema.safeParse({ id: A }).success).toBe(false);
  });

  it("refuses more than 50 accounts", () => {
    const many = Array.from({ length: 51 }, (_, index) => `aaaaaaaa-0000-4000-8000-${String(index).padStart(12, "0")}`);
    expect(accountIdsSchema.safeParse(many).success).toBe(false);
  });
});

describe("parseAnalyticsSearchParams (page)", () => {
  it("uses the default range for an empty address", () => {
    expect(parseAnalyticsSearchParams({}, NOW)).toEqual({ range: defaultRange(NOW), accountIds: [], corrected: false });
  });

  it("reads a valid range and account filter", () => {
    expect(parseAnalyticsSearchParams({ from: "2026-11-01", to: "2026-11-07", accounts: A }, NOW)).toEqual({
      range: { from: "2026-11-01", to: "2026-11-07" },
      accountIds: [A],
      corrected: false,
    });
  });

  it("falls back, and says so, for input that cannot be used", () => {
    const badRange = parseAnalyticsSearchParams({ from: "2026-11-07", to: "2026-11-01" }, NOW);
    expect(badRange.range).toEqual(defaultRange(NOW));
    expect(badRange.corrected).toBe(true);

    const badAccount = parseAnalyticsSearchParams({ accounts: "not-a-uuid" }, NOW);
    expect(badAccount.accountIds).toEqual([]);
    expect(badAccount.corrected).toBe(true);
  });
});

describe("analyticsExportQuerySchema (route)", () => {
  const valid = { workspace: "acme", from: "2026-11-01", to: "2026-11-28", accounts: [] };

  it("accepts a valid query and defaults the format to csv", () => {
    expect(analyticsExportQuerySchema.parse(valid)).toEqual({ ...valid, format: "csv" });
    expect(analyticsExportQuerySchema.parse({ ...valid, accounts: [`${A},${B}`] }).accounts).toEqual([A, B]);
  });

  it.each([
    ["a bad slug", { ...valid, workspace: "Not A Slug" }],
    ["a missing date", { ...valid, to: undefined }],
    ["a reversed range", { ...valid, from: "2026-11-28", to: "2026-11-01" }],
    ["a range that is too long", { ...valid, from: "2020-01-01" }],
    ["another format", { ...valid, format: "xlsx" }],
    ["a bad account id", { ...valid, accounts: ["1"] }],
  ])("refuses %s", (_label, input) => {
    expect(analyticsExportQuerySchema.safeParse(input).success).toBe(false);
  });
});

describe("addresses", () => {
  it("builds the export address for a selection", () => {
    expect(analyticsExportUrl("acme", { from: "2026-11-01", to: "2026-11-28" }, [])).toBe(
      "/api/exports/analytics?workspace=acme&from=2026-11-01&to=2026-11-28&format=csv",
    );
    expect(analyticsExportUrl("acme", { from: "2026-11-01", to: "2026-11-28" }, [A, B])).toContain(
      `accounts=${A}%2C${B}`,
    );
  });

  it("builds the page query", () => {
    expect(analyticsPageQuery({ from: "2026-11-01", to: "2026-11-28" }, [])).toEqual({
      from: "2026-11-01",
      to: "2026-11-28",
      accounts: undefined,
    });
  });
});
