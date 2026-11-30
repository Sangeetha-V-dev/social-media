// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  addDays,
  addMonthsToMonthStart,
  dateInZone,
  daysBetween,
  endOfMonth,
  formatDay,
  formatLocalTime,
  getCalendarRange,
  isDateString,
  MAX_RANGE_DAYS,
  rangeTitle,
  shiftAnchor,
  startOfDayUtc,
  startOfWeek,
} from "./calendar-range";

const NEW_YORK = "America/New_York";
const HOUR = 60 * 60 * 1000;

const hoursBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / HOUR;

describe("day maths", () => {
  it("recognises real dates only", () => {
    expect(isDateString("2026-11-30")).toBe(true);
    expect(isDateString("2028-02-29")).toBe(true);
    expect(isDateString("2027-02-29")).toBe(false);
    expect(isDateString("2026-13-01")).toBe(false);
    expect(isDateString("2026-1-1")).toBe(false);
    expect(isDateString("")).toBe(false);
    expect(isDateString(null)).toBe(false);
  });

  it("moves by days across months, years and leap days", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
  });

  it("never loses or repeats a day when the clocks change", () => {
    // 14 March 2027 has 23 hours in New York, 7 November 2027 has 25.
    expect(daysBetween("2027-03-13", "2027-03-15")).toEqual(["2027-03-13", "2027-03-14", "2027-03-15"]);
    expect(daysBetween("2027-11-06", "2027-11-08")).toEqual(["2027-11-06", "2027-11-07", "2027-11-08"]);
  });

  it("finds Monday, month ends and neighbouring months", () => {
    expect(startOfWeek("2026-11-30")).toBe("2026-11-30"); // a Monday
    expect(startOfWeek("2026-12-06")).toBe("2026-11-30"); // the Sunday after
    expect(endOfMonth("2028-02-10")).toBe("2028-02-29");
    expect(addMonthsToMonthStart("2026-12-31", 1)).toBe("2027-01-01");
    expect(addMonthsToMonthStart("2027-03-31", -1)).toBe("2027-02-01");
  });

  it("reads the day of an instant in the workspace zone, not in UTC", () => {
    const instant = new Date("2026-12-01T03:30:00Z");
    expect(dateInZone(instant, NEW_YORK)).toBe("2026-11-30");
    expect(dateInZone(instant, "Asia/Kolkata")).toBe("2026-12-01");
  });
});

describe("getCalendarRange", () => {
  it("month: whole Monday-to-Sunday weeks around the month", () => {
    const range = getCalendarRange("month", "2026-11-15", "UTC");
    expect(range).toMatchObject({ view: "month", firstDay: "2026-10-26", lastDay: "2026-12-06" });
    expect(range.days).toHaveLength(42);
    expect(range.fromUtc).toBe("2026-10-26T00:00:00.000Z");
    expect(range.toUtc).toBe("2026-12-07T00:00:00.000Z");
  });

  it("month: a February that fits four weeks exactly shows 28 days", () => {
    const range = getCalendarRange("month", "2027-02-10", "UTC"); // 1 Feb 2027 is a Monday
    expect(range.days).toHaveLength(28);
    expect(range).toMatchObject({ firstDay: "2027-02-01", lastDay: "2027-02-28" });
  });

  it("never exceeds the six-week bound", () => {
    for (let month = 0; month < 36; month += 1) {
      const anchor = addMonthsToMonthStart("2026-01-01", month);
      expect(getCalendarRange("month", anchor, NEW_YORK).days.length).toBeLessThanOrEqual(MAX_RANGE_DAYS);
    }
  });

  it("week across the spring change: seven days, 167 hours, bounds at local midnight", () => {
    const range = getCalendarRange("week", "2027-03-14", NEW_YORK);
    expect(range.days).toEqual(["2027-03-08", "2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12", "2027-03-13", "2027-03-14"]);
    expect(range.fromUtc).toBe("2027-03-08T05:00:00.000Z"); // midnight EST
    expect(range.toUtc).toBe("2027-03-15T04:00:00.000Z"); // midnight EDT
    expect(hoursBetween(range.fromUtc, range.toUtc)).toBe(7 * 24 - 1);
  });

  it("week across the autumn change: seven days, 169 hours", () => {
    const range = getCalendarRange("week", "2027-11-07", NEW_YORK);
    expect(range.days).toHaveLength(7);
    expect(range.fromUtc).toBe("2027-11-01T04:00:00.000Z"); // midnight EDT
    expect(range.toUtc).toBe("2027-11-08T05:00:00.000Z"); // midnight EST
    expect(hoursBetween(range.fromUtc, range.toUtc)).toBe(7 * 24 + 1);
  });

  it("a post in the repeated hour and one in the last hour of the long day fall inside that day's week", () => {
    const range = getCalendarRange("week", "2027-11-07", NEW_YORK);
    const inside = (iso: string) => iso >= range.fromUtc && iso < range.toUtc;
    expect(inside("2027-11-07T05:30:00.000Z")).toBe(true); // 01:30 EDT, first occurrence
    expect(inside("2027-11-07T06:30:00.000Z")).toBe(true); // 01:30 EST, second occurrence
    expect(inside("2027-11-08T04:59:59.000Z")).toBe(true); // 23:59:59 on the 7th
    expect(inside("2027-11-08T05:00:00.000Z")).toBe(false); // midnight on the 8th
    expect(dateInZone(new Date("2027-11-08T04:59:59.000Z"), NEW_YORK)).toBe("2027-11-07");
  });

  it("month view of a month with a clock change covers every local day exactly", () => {
    const range = getCalendarRange("month", "2027-03-01", NEW_YORK);
    expect(range.days).toHaveLength(35);
    expect(hoursBetween(range.fromUtc, range.toUtc)).toBe(35 * 24 - 1);
  });

  it("list: the calendar month, first to last day", () => {
    const range = getCalendarRange("list", "2028-02-15", "Asia/Kolkata");
    expect(range).toMatchObject({ firstDay: "2028-02-01", lastDay: "2028-02-29" });
    expect(range.fromUtc).toBe("2028-01-31T18:30:00.000Z");
    expect(range.toUtc).toBe("2028-02-29T18:30:00.000Z");
  });

  it("starts a day at the first time that exists when midnight is skipped", () => {
    // Beirut moved its clocks forward at 00:00 on 26 March 2023: the day starts at 01:00.
    expect(startOfDayUtc("2023-03-26", "Asia/Beirut").toISOString()).toBe("2023-03-25T22:00:00.000Z");
  });

  it("refuses an anchor that is not a date", () => {
    expect(() => getCalendarRange("month", "next week", "UTC")).toThrow(RangeError);
    expect(() => getCalendarRange("week", "2027-02-30", "UTC")).toThrow(RangeError);
  });
});

describe("navigation and labels", () => {
  it("moves by a week or to the first day of the neighbouring month", () => {
    expect(shiftAnchor("week", "2027-03-10", 1)).toBe("2027-03-17");
    expect(shiftAnchor("week", "2027-01-03", -1)).toBe("2026-12-27");
    expect(shiftAnchor("month", "2027-01-31", 1)).toBe("2027-02-01");
    expect(shiftAnchor("list", "2027-01-15", -1)).toBe("2026-12-01");
  });

  it("titles a period from its days, whatever the machine's zone", () => {
    expect(rangeTitle(getCalendarRange("month", "2026-11-30", NEW_YORK))).toBe("November 2026");
    expect(rangeTitle(getCalendarRange("list", "2026-11-30", NEW_YORK))).toBe("November 2026");
    expect(rangeTitle(getCalendarRange("week", "2026-12-02", NEW_YORK))).toBe("Nov 30 – Dec 6, 2026");
  });

  it("formats days and wall-clock times", () => {
    expect(formatDay("2026-11-30")).toBe("Monday, November 30, 2026");
    expect(formatDay("2026-11-30", "short")).toBe("Mon, Nov 30");
    expect(formatLocalTime("09:30")).toBe("9:30 AM");
    expect(formatLocalTime("00:05")).toBe("12:05 AM");
    expect(formatLocalTime("23:59")).toBe("11:59 PM");
  });
});
