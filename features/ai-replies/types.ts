import type { PlatformId } from "@/config/platforms";

/**
 * Client-safe types of AI reply suggestions. docs/PROJECT_ARCHITECTURE.md section 8.4:
 *
 *   pending_approval -> approved -> sent | failed
 *   pending_approval -> rejected
 *   pending_approval -> expired
 *
 * A suggestion is a draft. It reaches a platform only after a person with the
 * `engagement.approve_ai_reply` permission approved it; nothing in this phase sends without
 * that step. Suggestion text is AI output: untrusted plain text, rendered as text only.
 */

export const SUGGESTION_STATUSES = ["pending_approval", "approved", "rejected", "sent", "failed", "expired"] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

export function isSuggestionStatus(value: unknown): value is SuggestionStatus {
  return typeof value === "string" && (SUGGESTION_STATUSES as readonly string[]).includes(value);
}

export const SUGGESTION_TARGET_TYPES = ["comment", "message"] as const;
export type SuggestionTargetType = (typeof SUGGESTION_TARGET_TYPES)[number];

/** What a suggestion answers: a comment, or the last message of a conversation. */
export type SuggestionTarget = { type: "comment"; id: string } | { type: "conversation"; id: string };

/** The longest reply a reviewer can approve. Each platform's own, lower limit is enforced when sending. */
export const SUGGESTION_TEXT_MAX = 2000;

export type ReplySuggestionDto = {
  id: string;
  targetType: SuggestionTargetType;
  /** The comment id or the conversation id, by `targetType`. */
  targetId: string;
  /** AI output. Untrusted plain text. */
  text: string;
  status: SuggestionStatus;
  createdAt: string;
  /** When the platform's reply window closes; the suggestion expires then. Null: no window. */
  expiresAt: string | null;
};

export type PendingSuggestionDto = ReplySuggestionDto & {
  platform: PlatformId;
  accountName: string;
  /** Untrusted text from the platform. */
  authorName: string | null;
  /** The comment or message being answered. Untrusted text from the platform. */
  incomingText: string | null;
};

/** Result of `suggestReplyAction`: the stored draft. Nothing was sent. */
export type SuggestReplyResultDto = {
  suggestionId: string;
  /** AI output. Untrusted plain text; a draft that waits for approval. */
  text: string;
  /** True for the fake provider: label the draft as synthetic test output. */
  synthetic: boolean;
  expiresAt: string | null;
};

/** What the "Suggest reply" control needs to know about AI. Built on the server. */
export type ReplyAiStatusDto = {
  available: boolean;
  synthetic: boolean;
  /** Why the control is disabled: AI switched off, or no credits left. Null when usable. */
  disabledReason: string | null;
};
