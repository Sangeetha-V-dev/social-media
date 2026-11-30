"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

/**
 * The text of a reply that is being written, shared between the reply box and whatever is
 * mounted in the AI suggestion slot.
 *
 * AI SUGGESTION SLOT — how a later phase plugs in:
 *   1. Write a client component that calls `useReplyDraft()`.
 *   2. Pass it as the `aiSuggestionSlot` prop of `CommentReplyDrawer` (comments) or
 *      `ReplyBox` (inbox). It is rendered inside `<AiSuggestionSlot>`, directly above the
 *      reply text area, within this provider.
 *   3. Call `applySuggestion(text)` to put a draft into the box. The person still has to
 *      press Send: a suggestion is never sent on its own.
 */

export type ReplyTarget = { type: "comment"; id: string } | { type: "conversation"; id: string };

export type ReplyDraft = {
  /** What is being answered. */
  target: ReplyTarget;
  text: string;
  setText: (text: string) => void;
  /** Replaces the text with an AI draft and marks it as a suggestion until it is edited. */
  applySuggestion: (text: string) => void;
  /** True while the text is an unedited AI suggestion. */
  isSuggestion: boolean;
  /** False when the reply box is disabled (role, platform limit, closed reply window). */
  canReply: boolean;
};

const ReplyDraftContext = createContext<ReplyDraft | null>(null);

export type ReplyDraftProviderProps = {
  target: ReplyTarget;
  canReply: boolean;
  children: ReactNode;
};

export function ReplyDraftProvider({ target, canReply, children }: ReplyDraftProviderProps) {
  const [draft, setDraft] = useState({ text: "", isSuggestion: false });
  const { type, id } = target;

  const value = useMemo<ReplyDraft>(
    () => ({
      target: { type, id },
      text: draft.text,
      isSuggestion: draft.isSuggestion,
      canReply,
      setText: (text) => setDraft({ text, isSuggestion: false }),
      applySuggestion: (text) => setDraft({ text, isSuggestion: true }),
    }),
    [type, id, draft, canReply],
  );

  return <ReplyDraftContext value={value}>{children}</ReplyDraftContext>;
}

/** The reply being written. Must be used under `ReplyDraftProvider`. */
export function useReplyDraft(): ReplyDraft {
  const context = useContext(ReplyDraftContext);
  if (!context) throw new Error("useReplyDraft must be used inside <ReplyDraftProvider>.");
  return context;
}

/**
 * Where the AI "Suggest reply" control is mounted (Phase 9). Renders nothing while the slot
 * is empty, so no placeholder for a feature that does not exist yet is shown.
 */
export function AiSuggestionSlot({ children }: { children?: ReactNode }) {
  if (children === undefined || children === null || children === false) return null;
  return (
    <div data-slot="ai-reply-suggestion" className="flex flex-col gap-2">
      {children}
    </div>
  );
}
