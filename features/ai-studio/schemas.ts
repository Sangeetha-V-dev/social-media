import "server-only";

import { z } from "zod";

import {
  captionInputSchema,
  hashtagsInputSchema,
  ideasInputSchema,
  repurposeInputSchema,
  rewriteInputSchema,
} from "@/lib/ai/schemas";
import { uuidSchema, workspaceSlugSchema } from "@/lib/validations/common";

import { AI_FORM_LIMITS } from "./types";

/**
 * Input of the AI Server Actions: the workspace plus the input schema of the feature in
 * lib/ai/schemas.ts, so the length caps are the library's own. The feature function parses
 * its part again.
 */

const workspace = { workspaceSlug: workspaceSlugSchema };

export const generateCaptionsSchema = captionInputSchema.extend(workspace);
export const suggestHashtagsSchema = hashtagsInputSchema.extend(workspace);
export const rewriteContentSchema = rewriteInputSchema.extend(workspace);
export const repurposeContentSchema = repurposeInputSchema.extend(workspace);

/** `useTopPosts`: the server reads the texts of the workspace's own posts; none come from the browser. */
export const generateIdeasSchema = ideasInputSchema
  .omit({ topPosts: true })
  .extend({ ...workspace, useTopPosts: z.boolean().default(false) });

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isoDate = z
  .string()
  .regex(ISO_DATE, "Use a date")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "Use a real date");

const accountIds = z
  .array(uuidSchema)
  .min(1, "Select at least one account")
  .max(AI_FORM_LIMITS.targetPlatforms)
  .refine((ids) => new Set(ids).size === ids.length, "An account is listed twice");

/** Step 1 of a campaign: the plan. The platforms come from the accounts, read on the server. */
export const generateCampaignSchema = z
  .object({
    ...workspace,
    goal: z.string().trim().min(1, "Describe the goal of the campaign").max(AI_FORM_LIMITS.goalChars),
    startDate: isoDate,
    endDate: isoDate,
    postsPerWeek: z.number().int().min(1).max(7),
    accountIds,
    brandNotes: z.string().trim().max(AI_FORM_LIMITS.brandNotesChars).optional(),
  })
  .refine((value) => value.endDate >= value.startDate, {
    path: ["endDate"],
    message: "The end date must not be before the start date",
  });

/** Longest text of one draft. The platform limits were applied when the plan was generated. */
export const AI_DRAFT_TEXT_MAX = 10_000;
const DRAFT_THEME_MAX = 300;

/** Step 2 of a campaign: the user confirmed (and may have edited) the drafts to create. */
export const createCampaignDraftsSchema = z.object({
  ...workspace,
  generationId: uuidSchema,
  accountIds,
  drafts: z
    .array(
      z.object({
        date: isoDate,
        theme: z.string().trim().min(1).max(DRAFT_THEME_MAX),
        text: z.string().trim().min(1, "A draft has no text").max(AI_DRAFT_TEXT_MAX),
      }),
    )
    .min(1, "Select at least one draft")
    .max(AI_FORM_LIMITS.campaignPosts),
});

/** "Use in composer": one generated text becomes a draft post the user then edits. */
export const createDraftFromAiSchema = z.object({
  ...workspace,
  text: z.string().trim().min(1, "There is no text to use").max(AI_DRAFT_TEXT_MAX),
  generationId: uuidSchema.nullish(),
});

export type GenerateCaptionsInput = z.input<typeof generateCaptionsSchema>;
export type SuggestHashtagsInput = z.input<typeof suggestHashtagsSchema>;
export type RewriteContentInput = z.input<typeof rewriteContentSchema>;
export type RepurposeContentInput = z.input<typeof repurposeContentSchema>;
export type GenerateIdeasInput = z.input<typeof generateIdeasSchema>;
export type GenerateCampaignInput = z.input<typeof generateCampaignSchema>;
export type CreateCampaignDraftsInput = z.input<typeof createCampaignDraftsSchema>;
export type CreateDraftFromAiInput = z.input<typeof createDraftFromAiSchema>;
