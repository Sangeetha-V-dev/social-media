import "server-only";

import type { z } from "zod";

import type { PlatformId } from "@/config/platforms";

import { unexpectedResponseError } from "./errors";

/**
 * Validates a platform response before it is used. A mismatch becomes a `platform` error
 * (the platform changed its response, or sent an error page). With `commit`, the request
 * already created something, so the outcome is marked unknown instead of retried.
 */
export function parseResponse<Schema extends z.ZodType>(
  schema: Schema,
  json: unknown,
  context: { platform: PlatformId; endpoint: string; httpStatus?: number; commit?: boolean },
): z.output<Schema> {
  const result = schema.safeParse(json);
  if (!result.success) {
    throw unexpectedResponseError(context.platform, context.endpoint, context.httpStatus ?? null, {
      outcomeUnknown: context.commit === true,
    });
  }
  return result.data;
}

/** ISO-8601 or Meta's `2026-11-29T12:00:00+0000` form. Null when it is not a date. */
export function parseDate(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const normalised = typeof value === "string" ? value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2") : value;
  const date = new Date(normalised);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** `YYYY-MM-DD` of an instant, in UTC. */
export function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The UTC days from `since` (inclusive) to `until` (exclusive), as day-start instants. */
export function utcDays(since: Date, until: Date): Date[] {
  const days: Date[] = [];
  const cursor = new Date(Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate()));
  while (cursor.getTime() < until.getTime()) {
    days.push(new Date(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

/** A finite number from a number or numeric string; otherwise null ("not available"). */
export function toNumberOrNull(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return null;
}
