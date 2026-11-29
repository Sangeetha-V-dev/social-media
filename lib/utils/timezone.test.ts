import { describe, expect, it } from "vitest";

import {
  TimeZoneError,
  formatDateInTimeZone,
  formatInTimeZone,
  formatTimeInTimeZone,
  formatUtcOffset,
  formatWithZone,
  getUtcOffsetMinutes,
  isValidTimeZone,
  utcToZonedDateTime,
  zonedDateTimeToUtc,
  type TimeZoneErrorCode,
} from "./timezone";

function errorCode(run: () => unknown): TimeZoneErrorCode | "no error" {
  try {
    run();
  } catch (error) {
    if (error instanceof TimeZoneError) return error.code;
    throw error;
  }
  return "no error";
}

describe("zonedDateTimeToUtc", () => {
  it.each([
    // zone, date, time, expected UTC, offset minutes, ambiguous
    // America/New_York — spring forward 2025-03-09 02:00 -> 03:00
    ["America/New_York", "2025-03-09", "01:59", "2025-03-09T06:59:00.000Z", -300, false],
    ["America/New_York", "2025-03-09", "03:00", "2025-03-09T07:00:00.000Z", -240, false],
    // America/New_York — fall back 2025-11-02 02:00 -> 01:00 (01:00–01:59 happens twice)
    ["America/New_York", "2025-11-02", "00:59", "2025-11-02T04:59:00.000Z", -240, false],
    ["America/New_York", "2025-11-02", "01:00", "2025-11-02T05:00:00.000Z", -240, true],
    ["America/New_York", "2025-11-02", "01:30", "2025-11-02T05:30:00.000Z", -240, true],
    ["America/New_York", "2025-11-02", "01:59", "2025-11-02T05:59:00.000Z", -240, true],
    ["America/New_York", "2025-11-02", "02:00", "2025-11-02T07:00:00.000Z", -300, false],
    // America/New_York — ordinary days
    ["America/New_York", "2025-01-15", "09:00", "2025-01-15T14:00:00.000Z", -300, false],
    ["America/New_York", "2025-07-15", "09:00", "2025-07-15T13:00:00.000Z", -240, false],
    // Europe/London — spring forward 2025-03-30 01:00 -> 02:00
    ["Europe/London", "2025-03-30", "00:59", "2025-03-30T00:59:00.000Z", 0, false],
    ["Europe/London", "2025-03-30", "02:00", "2025-03-30T01:00:00.000Z", 60, false],
    // Europe/London — fall back 2025-10-26 02:00 -> 01:00
    ["Europe/London", "2025-10-26", "00:59", "2025-10-25T23:59:00.000Z", 60, false],
    ["Europe/London", "2025-10-26", "01:30", "2025-10-26T00:30:00.000Z", 60, true],
    ["Europe/London", "2025-10-26", "02:00", "2025-10-26T02:00:00.000Z", 0, false],
    // Australia/Lord_Howe — a 30-minute daylight-saving shift (fall back 2025-04-06)
    ["Australia/Lord_Howe", "2025-04-06", "01:45", "2025-04-05T14:45:00.000Z", 660, true],
    // No daylight saving
    ["Asia/Kolkata", "2025-06-15", "09:00", "2025-06-15T03:30:00.000Z", 330, false],
    ["Asia/Kolkata", "2025-12-31", "23:59", "2025-12-31T18:29:00.000Z", 330, false],
    ["Asia/Kolkata", "2025-03-09", "02:30", "2025-03-08T21:00:00.000Z", 330, false],
    ["UTC", "2025-03-09", "02:30", "2025-03-09T02:30:00.000Z", 0, false],
    // Seconds are accepted
    ["Asia/Kolkata", "2025-06-15", "09:00:30", "2025-06-15T03:30:30.000Z", 330, false],
  ] as const)("%s %s %s -> %s", (zone, date, time, utc, offsetMinutes, ambiguous) => {
    const result = zonedDateTimeToUtc(date, time, zone);
    expect(result.utc).toBe(utc);
    expect(result.instant.toISOString()).toBe(utc);
    expect(result.offsetMinutes).toBe(offsetMinutes);
    expect(result.offsetLabel).toBe(formatUtcOffset(offsetMinutes));
    expect(result.ambiguous).toBe(ambiguous);
  });

  it.each([
    ["America/New_York", "2025-03-09", "02:00"],
    ["America/New_York", "2025-03-09", "02:30"],
    ["America/New_York", "2025-03-09", "02:59"],
    ["Europe/London", "2025-03-30", "01:00"],
    ["Europe/London", "2025-03-30", "01:30"],
    ["Europe/London", "2025-03-30", "01:59"],
    ["Australia/Lord_Howe", "2025-10-05", "02:15"],
  ])("rejects the non-existent local time %s %s %s", (zone, date, time) => {
    expect(errorCode(() => zonedDateTimeToUtc(date, time, zone))).toBe("NONEXISTENT_LOCAL_TIME");
  });

  it("uses the first of the two occurrences for an ambiguous time", () => {
    const first = zonedDateTimeToUtc("2025-11-02", "01:30", "America/New_York");
    const secondOccurrence = new Date("2025-11-02T06:30:00.000Z");
    expect(utcToZonedDateTime(secondOccurrence, "America/New_York")).toEqual({
      date: "2025-11-02",
      time: "01:30",
    });
    expect(first.instant.getTime()).toBe(secondOccurrence.getTime() - 60 * 60 * 1000);
    expect(first.offsetLabel).toBe("UTC-04:00");
  });

  it.each(["Mars/Olympus_Mons", "", "America/New_Yorkk", "+05:30", "-08:00", " Europe/London", "not a zone"])(
    "rejects the invalid zone %j",
    (zone) => {
      expect(errorCode(() => zonedDateTimeToUtc("2025-06-15", "09:00", zone))).toBe(
        "INVALID_TIME_ZONE",
      );
    },
  );

  it.each([
    ["2025-02-30", "09:00"],
    ["2025-13-01", "09:00"],
    ["2025-00-10", "09:00"],
    ["2025-6-15", "09:00"],
    ["15/06/2025", "09:00"],
    ["2025-06-15", "24:00"],
    ["2025-06-15", "09:60"],
    ["2025-06-15", "9:00"],
    ["2025-06-15", "09:00 PM"],
    ["2025-06-15", ""],
    ["2023-02-29", "09:00"],
  ])("rejects the malformed local value %s %s", (date, time) => {
    expect(errorCode(() => zonedDateTimeToUtc(date, time, "Europe/London"))).toBe(
      "INVALID_LOCAL_DATE_TIME",
    );
  });

  it("accepts a leap day", () => {
    expect(zonedDateTimeToUtc("2024-02-29", "12:00", "Europe/London").utc).toBe(
      "2024-02-29T12:00:00.000Z",
    );
  });
});

describe("isValidTimeZone", () => {
  it.each(["America/New_York", "Europe/London", "Asia/Kolkata", "UTC", "Australia/Lord_Howe"])(
    "accepts %s",
    (zone) => {
      expect(isValidTimeZone(zone)).toBe(true);
    },
  );

  it.each(["Mars/Olympus_Mons", "", "+05:30", "Europe/London ", "x".repeat(65), null, undefined, 5, {}])(
    "rejects %j",
    (zone) => {
      expect(isValidTimeZone(zone)).toBe(false);
    },
  );
});

describe("offset and formatting helpers", () => {
  const winter = new Date("2025-01-15T14:00:00.000Z");
  const summer = new Date("2025-07-15T13:00:00.000Z");

  it("getUtcOffsetMinutes", () => {
    expect(getUtcOffsetMinutes(winter, "America/New_York")).toBe(-300);
    expect(getUtcOffsetMinutes(summer, "America/New_York")).toBe(-240);
    expect(getUtcOffsetMinutes(summer, "Europe/London")).toBe(60);
    expect(getUtcOffsetMinutes(summer, "Asia/Kolkata")).toBe(330);
    expect(errorCode(() => getUtcOffsetMinutes(summer, "Nope/Zone"))).toBe("INVALID_TIME_ZONE");
    expect(errorCode(() => getUtcOffsetMinutes(new Date(Number.NaN), "UTC"))).toBe(
      "INVALID_LOCAL_DATE_TIME",
    );
  });

  it.each([
    [0, "UTC+00:00"],
    [330, "UTC+05:30"],
    [-300, "UTC-05:00"],
    [660, "UTC+11:00"],
    [-570, "UTC-09:30"],
  ])("formatUtcOffset(%d) -> %s", (minutes, label) => {
    expect(formatUtcOffset(minutes)).toBe(label);
  });

  it("utcToZonedDateTime round-trips with zonedDateTimeToUtc", () => {
    for (const zone of ["America/New_York", "Europe/London", "Asia/Kolkata"]) {
      const local = utcToZonedDateTime(summer, zone);
      expect(zonedDateTimeToUtc(local.date, local.time, zone).utc).toBe(summer.toISOString());
    }
    expect(utcToZonedDateTime(winter, "Asia/Kolkata")).toEqual({ date: "2025-01-15", time: "19:30" });
    expect(utcToZonedDateTime(new Date("2025-01-15T05:00:00.000Z"), "America/New_York")).toEqual({
      date: "2025-01-15",
      time: "00:00",
    });
  });

  it("renders an instant in a zone", () => {
    // Intl separates time and AM/PM with a narrow no-break space in recent ICU versions.
    const plain = (text: string) => text.replace(/[  ]/g, " ");
    expect(plain(formatInTimeZone(winter, "America/New_York"))).toBe("Jan 15, 2025, 9:00 AM");
    expect(plain(formatInTimeZone(winter, "Asia/Kolkata"))).toBe("Jan 15, 2025, 7:30 PM");
    expect(formatDateInTimeZone(winter, "Asia/Kolkata", { dateStyle: "long" })).toBe(
      "January 15, 2025",
    );
    expect(plain(formatTimeInTimeZone(winter, "Europe/London"))).toBe("2:00 PM");
    expect(plain(formatWithZone(winter, "America/New_York"))).toBe(
      "Jan 15, 2025, 9:00 AM (America/New_York, UTC-05:00)",
    );
    expect(errorCode(() => formatInTimeZone(winter, "Nope/Zone"))).toBe("INVALID_TIME_ZONE");
  });
});
