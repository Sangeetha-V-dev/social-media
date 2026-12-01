import { z } from "zod";

import { cursorSchema, uuidSchema, workspaceSlugSchema } from "@/lib/validations/common";

import { CONVERSATION_STATUSES, type ConversationFilters } from "./types";

/** The longest message the form accepts. Each platform's own limit is checked as well. */
export const MESSAGE_MAX_LENGTH = 2000;

/** Size of `text` in the unit the platform counts (Instagram: UTF-8 bytes; Messenger: characters). */
export function measureMessage(text: string, unit: "bytes" | "characters"): number {
  return unit === "bytes" ? new TextEncoder().encode(text).length : Array.from(text).length;
}

const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);

const lenient = <Schema extends z.ZodType>(schema: Schema) =>
  z.preprocess(first, schema.optional().catch(undefined));

/** `/inbox?status=&account=&cursor=` — all optional, all untrusted. */
export const inboxSearchParamsSchema = z.object({
  status: lenient(z.enum(CONVERSATION_STATUSES)),
  account: lenient(uuidSchema),
  cursor: lenient(cursorSchema),
});

export type InboxSearchParams = z.output<typeof inboxSearchParamsSchema>;

export function toConversationFilters(params: InboxSearchParams): ConversationFilters {
  return { status: params.status, accountId: params.account };
}

export const conversationFiltersSchema = z.object({
  status: z.enum(CONVERSATION_STATUSES).optional(),
  accountId: uuidSchema.optional(),
});

const base = { workspaceSlug: workspaceSlugSchema, conversationId: uuidSchema };

export const sendMessageSchema = z.object({
  ...base,
  text: z
    .string()
    .trim()
    .min(1, "Write a message before you send it")
    .max(MESSAGE_MAX_LENGTH, `Use at most ${MESSAGE_MAX_LENGTH} characters`),
});

export const markConversationReadSchema = z.object(base);

export const assignConversationSchema = z.object({
  ...base,
  /** A member's user id, or null to clear the assignment. */
  assigneeId: uuidSchema.nullable(),
});

export const setConversationStatusSchema = z.object({
  ...base,
  status: z.enum(CONVERSATION_STATUSES),
});

export type SendMessageInput = z.input<typeof sendMessageSchema>;
export type MarkConversationReadInput = z.input<typeof markConversationReadSchema>;
export type AssignConversationInput = z.input<typeof assignConversationSchema>;
export type SetConversationStatusInput = z.input<typeof setConversationStatusSchema>;
