import { TimeZoneError, utcToZonedDateTime, zonedDateTimeToUtc } from "@/lib/utils/timezone";

import type { CalendarRange, CalendarView } from "./types";

/**
 * Calendar date maths. Days are `YYYY-MM-DD` strings in the workspace time zone and are moved
 * with UTC arithmetic on the string only, so a daylight-saving change can never add or drop a
 * day. The instant a day starts at is asked from the time zone rules separately.
 * Pure and client-safe.
 */

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The calendar never loads more than this many days in one request. */
export const MAX_RANGE_DAYS = 42;

export function isDateString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === value && Number(match[1]) >= 1970;
}

function toUtcMs(date: string): number {
  const match = DATE_PATTERN.exec(date);
  if (!match) throw new RangeError(`Not a date: ${date}`);
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function fromUtcMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return fromUtcMs(toUtcMs(date) + days * DAY_MS);
}

/** First day of the month `months` away from the month of `date`. */
export function addMonthsToMonthStart(date: string, months: number): string {
  const start = new Date(toUtcMs(date));
  return fromUtcMs(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, 1));
}

export function startOfMonth(date: string): string {
  return addMonthsToMonthStart(date, 0);
}

export function endOfMonth(date: string): string {
  return addDays(addMonthsToMonthStart(date, 1), -1);
}

/** Monday of the week that contains `date`. */
export function startOfWeek(date: string): string {
  const weekday = new Date(toUtcMs(date)).getUTCDay(); // 0 = Sunday
  return addDays(date, -((weekday + 6) % 7));
}

export function daysBetween(first: string, last: string): string[] {
  const days: string[] = [];
  const count = Math.round((toUtcMs(last) - toUtcMs(first)) / DAY_MS);
  for (let offset = 0; offset <= count; offset += 1) days.push(addDays(first, offset));
  return days;
}

/** The day `instant` falls on in `timeZone`. */
export function dateInZone(instant: Date, timeZone: string): string {
  return utcToZonedDateTime(instant, timeZone).date;
}

/**
 * The instant a local day starts. Midnight does not exist on a day whose clocks jump forward
 * at 00:00 (some zones do that): the day then starts at the first time that does exist.
 */
export function startOfDayUtc(date: string, timeZone: string): Date {
  for (const time of ["00:00", "00:30", "01:00", "02:00", "03:00"]) {
    try {
      return zonedDateTimeToUtc(date, time, timeZone).instant;
    } catch (error) {
      if (error instanceof TimeZoneError && error.code === "NONEXISTENT_LOCAL_TIME") continue;
      throw error;
    }
  }
  throw new TimeZoneError("NONEXISTENT_LOCAL_TIME", `No start of day found for ${date} in ${timeZone}.`);
}

/**
 * The days a view shows and the UTC window to query for them.
 * - `month`: whole weeks (Monday to Sunday) that cover the month of `anchor` — 28 to 42 days;
 * - `week`: the Monday-to-Sunday week of `anchor`;
 * - `list`: the month of `anchor`, first to last day.
 *
 * The window runs from the start of the first day to the start of the day after the last one,
 * both in the workspace zone, so a day that is 23 or 25 hours long is covered exactly.
 */
export function getCalendarRange(view: CalendarView, anchor: string, timeZone: string): CalendarRange {
  if (!isDateString(anchor)) throw new RangeError(`Not a date: ${anchor}`);

  let firstDay: string;
  let lastDay: string;
  if (view === "week") {
    firstDay = startOfWeek(anchor);
    lastDay = addDays(firstDay, 6);
  } else if (view === "list") {
    firstDay = startOfMonth(anchor);
    lastDay = endOfMonth(anchor);
  } else {
    firstDay = startOfWeek(startOfMonth(anchor));
    lastDay = addDays(startOfWeek(endOfMonth(anchor)), 6);
  }

  const days = daysBetween(firstDay, lastDay);
  if (days.length > MAX_RANGE_DAYS) throw new RangeError("Calendar range is too long.");

  return {
    view,
    anchor,
    firstDay,
    lastDay,
    fromUtc: startOfDayUtc(firstDay, timeZone).toISOString(),
    toUtc: startOfDayUtc(addDays(lastDay, 1), timeZone).toISOString(),
    days,
  };
}

/** The anchor of the previous (-1) or next (+1) period of a view. */
export function shiftAnchor(view: CalendarView, anchor: string, direction: -1 | 1): string {
  return view === "week" ? addDays(anchor, 7 * direction) : addMonthsToMonthStart(anchor, direction);
}

/** `November 2026`, `Nov 2 – 8, 2026`. Formatted from the day strings, independent of the machine's zone. */
export function rangeTitle(range: Pick<CalendarRange, "view" | "anchor" | "firstDay" | "lastDay">): string {
  const utc = (date: string) => new Date(toUtcMs(date));
  if (range.view !== "week") {
    return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", year: "numeric" }).format(utc(range.anchor));
  }
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
  const year = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric" }).format(utc(range.lastDay));
  return `${day.format(utc(range.firstDay))} – ${day.format(utc(range.lastDay))}, ${year}`;
}

/** `Monday, November 30, 2026` for a day string. */
export function formatDay(date: string, style: "full" | "weekday" | "short" = "full"): string {
  const options: Intl.DateTimeFormatOptions =
    style === "full"
      ? { weekday: "long", month: "long", day: "numeric", year: "numeric" }
      : style === "weekday"
        ? { weekday: "short" }
        : { weekday: "short", month: "short", day: "numeric" };
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(new Date(toUtcMs(date)));
}

/** `9:30 AM` for a `HH:mm` wall-clock time. */
export function formatLocalTime(time: string): string {
  const [hour = "0", minute = "0"] = time.split(":");
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" }).format(
    new Date(Date.UTC(2000, 0, 1, Number(hour), Number(minute))),
  );
}

/** Day number of a day string, for the month grid. */
export function dayOfMonth(date: string): number {
  return new Date(toUtcMs(date)).getUTCDate();
}

/** True when both days are in the same calendar month. */
export function isSameMonth(a: string, b: string): boolean {
  return a.slice(0, 7) === b.slice(0, 7);
}
