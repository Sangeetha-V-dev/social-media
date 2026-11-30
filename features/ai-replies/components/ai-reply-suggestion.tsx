"use client";

import { Sparkles } from "lucide-react";
import { useState, useTransition } from "react";

import { StatusBadge } from "@/components/shared/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SyntheticLabel } from "@/features/ai-studio/components/ai-shared";
import { useReplyDraft } from "@/features/engagement/components/reply-draft";

import { rejectSuggestionAction, suggestReplyAction } from "../actions";
import type { ReplyAiStatusDto, ReplySuggestionDto } from "../types";

export type AiReplySuggestionProps = {
  workspaceSlug: string;
  ai: ReplyAiStatusDto;
  /** Role holds `engagement.approve_ai_reply`: it may discard a draft here. */
  canApprove: boolean;
  /** The draft that is already waiting for this comment or conversation, if any. */
  initial?: ReplySuggestionDto | null;
};

type Draft = { id: string; text: string };

/**
 * The control for the `aiSuggestionSlot` of the comment drawer and the inbox reply box.
 *
 * "Suggest reply" asks for a draft and shows it, marked as a suggestion. "Use" copies it into
 * the reply box through `applySuggestion`; the person still reads it, edits it and presses
 * Send. Nothing here sends a reply.
 */
export function AiReplySuggestion({ workspaceSlug, ai, canApprove, initial = null }: AiReplySuggestionProps) {
  const reply = useReplyDraft();
  const [draft, setDraft] = useState<Draft | null>(initial ? { id: initial.id, text: initial.text } : null);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(ai.disabledReason);
  const [suggesting, startSuggesting] = useTransition();
  const [discarding, startDiscarding] = useTransition();

  function suggest() {
    setError(null);
    startSuggesting(async () => {
      const result = await suggestReplyAction(
        reply.target.type === "comment"
          ? { workspaceSlug, targetType: "comment", commentId: reply.target.id }
          : { workspaceSlug, targetType: "message", conversationId: reply.target.id },
      );
      if (!result.ok) {
        if (result.error.code === "LIMIT_REACHED" || result.error.code === "NOT_SUPPORTED") setBlocked(result.error.message);
        else setError(result.error.message);
        return;
      }
      setDraft({ id: result.data.suggestionId, text: result.data.text });
    });
  }

  function discard() {
    if (!draft) return;
    setError(null);
    startDiscarding(async () => {
      const result = await rejectSuggestionAction({ workspaceSlug, suggestionId: draft.id });
      // Already reviewed elsewhere: it is gone from the queue either way.
      if (!result.ok && result.error.code !== "CONFLICT" && result.error.code !== "NOT_FOUND") {
        setError(result.error.message);
        return;
      }
      setDraft(null);
    });
  }

  const busy = suggesting || discarding;

  return (
    <div className="flex flex-col gap-2 rounded-control border border-border bg-surface-2 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" loading={suggesting} disabled={blocked !== null || discarding} onClick={suggest}>
          <Sparkles aria-hidden="true" className="size-4" />
          {draft ? "Suggest another reply" : "Suggest reply"}
        </Button>
        {ai.synthetic && draft ? <SyntheticLabel /> : null}
      </div>

      {blocked ? (
        <p role="status" className="text-xs text-muted">
          {blocked}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      {suggesting ? (
        <div role="status">
          <span className="sr-only">Writing a suggestion…</span>
          <Skeleton className="h-14 w-full" />
        </div>
      ) : draft ? (
        <div data-slot="ai-reply-draft" className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="primary">AI suggestion</Badge>
            <StatusBadge domain="ai_reply" status="pending_approval" />
          </div>
          <p data-slot="ai-reply-draft-text" className="text-sm wrap-anywhere whitespace-pre-wrap text-text">
            {draft.text}
          </p>
          <p className="text-xs text-muted">
            {reply.canReply
              ? "Not sent. Use it to put the text into the reply box, then read, edit and send it yourself."
              : "Not sent. It waits in the approval queue until someone who may reply approves it."}
          </p>
          <div className="flex flex-wrap gap-2">
            {reply.canReply ? (
              <Button size="sm" variant="primary" disabled={busy} onClick={() => reply.applySuggestion(draft.text)}>
                Use
              </Button>
            ) : null}
            {canApprove ? (
              <Button size="sm" variant="ghost" loading={discarding} disabled={suggesting} onClick={discard}>
                Discard
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
