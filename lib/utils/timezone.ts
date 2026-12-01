/**
 * Time zone conversion with the built-in `Intl` API only (no date library).
 * Rules: docs/PROJECT_ARCHITECTURE.md section 6.4 ("Timezone management").
 *
 * Pure and client-safe. The authoritative conversion of a schedule time must still run
 * on the server: a browser's time zone data can differ from the server's.
 */

export type TimeZoneErrorCode =
  /** Not an IANA time zone name known to this runtime. */
  | "INVALID_TIME_ZONE"
  /** The date or time text is malformed or is not a real calendar date / clock time. */
  | "INVALID_LOCAL_DATE_TIME"
  /** The local time is skipped by a daylight-saving change (spring forward). */
  | "NONEXISTENT_LOCAL_TIME";

export class TimeZoneError extends Error {
  readonly code: TimeZoneErrorCode;

  constructor(code: TimeZoneErrorCode, message: string) {
    super(message);
    this.name = "TimeZoneError";
    this.code = code;
  }
}

export type ZonedInstant = {
  /** The UTC instant. */
  readonly instant: Date;
  /** `instant.toISOString()`, ready for a `timestamptz` column. */
  readonly utc: string;
  /** Offset from UTC at that instant, in minutes east of UTC (New York in winter: -300). */
  readonly offsetMinutes: number;
  /** The same offset as text, for example `UTC-05:00`. */
  readonly offsetLabel: string;
  /** True when the local time happens twice (fall back); `instant` is the first occurrence. */
  readonly ambiguous: boolean;
};

export type LocalDateTime = {
  /** `YYYY-MM-DD` */
  readonly date: string;
  /** `HH:mm` (24-hour) */
  readonly time: string;
};

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
const OFFSET_ZONE_PATTERN = /^[+-]\d/;
const DAY_MS = 24 * 60 * 60 * 1000;

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = partsFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      calendar: "gregory",
      numberingSystem: "latn",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    partsFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * True for an IANA time zone name this runtime knows (`Europe/London`, `Asia/Kolkata`, `UTC`).
 * Fixed-offset strings such as `+05:30` are refused: a schedule needs a zone with rules.
 */
export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== "string" || timeZone.length === 0 || timeZone.length > 64) return false;
  if (OFFSET_ZONE_PATTERN.test(timeZone) || timeZone.trim() !== timeZone) return false;
  try {
    getPartsFormatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

function assertTimeZone(timeZone: string): void {
  if (!isValidTimeZone(timeZone)) {
    throw new TimeZoneError("INVALID_TIME_ZONE", "Unknown time zone.");
  }
}

function assertInstant(instant: Date): void {
  if (!(instant instanceof Date) || Number.isNaN(instant.getTime())) {
    throw new TimeZoneError("INVALID_LOCAL_DATE_TIME", "Invalid date.");
  }
}

type WallClock = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

function readWallClock(epochMs: number, timeZone: string): WallClock {
  const fields: Record<string, number> = {};
  for (const part of getPartsFormatter(timeZone).formatToParts(new Date(epochMs))) {
    if (part.type !== "literal") fields[part.type] = Number(part.value);
  }
  return {
    year: fields.year ?? Number.NaN,
    month: fields.month ?? Number.NaN,
    day: fields.day ?? Number.NaN,
    hour: fields.hour ?? Number.NaN,
    minute: fields.minute ?? Number.NaN,
    second: fields.second ?? Number.NaN,
  };
}

/** Wall-clock fields read as if they were UTC, in epoch milliseconds. */
function wallClockAsUtc(clock: WallClock): number {
  return Date.UTC(clock.year, clock.month - 1, clock.day, clock.hour, clock.minute, clock.second);
}

function offsetMsAt(epochMs: number, timeZone: string): number {
  const wholeSeconds = Math.floor(epochMs / 1000) * 1000;
  return wallClockAsUtc(readWallClock(wholeSeconds, timeZone)) - wholeSeconds;
}

/** Offset from UTC of `timeZone` at `instant`, in minutes east of UTC. */
export function getUtcOffsetMinutes(instant: Date, timeZone: string): number {
  assertTimeZone(timeZone);
  assertInstant(instant);
  return offsetMsAt(instant.getTime(), timeZone) / 60_000;
}

/** `330` -> `UTC+05:30`, `-300` -> `UTC-05:00`, `0` -> `UTC+00:00`. */
export function formatUtcOffset(offsetMinutes: number): string {
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absolute = Math.abs(Math.round(offsetMinutes));
  const hours = String(Math.floor(absolute / 60)).padStart(2, "0");
  const minutes = String(absolute % 60).padStart(2, "0");
  return `UTC${sign}${hours}:${minutes}`;
}

function parseLocal(localDate: string, localTime: string): number {
  const dateMatch = typeof localDate === "string" ? DATE_PATTERN.exec(localDate) : null;
  const timeMatch = typeof localTime === "string" ? TIME_PATTERN.exec(localTime) : null;
  if (!dateMatch || !timeMatch) {
    throw new TimeZoneError(
      "INVALID_LOCAL_DATE_TIME",
      "Expected a date as YYYY-MM-DD and a time as HH:mm.",
    );
  }
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3] ?? "0");

  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(asUtc);
  const real =
    year >= 1970 &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59 &&
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day;
  if (!real) {
    throw new TimeZoneError("INVALID_LOCAL_DATE_TIME", "That date or time does not exist.");
  }
  return asUtc;
}

/**
 * Converts a local date and time in an IANA zone to the UTC instant.
 *
 * - A local time skipped by a daylight-saving change throws `NONEXISTENT_LOCAL_TIME`.
 * - A local time that happens twice resolves to the FIRST occurrence and sets `ambiguous`.
 * - The returned offset is the exact UTC offset at that instant, for the confirmation screen.
 *
 * @param localDate `YYYY-MM-DD`
 * @param localTime `HH:mm` or `HH:mm:ss` (24-hour)
 */
export function zonedDateTimeToUtc(
  localDate: string,
  localTime: string,
  timeZone: string,
): ZonedInstant {
  assertTimeZone(timeZone);
  const localAsUtc = parseLocal(localDate, localTime);

  // The offsets in force a day before and a day after cover both sides of any single
  // transition near the requested time. Each candidate offset gives one candidate instant;
  // a candidate is real only if the zone shows the requested wall clock at that instant.
  const candidateOffsets = new Set([
    offsetMsAt(localAsUtc - DAY_MS, timeZone),
    offsetMsAt(localAsUtc, timeZone),
    offsetMsAt(localAsUtc + DAY_MS, timeZone),
  ]);
  const matches: number[] = [];
  for (const offset of candidateOffsets) {
    const candidate = localAsUtc - offset;
    if (offsetMsAt(candidate, timeZone) === offset) matches.push(candidate);
  }
  matches.sort((a, b) => a - b);

  const first = matches[0];
  if (first === undefined) {
    throw new TimeZoneError(
      "NONEXISTENT_LOCAL_TIME",
      `${localTime} on ${localDate} does not exist in ${timeZone} because the clocks change. Choose another time.`,
    );
  }

  const instant = new Date(first);
  const offsetMinutes = offsetMsAt(first, timeZone) / 60_000;
  return {
    instant,
    utc: instant.toISOString(),
    offsetMinutes,
    offsetLabel: formatUtcOffset(offsetMinutes),
    ambiguous: matches.length > 1,
  };
}

/** The wall-clock date and time that `timeZone` shows at `instant`. */
export function utcToZonedDateTime(instant: Date, timeZone: string): LocalDateTime {
  assertTimeZone(timeZone);
  assertInstant(instant);
  const clock = readWallClock(instant.getTime(), timeZone);
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return {
    date: `${pad(clock.year, 4)}-${pad(clock.month)}-${pad(clock.day)}`,
    time: `${pad(clock.hour)}:${pad(clock.minute)}`,
  };
}

export type ZonedFormatOptions = {
  /** BCP 47 locale. Default `en-US`. */
  locale?: string;
  dateStyle?: "full" | "long" | "medium" | "short";
  timeStyle?: "full" | "long" | "medium" | "short";
};

/** Date and time of `instant` in `timeZone`, for example `Mar 9, 2025, 3:30 AM`. */
export function formatInTimeZone(
  instant: Date,
  timeZone: string,
  { locale = "en-US", dateStyle = "medium", timeStyle = "short" }: ZonedFormatOptions = {},
): string {
  assertTimeZone(timeZone);
  assertInstant(instant);
  return new Intl.DateTimeFormat(locale, { timeZone, dateStyle, timeStyle }).format(instant);
}

/** Date only, for example `Mar 9, 2025`. */
export function formatDateInTimeZone(
  instant: Date,
  timeZone: string,
  { locale = "en-US", dateStyle = "medium" }: Omit<ZonedFormatOptions, "timeStyle"> = {},
): string {
  assertTimeZone(timeZone);
  assertInstant(instant);
  return new Intl.DateTimeFormat(locale, { timeZone, dateStyle }).format(instant);
}

/** Time only, for example `3:30 AM`. */
export function formatTimeInTimeZone(
  instant: Date,
  timeZone: string,
  { locale = "en-US", timeStyle = "short" }: Omit<ZonedFormatOptions, "dateStyle"> = {},
): string {
  assertTimeZone(timeZone);
  assertInstant(instant);
  return new Intl.DateTimeFormat(locale, { timeZone, timeStyle }).format(instant);
}

/**
 * Date, time, zone name and exact offset, for confirmation screens:
 * `Nov 2, 2025, 1:30 AM (America/New_York, UTC-04:00)`.
 */
export function formatWithZone(
  instant: Date,
  timeZone: string,
  options: ZonedFormatOptions = {},
): string {
  const offset = formatUtcOffset(getUtcOffsetMinutes(instant, timeZone));
  return `${formatInTimeZone(instant, timeZone, options)} (${timeZone}, ${offset})`;
}
