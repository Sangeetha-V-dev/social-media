import { z } from "zod";

import { MEDIA_TYPES } from "@/lib/prediction/types";
import { uuidSchema } from "@/lib/validations/common";

/** Longest draft text looked at. Longer than any platform's limit. */
export const DRAFT_TEXT_MAX = 20_000;

/**
 * Input of `predictDraftAction`: what is known about a draft before it is published.
 *
 * The planned time is either `publishAt` (a UTC instant, from the composer's schedule) or
 * `localDateTime` (`YYYY-MM-DDTHH:mm` as typed into a date-time field, read in the workspace
 * time zone on the server). With neither, the current time is used.
 */
export const predictDraftSchema = z
  .object({
    socialAccountId: uuidSchema,
    text: z.string().max(DRAFT_TEXT_MAX, "The text is too long"),
    mediaType: z.enum(MEDIA_TYPES),
    publishAt: z.iso.datetime({ offset: true, error: "Use an ISO 8601 date and time" }).optional(),
    localDateTime: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Use a date and time")
      .optional(),
    /** Set when the post has a link attachment that is not in the text. */
    hasLink: z.boolean().optional(),
    /** The saved variant the estimate is for, so the real result can be compared later. */
    postVariantId: uuidSchema.optional(),
  })
  .refine((value) => !(value.publishAt && value.localDateTime), {
    path: ["localDateTime"],
    message: "Give the planned time once",
  });

export type PredictDraftInput = z.input<typeof predictDraftSchema>;

export const predictionAccountParamSchema = uuidSchema;
