import { z } from "zod";

import { cursorSchema, uuidSchema, workspaceSlugSchema } from "@/lib/validations/common";

import {
  COMMENT_SENTIMENTS,
  COMMENT_STATUS_FILTERS,
  SENTIMENT_UNLABELLED,
  SETTABLE_COMMENT_STATUSES,
  type CommentFilters,
} from "./types";

/** The longest reply the form accepts. Each platform's own, lower limit is enforced by its API. */
export const COMMENT_REPLY_MAX_LENGTH = 2000;

const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);

/** A search param that is absent or unusable becomes `undefined` instead of an error page. */
const lenient = <Schema extends z.ZodType>(schema: Schema) =>
  z.preprocess(first, schema.optional().catch(undefined));

/** `/comments?account=&sentiment=&status=&cursor=&comment=` — all optional, all untrusted. */
export const commentSearchParamsSchema = z.object({
  account: lenient(uuidSchema),
  sentiment: lenient(z.enum([...COMMENT_SENTIMENTS, SENTIMENT_UNLABELLED])),
  status: lenient(z.enum(COMMENT_STATUS_FILTERS)),
  cursor: lenient(cursorSchema),
  comment: lenient(uuidSchema),
});

export type CommentSearchParams = z.output<typeof commentSearchParamsSchema>;

export function toCommentFilters(params: CommentSearchParams): CommentFilters {
  return { accountId: params.account, sentiment: params.sentiment, status: params.status };
}

export const commentFiltersSchema = z.object({
  accountId: uuidSchema.optional(),
  sentiment: z.enum([...COMMENT_SENTIMENTS, SENTIMENT_UNLABELLED]).optional(),
  status: z.enum(COMMENT_STATUS_FILTERS).optional(),
});

const base = { workspaceSlug: workspaceSlugSchema, commentId: uuidSchema };

export const replyToCommentSchema = z.object({
  ...base,
  text: z
    .string()
    .trim()
    .min(1, "Write a reply before you send it")
    .max(COMMENT_REPLY_MAX_LENGTH, `Use at most ${COMMENT_REPLY_MAX_LENGTH} characters`),
});

export const hideCommentSchema = z.object({ ...base, hidden: z.boolean() });

export const deleteCommentSchema = z.object(base);

export const assignCommentSchema = z.object({
  ...base,
  /** A member's user id, or null to clear the assignment. */
  assigneeId: uuidSchema.nullable(),
});

export const setCommentStatusSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  commentIds: z.array(uuidSchema).min(1, "Choose at least one comment").max(100, "Choose at most 100 comments"),
  status: z.enum(SETTABLE_COMMENT_STATUSES),
});

export type ReplyToCommentInput = z.input<typeof replyToCommentSchema>;
export type HideCommentInput = z.input<typeof hideCommentSchema>;
export type DeleteCommentInput = z.input<typeof deleteCommentSchema>;
export type AssignCommentInput = z.input<typeof assignCommentSchema>;
export type SetCommentStatusInput = z.input<typeof setCommentStatusSchema>;
