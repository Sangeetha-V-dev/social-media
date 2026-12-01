import { z } from "zod";

import { uuidSchema, workspaceSlugSchema } from "@/lib/validations/common";

import { SUGGESTION_TEXT_MAX } from "./types";

const TONES = ["friendly", "professional", "playful", "bold", "informative", "inspirational"] as const;

const base = { workspaceSlug: workspaceSlugSchema, tone: z.enum(TONES).optional() };

/** A reply draft for one comment, or for the last message a person sent in a conversation. */
export const suggestReplySchema = z.discriminatedUnion("targetType", [
  z.object({ ...base, targetType: z.literal("comment"), commentId: uuidSchema }),
  z.object({ ...base, targetType: z.literal("message"), conversationId: uuidSchema }),
]);

export const approveSuggestionSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  suggestionId: uuidSchema,
  /** The reviewer's edited text. Left out: the suggested text is sent as it is. */
  finalText: z
    .string()
    .trim()
    .min(1, "Write the reply before you approve it")
    .max(SUGGESTION_TEXT_MAX, `Use at most ${SUGGESTION_TEXT_MAX} characters`)
    .optional(),
});

export const rejectSuggestionSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  suggestionId: uuidSchema,
});

export type SuggestReplyInput = z.input<typeof suggestReplySchema>;
export type ApproveSuggestionInput = z.input<typeof approveSuggestionSchema>;
export type RejectSuggestionInput = z.input<typeof rejectSuggestionSchema>;
