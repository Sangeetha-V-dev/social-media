/**
 * Display formatting with `Intl`. Pure and client-safe.
 *
 * Missing values (null, undefined, NaN, infinite) are shown as an em dash, never as 0:
 * a metric the platform did not report is not the same as a metric that is zero.
 */

export const MISSING_VALUE = "—";

export type MaybeNumber = number | null | undefined;

const DEFAULT_LOCALE = "en-US";

export function isMissing(value: MaybeNumber): value is null | undefined {
  return value === null || value === undefined || !Number.isFinite(value);
}

/** Runs `format` on a present value; returns the em dash for a missing one. */
export function formatMetric(value: MaybeNumber, format: (value: number) => string): string {
  return isMissing(value) ? MISSING_VALUE : format(value);
}

/** `1234567` -> `1,234,567`. */
export function formatNumber(value: MaybeNumber, locale: string = DEFAULT_LOCALE): string {
  return formatMetric(value, (present) => new Intl.NumberFormat(locale).format(present));
}

/** `12400` -> `12.4K`, `3200000` -> `3.2M`, `950` -> `950`. */
export function formatCompactNumber(value: MaybeNumber, locale: string = DEFAULT_LOCALE): string {
  return formatMetric(value, (present) =>
    new Intl.NumberFormat(locale, {
      notation: "compact",
      compactDisplay: "short",
      maximumFractionDigits: 1,
    }).format(present),
  );
}

export type PercentOptions = {
  locale?: string;
  /** Digits after the decimal point. Default 1. */
  maximumFractionDigits?: number;
  /** Show `+` on positive values, for changes between periods. Default false. */
  signed?: boolean;
};

/** Formats a RATIO as a percentage: `0.1234` -> `12.3%`, `1` -> `100%`. */
export function formatPercent(
  ratio: MaybeNumber,
  { locale = DEFAULT_LOCALE, maximumFractionDigits = 1, signed = false }: PercentOptions = {},
): string {
  return formatMetric(ratio, (present) =>
    new Intl.NumberFormat(locale, {
      style: "percent",
      maximumFractionDigits,
      signDisplay: signed ? "exceptZero" : "auto",
    }).format(present),
  );
}

const RELATIVE_UNITS: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 60 * 60],
  ["month", 30 * 24 * 60 * 60],
  ["week", 7 * 24 * 60 * 60],
  ["day", 24 * 60 * 60],
  ["hour", 60 * 60],
  ["minute", 60],
];

/**
 * `5 minutes ago`, `in 2 hours`, `yesterday`, `now`.
 * Pass `now` explicitly in Server Components so the result does not depend on a hidden clock.
 * A missing or invalid date gives the em dash.
 */
export function formatRelativeTime(
  date: Date | string | number | null | undefined,
  now: Date = new Date(),
  locale: string = DEFAULT_LOCALE,
): string {
  if (date === null || date === undefined) return MISSING_VALUE;
  const then = date instanceof Date ? date.getTime() : new Date(date).getTime();
  if (Number.isNaN(then) || Number.isNaN(now.getTime())) return MISSING_VALUE;

  const seconds = Math.round((then - now.getTime()) / 1000);
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  for (const [unit, unitSeconds] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= unitSeconds) {
      return formatter.format(Math.trunc(seconds / unitSeconds), unit);
    }
  }
  return Math.abs(seconds) < 10 ? formatter.format(0, "second") : formatter.format(seconds, "second");
}
