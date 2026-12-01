import { z } from "zod";

import { uuidSchema, workspaceSlugSchema } from "@/lib/validations/common";
import { isValidTimeZone } from "@/lib/utils/timezone";

import { CALENDAR_STATUSES, CALENDAR_VIEWS } from "./types";

/** Zod schemas of the scheduler's Server Actions, page parameters and Realtime payloads. */

const LOCAL_DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/;
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DDTHH:mm` as typed by the user: a wall-clock time, NOT an instant. */
export const localDateTimeSchema = z
  .string("Choose a date and a time")
  .regex(LOCAL_DATE_TIME, "Choose a date and a time");

export const scheduleTimeZoneSchema = z
  .string("Choose a time zone")
  .refine((value) => isValidTimeZone(value), "Unknown time zone");

export const schedulePostSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  postId: uuidSchema,
  localDateTime: localDateTimeSchema,
  timezone: scheduleTimeZoneSchema,
});
export type SchedulePostInput = z.input<typeof schedulePostSchema>;

export const postActionSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  postId: uuidSchema,
});
export type PostActionInput = z.input<typeof postActionSchema>;

export const variantActionSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  variantId: uuidSchema,
});
export type VariantActionInput = z.input<typeof variantActionSchema>;

export const resolveVerificationSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  variantId: uuidSchema,
  resolution: z.enum(["published", "retry"], "Choose what happened"),
  /** Optional link to the live post. Only http(s). */
  externalPostUrl: z
    .string()
    .trim()
    .max(2000, "The link is too long")
    .refine((value) => value === "" || /^https:\/\/[^\s]+$/i.test(value), "Enter a link that starts with https://")
    .optional(),
});
export type ResolveVerificationInput = z.input<typeof resolveVerificationSchema>;

/** Splits a validated `YYYY-MM-DDTHH:mm`. */
export function splitLocalDateTime(value: string): { date: string; time: string } {
  const match = LOCAL_DATE_TIME.exec(value);
  return { date: match?.[1] ?? "", time: match?.[2] ?? "" };
}

// --- Calendar page parameters (untrusted query string) ---------------------------------------

/** Invalid values fall back to "not set" instead of failing the page. */
export const calendarParamsSchema = z.object({
  view: z.enum(CALENDAR_VIEWS).optional().catch(undefined),
  date: z.string().regex(LOCAL_DATE).optional().catch(undefined),
  account: uuidSchema.optional().catch(undefined),
  status: z.enum(CALENDAR_STATUSES).optional().catch(undefined),
});
export type CalendarParams = z.output<typeof calendarParamsSchema>;

// --- Realtime payloads (ids and status only; never rendered) ---------------------------------

export const postStatusChangedSchema = z.object({ id: z.string().min(1), status: z.string().min(1) });
export const variantStatusChangedSchema = z.object({
  id: z.string().min(1),
  post_id: z.string().min(1),
  status: z.string().min(1),
});
