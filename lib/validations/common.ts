import { z } from "zod";

import { PAGINATION, PASSWORD_MIN_LENGTH } from "@/config/limits";
import { isValidTimeZone } from "@/lib/utils/timezone";

/**
 * Zod schemas shared by more than one feature. Pure and client-safe, so forms can
 * reuse them; the server always validates again.
 */

export const uuidSchema = z.uuid("Invalid ID");

/** Same rule as the `workspaces.slug` constraint: `^[a-z0-9-]{3,40}$`. */
export const workspaceSlugSchema = z
  .string()
  .regex(/^[a-z0-9-]{3,40}$/, "Use 3 to 40 lower-case letters, numbers or hyphens");

/** Opaque keyset cursor: a base64url string (docs/API_DOCUMENTATION.md 2.4). */
export const cursorSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_-]+$/, "Invalid cursor");

/** Accepts a number or a numeric string (search params). Default 25, maximum 100. */
export const pageLimitSchema = z.coerce
  .number("Limit must be a number")
  .int("Limit must be a whole number")
  .min(1, "Limit must be at least 1")
  .max(PAGINATION.maxLimit, `Limit must be at most ${PAGINATION.maxLimit}`)
  .default(PAGINATION.defaultLimit);

export const paginationSchema = z.object({
  cursor: cursorSchema.optional(),
  limit: pageLimitSchema,
});

export type PageRequestDto = z.input<typeof paginationSchema>;
export type PageRequest = z.output<typeof paginationSchema>;
export type Page<T> = { items: T[]; nextCursor: string | null };

/** Trimmed and lower-cased. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "Email is too long")
  .pipe(z.email("Enter a valid email address"));

/**
 * Minimum 10 characters (docs/SECURITY_ARCHITECTURE.md section 3). Not trimmed: spaces are
 * valid in a password. The 72-byte ceiling is the bcrypt limit used by Supabase Auth;
 * longer input would be cut silently.
 */
export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters`)
  .refine((value) => new TextEncoder().encode(value).length <= 72, "Use at most 72 characters");

/** IANA time zone name known to the runtime, for example `Asia/Kolkata`. */
export const timeZoneSchema = z
  .string()
  .refine((value) => isValidTimeZone(value), "Unknown time zone");

/** Absolute `http:` or `https:` URL. Other schemes (`javascript:`, `data:`, `ftp:`) are refused. */
export const httpUrlSchema = z
  .string()
  .trim()
  .max(2048, "URL is too long")
  .pipe(z.httpUrl("Enter a valid http(s) URL"));
