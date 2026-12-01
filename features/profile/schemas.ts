import { z } from "zod";

import { THEMES } from "@/lib/utils/theme";
import { timeZoneSchema } from "@/lib/validations/common";

/**
 * Zod schemas of the profile feature. Pure and client-safe; the Server Actions always
 * validate with them again.
 */

export const themeSchema = z.enum(THEMES, "Choose light, dark or system");

export const updateProfileSchema = z.object({
  fullName: z
    .string("Enter your name")
    .trim()
    .min(1, "Enter your name")
    .max(120, "Use at most 120 characters"),
  timezone: timeZoneSchema,
  theme: themeSchema,
});

export const updateThemeSchema = z.object({ theme: themeSchema });

export type UpdateProfileInput = z.input<typeof updateProfileSchema>;
export type UpdateThemeInput = z.input<typeof updateThemeSchema>;
