import { z } from "zod";

import { uuidSchema, workspaceSlugSchema } from "@/lib/validations/common";

import type { AnalyticsRange } from "./types";

/**
 * Date range and account filter of the analytics page and of the CSV export.
 * Pure and client-safe. Days are UTC days, like `analytics_snapshots.snapshot_date`.
 */

export const DEFAULT_RANGE_DAYS = 28;
/** Longest range the page and the export accept (the database function allows 731). */
export const MAX_RANGE_DAYS = 366;
export const MAX_FILTER_ACCOUNTS = 50;
export const RANGE_PRESET_DAYS = [7, 28, 90] as const;

const DAY_MS = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function toUtcMs(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`);
}

/** True for a real calendar day written as `YYYY-MM-DD`. */
export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const ms = toUtcMs(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function utcDay(instant: Date): string {
  return instant.toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return utcDay(new Date(toUtcMs(date) + days * DAY_MS));
}

/** Number of days in an inclusive range: `2026-11-01` to `2026-11-01` is 1. */
export function rangeLength(range: AnalyticsRange): number {
  return Math.round((toUtcMs(range.to) - toUtcMs(range.from)) / DAY_MS) + 1;
}

/** Every day of an inclusive range, oldest first. */
export function daysInRange(range: AnalyticsRange): string[] {
  const length = Math.max(0, Math.min(rangeLength(range), MAX_RANGE_DAYS));
  return Array.from({ length }, (_, index) => addDays(range.from, index));
}

/** The last `days` days ending today (UTC). */
export function presetRange(days: number, now: Date): AnalyticsRange {
  const to = utcDay(now);
  return { from: addDays(to, -(days - 1)), to };
}

export function defaultRange(now: Date): AnalyticsRange {
  return presetRange(DEFAULT_RANGE_DAYS, now);
}

const DAY_LABEL = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

/** `Nov 1, 2026 – Nov 28, 2026 (UTC days)`, for chart descriptions and captions. */
export function formatRangeLabel(range: AnalyticsRange): string {
  const from = DAY_LABEL.format(new Date(toUtcMs(range.from)));
  const to = DAY_LABEL.format(new Date(toUtcMs(range.to)));
  return range.from === range.to ? `${from} (UTC day)` : `${from} – ${to} (UTC days)`;
}

export const isoDateSchema =z.string().refine(isIsoDate, "Use a date as YYYY-MM-DD");

const rangeShape = { from: isoDateSchema, to: isoDateSchema };

function checkRange(range: AnalyticsRange, ctx: z.RefinementCtx): void {
  const length = rangeLength(range);
  if (length < 1) {
    ctx.addIssue({ code: "custom", path: ["to"], message: "The end date is before the start date" });
  } else if (length > MAX_RANGE_DAYS) {
    ctx.addIssue({
      code: "custom",
      path: ["to"],
      message: `Choose a range of at most ${MAX_RANGE_DAYS} days`,
    });
  }
}

export const analyticsRangeSchema = z.object(rangeShape).superRefine(checkRange);

/**
 * Account filter: a comma-separated string (`a,b`), a repeated parameter (`[a, b]`) or
 * nothing. Gives a list of distinct UUIDs; empty = every account.
 */
export const accountIdsSchema = z
  .preprocess(
    (value) => {
      if (value === undefined || value === null || value === "") return [];
      const parts = Array.isArray(value) ? value : [value];
      return parts.flatMap((part) => (typeof part === "string" ? part.split(",") : [part])).filter((part) => part !== "");
    },
    z.array(uuidSchema).max(MAX_FILTER_ACCOUNTS, `Choose at most ${MAX_FILTER_ACCOUNTS} accounts`),
  )
  .transform((ids) => [...new Set(ids.map((id) => id.toLowerCase()))]);

export type AnalyticsFilters = {
  range: AnalyticsRange;
  accountIds: string[];
  /** True when the address carried a range or an account filter that could not be used. */
  corrected: boolean;
};

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Filters of the analytics PAGE, from its search params. A page address is typed by
 * people and kept in bookmarks, so bad input falls back to the default instead of failing:
 * `corrected` tells the page to say so.
 */
export function parseAnalyticsSearchParams(searchParams: SearchParams, now: Date): AnalyticsFilters {
  const from = first(searchParams.from);
  const to = first(searchParams.to);
  const hasRange = from !== undefined || to !== undefined;
  const parsedRange = analyticsRangeSchema.safeParse({ from, to });
  const parsedAccounts = accountIdsSchema.safeParse(searchParams.accounts);

  return {
    range: parsedRange.success ? parsedRange.data : defaultRange(now),
    accountIds: parsedAccounts.success ? parsedAccounts.data : [],
    corrected: (hasRange && !parsedRange.success) || !parsedAccounts.success,
  };
}

/** Query of `GET /api/exports/analytics`. Strict: bad input is refused with 400. */
export const analyticsExportQuerySchema = z
  .object({
    workspace: workspaceSlugSchema,
    ...rangeShape,
    accounts: accountIdsSchema,
    format: z.literal("csv").default("csv"),
  })
  .superRefine(checkRange);

export type AnalyticsExportQuery = z.output<typeof analyticsExportQuerySchema>;

export const ANALYTICS_EXPORT_PATH = "/api/exports/analytics";

/** Address of the CSV export for a selection. */
export function analyticsExportUrl(workspaceSlug: string, range: AnalyticsRange, accountIds: readonly string[]): string {
  const params = new URLSearchParams({ workspace: workspaceSlug, from: range.from, to: range.to, format: "csv" });
  if (accountIds.length > 0) params.set("accounts", accountIds.join(","));
  return `${ANALYTICS_EXPORT_PATH}?${params.toString()}`;
}

/** Search params of the analytics page for a selection (for `routes.workspace(slug).analytics(query)`). */
export function analyticsPageQuery(range: AnalyticsRange, accountIds: readonly string[]): Record<string, string | undefined> {
  return {
    from: range.from,
    to: range.to,
    accounts: accountIds.length > 0 ? accountIds.join(",") : undefined,
  };
}
