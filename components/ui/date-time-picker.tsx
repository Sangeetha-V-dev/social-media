"use client";

import { ChevronLeft, ChevronRight, Globe } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { cn } from "@/lib/utils/cn";

import { IconButton } from "./icon-button";
import { Input } from "./input";
import { focusRing } from "./styles";

/* ------------------------------------------------------------------ */
/* Pure date helpers: `YYYY-MM-DD` strings, UTC maths, no local time.  */
/* ------------------------------------------------------------------ */

const DAY_MS = 86_400_000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

type DateParts = { year: number; month: number; day: number };

function pad(value: number, length: number): string {
  return String(value).padStart(length, "0");
}

function formatParts(year: number, month: number, day: number): string {
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

function parseParts(value: string): DateParts | null {
  const match = DATE_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  // Date.UTC maps years 0-99 to 1900-1999, so those fail the round trip below.
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function requireParts(value: string): DateParts {
  const parts = parseParts(value);
  if (!parts) throw new RangeError(`Invalid date string: "${value}". Expected YYYY-MM-DD.`);
  return parts;
}

function toUtcMs(value: string): number {
  const { year, month, day } = requireParts(value);
  return Date.UTC(year, month - 1, day);
}

function fromUtcMs(ms: number): string {
  const utc = new Date(ms);
  return formatParts(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate());
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function startOfMonth(date: string): string {
  const { year, month } = requireParts(date);
  return formatParts(year, month, 1);
}

function endOfMonth(date: string): string {
  const { year, month } = requireParts(date);
  return formatParts(year, month, daysInMonth(year, month));
}

/** True for a real calendar day written as `YYYY-MM-DD` (years 0100-9999). */
export function isValidDateString(value: string): boolean {
  return parseParts(value) !== null;
}

export function addDays(date: string, days: number): string {
  return fromUtcMs(toUtcMs(date) + days * DAY_MS);
}

/** Moves by whole months and clamps the day (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(date: string, months: number): string {
  const { year, month, day } = requireParts(date);
  const total = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(total / 12);
  const nextMonth = total - nextYear * 12 + 1;
  return formatParts(nextYear, nextMonth, Math.min(day, daysInMonth(nextYear, nextMonth)));
}

/** First day of the week that contains `date`. Weeks start on Monday (1) by default. */
export function startOfWeek(date: string, weekStartsOn: 0 | 1 = 1): string {
  const weekday = new Date(toUtcMs(date)).getUTCDay();
  return addDays(date, -((weekday - weekStartsOn + 7) % 7));
}

/**
 * Full weeks that cover the month of `month` (any day in it): 5 or 6 rows of
 * 7 days, including the leading and trailing days of the neighbour months.
 */
export function monthGrid(month: string, weekStartsOn: 0 | 1 = 1): string[][] {
  const last = endOfMonth(month);
  const rows: string[][] = [];
  let rowStart = startOfWeek(startOfMonth(month), weekStartsOn);
  // A 28-day February that starts on the first weekday needs only 4 rows; a fifth keeps the height steady.
  while (rows.length < 5 || rowStart <= last) {
    const start = rowStart;
    rows.push(Array.from({ length: 7 }, (_, index) => addDays(start, index)));
    rowStart = addDays(start, 7);
  }
  return rows;
}

/* ------------------------------------------------------------------ */
/* Formatting: fixed locale and UTC, so output never depends on the    */
/* machine's zone (server render and hydration agree).                 */
/* ------------------------------------------------------------------ */

const monthYearFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "long",
  year: "numeric",
});
const monthFormat = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long" });
const weekdayLongFormat = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" });
const weekdayShortFormat = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" });

/** "Monday, 9 March 2026" */
function formatFullDate(date: string): string {
  const { year, day } = requireParts(date);
  const utc = new Date(toUtcMs(date));
  return `${weekdayLongFormat.format(utc)}, ${day} ${monthFormat.format(utc)} ${year}`;
}

/* ------------------------------------------------------------------ */
/* Component                                                           */
/* ------------------------------------------------------------------ */

const WEEK_STARTS_ON = 1;
/** Used only when both `value.date` and `today` are not valid dates. */
const FALLBACK_DATE = "2000-01-01";

export type DateTimeValue = {
  /** `YYYY-MM-DD`, or "" when nothing is chosen. */
  date: string;
  /** `HH:mm` (24-hour), or "". */
  time: string;
};

export type DateTimePickerProps = {
  value: DateTimeValue;
  onChange: (value: DateTimeValue) => void;
  /** IANA zone the value is meant in. Always rendered as visible text next to the time input. */
  timeZone: string;
  /** Optional extra text after the zone name, e.g. "UTC+05:30". */
  timeZoneHint?: string;
  /** `YYYY-MM-DD` of "today" in that zone (computed by the caller on the server). Marked in the grid; also the initial month when `value.date` is empty. */
  today: string;
  /** Days before this `YYYY-MM-DD` are disabled (not selectable, `aria-disabled`). */
  minDate?: string;
  /** Days after this are disabled. */
  maxDate?: string;
  disabled?: boolean;
  /** Error text shown under the control and wired with aria-describedby / aria-invalid. */
  error?: string | null;
  /** Accessible name of the group. Default "Date and time". */
  label?: string;
  className?: string;
};

/**
 * Inline date grid + time input + timezone label (UI guidelines section 6).
 * The date grid follows the WAI-ARIA date picker grid pattern. "Today" comes
 * from the `today` prop, never from the clock of the browser.
 */
export function DateTimePicker({
  value,
  onChange,
  timeZone,
  timeZoneHint,
  today,
  minDate,
  maxDate,
  disabled = false,
  error,
  label = "Date and time",
  className,
}: DateTimePickerProps) {
  const baseId = useId();
  const headingId = `${baseId}-month`;
  const timeId = `${baseId}-time`;
  const zoneId = `${baseId}-zone`;
  const errorId = `${baseId}-error`;

  const selected = isValidDateString(value.date) ? value.date : null;
  const todayDate = isValidDateString(today) ? today : null;
  const validMin = minDate !== undefined && isValidDateString(minDate) ? minDate : null;
  const validMax = maxDate !== undefined && isValidDateString(maxDate) ? maxDate : null;
  // An impossible range (min after max) is ignored rather than disabling every day silently.
  const rangeOk = validMin === null || validMax === null || validMin <= validMax;
  const min = rangeOk ? validMin : null;
  const max = rangeOk ? validMax : null;

  const [shownMonth, setShownMonth] = useState(() =>
    startOfMonth(selected ?? todayDate ?? FALLBACK_DATE),
  );
  const [focusedDay, setFocusedDay] = useState<string | null>(null);

  // The shown month follows `value.date` when the parent changes it (state derived during render).
  const [syncedDate, setSyncedDate] = useState(value.date);
  if (value.date !== syncedDate) {
    setSyncedDate(value.date);
    if (selected) {
      setShownMonth(startOfMonth(selected));
      setFocusedDay(selected);
    }
  }

  const gridRef = useRef<HTMLDivElement>(null);
  /** Set by keyboard moves and selection: the day cell to focus once it is rendered. */
  const focusRequest = useRef<string | null>(null);

  useEffect(() => {
    const date = focusRequest.current;
    if (!date) return;
    focusRequest.current = null;
    gridRef.current?.querySelector<HTMLElement>(`[data-date="${date}"]`)?.focus();
  });

  const weeks = monthGrid(shownMonth, WEEK_STARTS_ON);
  const visibleDays = weeks.flat();
  const monthEnd = endOfMonth(shownMonth);

  function isOutOfRange(date: string): boolean {
    return (min !== null && date < min) || (max !== null && date > max);
  }

  function clamp(date: string): string {
    if (min !== null && date < min) return min;
    if (max !== null && date > max) return max;
    return date;
  }

  function firstEnabledDayOfMonth(): string {
    const inMonth = visibleDays.filter((day) => day >= shownMonth && day <= monthEnd);
    return inMonth.find((day) => !isOutOfRange(day)) ?? shownMonth;
  }

  // Roving tabindex: the focused day, else the selected day, else today, else the first enabled day.
  const tabbableDay =
    [focusedDay, selected, todayDate].find(
      (day): day is string => day != null && visibleDays.includes(day) && !isOutOfRange(day),
    ) ?? firstEnabledDayOfMonth();

  function showMonth(month: string) {
    setShownMonth(startOfMonth(month));
    setFocusedDay(null);
  }

  function moveFocus(date: string) {
    const next = clamp(date);
    focusRequest.current = next;
    setFocusedDay(next);
    setShownMonth(startOfMonth(next));
  }

  function selectDay(date: string) {
    if (disabled || isOutOfRange(date)) return;
    focusRequest.current = date;
    setFocusedDay(date);
    setShownMonth(startOfMonth(date));
    onChange({ date, time: value.time });
  }

  function handleGridKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled) return;
    const cell =
      event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-date]") : null;
    const current = cell?.dataset.date ?? tabbableDay;

    let next: string | null = null;
    switch (event.key) {
      case "ArrowLeft":
        next = addDays(current, -1);
        break;
      case "ArrowRight":
        next = addDays(current, 1);
        break;
      case "ArrowUp":
        next = addDays(current, -7);
        break;
      case "ArrowDown":
        next = addDays(current, 7);
        break;
      case "Home":
        next = startOfWeek(current, WEEK_STARTS_ON);
        break;
      case "End":
        next = addDays(startOfWeek(current, WEEK_STARTS_ON), 6);
        break;
      case "PageUp":
        next = addMonths(current, event.shiftKey ? -12 : -1);
        break;
      case "PageDown":
        next = addMonths(current, event.shiftKey ? 12 : 1);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        selectDay(current);
        return;
      default:
        return;
    }

    event.preventDefault();
    moveFocus(next);
  }

  const weekdays = (weeks[0] ?? []).map((day) => {
    const utc = new Date(toUtcMs(day));
    return { short: weekdayShortFormat.format(utc), long: weekdayLongFormat.format(utc) };
  });

  return (
    <div
      role="group"
      aria-label={label}
      aria-describedby={error ? errorId : undefined}
      aria-disabled={disabled || undefined}
      className={cn("flex w-full max-w-sm min-w-0 flex-col gap-3", className)}
    >
      <div className="flex items-center justify-between gap-2">
        <IconButton
          aria-label="Previous month"
          disabled={disabled}
          onClick={() => showMonth(addMonths(shownMonth, -1))}
        >
          <ChevronLeft aria-hidden="true" />
        </IconButton>
        <h3 id={headingId} aria-live="polite" className="text-sm font-semibold text-text">
          {monthYearFormat.format(new Date(toUtcMs(shownMonth)))}
        </h3>
        <IconButton
          aria-label="Next month"
          disabled={disabled}
          onClick={() => showMonth(addMonths(shownMonth, 1))}
        >
          <ChevronRight aria-hidden="true" />
        </IconButton>
      </div>

      <div
        ref={gridRef}
        role="grid"
        aria-labelledby={headingId}
        onKeyDown={handleGridKeyDown}
        className="flex flex-col gap-1"
      >
        <div role="row" className="grid grid-cols-7 gap-1">
          {weekdays.map((weekday) => (
            <div
              key={weekday.long}
              role="columnheader"
              className="flex h-6 items-center justify-center text-xs font-medium text-muted"
            >
              <abbr aria-hidden="true" title={weekday.long} className="no-underline">
                {weekday.short}
              </abbr>
              <span className="sr-only">{weekday.long}</span>
            </div>
          ))}
        </div>

        {weeks.map((week) => (
          <div key={week[0]} role="row" className="grid grid-cols-7 gap-1">
            {week.map((day) => {
              const isSelected = day === selected;
              const isToday = day === todayDate;
              const isDisabled = disabled || isOutOfRange(day);
              const inMonth = day >= shownMonth && day <= monthEnd;

              return (
                <div
                  key={day}
                  role="gridcell"
                  data-date={day}
                  tabIndex={!disabled && day === tabbableDay ? 0 : -1}
                  aria-label={formatFullDate(day)}
                  aria-selected={isSelected}
                  aria-current={isToday ? "date" : undefined}
                  aria-disabled={isDisabled || undefined}
                  onClick={() => selectDay(day)}
                  // A disabled day must not take focus from a pointer either.
                  onMouseDown={isDisabled ? (event) => event.preventDefault() : undefined}
                  className={cn(
                    "relative flex h-9 min-w-6 items-center justify-center rounded-control text-sm tabular-nums select-none motion-safe:transition-colors motion-safe:duration-150",
                    focusRing,
                    isDisabled ? "cursor-not-allowed line-through opacity-50" : "cursor-pointer",
                    isSelected
                      ? "bg-primary font-semibold text-primary-fg"
                      : inMonth
                        ? "text-text"
                        : "text-muted",
                    !isDisabled && (isSelected ? "hover:bg-primary-hover" : "hover:bg-surface-2"),
                    isToday && "font-semibold",
                  )}
                >
                  {Number(day.slice(8))}
                  {isToday ? (
                    // Marks today without relying on colour.
                    <span
                      aria-hidden="true"
                      className="absolute bottom-1 left-1/2 size-1 -translate-x-1/2 rounded-full bg-current"
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={timeId} className="text-sm font-medium text-text">
            Time
          </label>
          <Input
            id={timeId}
            type="time"
            step={60}
            value={value.time}
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${zoneId} ${errorId}` : zoneId}
            onChange={(event) => onChange({ date: value.date, time: event.target.value })}
            className="w-32"
          />
        </div>
        <p id={zoneId} className="flex min-h-9 min-w-0 items-center gap-1.5 text-sm text-muted">
          <Globe aria-hidden="true" className="size-4 shrink-0" />
          <span className="sr-only">Time zone:</span>
          <span className="break-all">{timeZone}</span>
          {timeZoneHint ? <span className="whitespace-nowrap">{timeZoneHint}</span> : null}
        </p>
      </div>

      {error ? (
        <p id={errorId} className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
