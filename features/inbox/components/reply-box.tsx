"use client";

import { Clock, Lock } from "lucide-react";
import { useEffect, useState, useTransition, type ReactNode } from "react";

import { platformName } from "@/components/shared/platform-icon";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import type { PlatformId } from "@/config/platforms";
import { AiSuggestionSlot, ReplyDraftProvider, useReplyDraft } from "@/features/engagement/components/reply-draft";
import { describeReplyWindow, getReplyWindowState } from "@/features/engagement/reply-window";
import { cn } from "@/lib/utils/cn";

import { sendMessageAction } from "../actions";
import { MESSAGE_MAX_LENGTH, measureMessage } from "../schemas";
import type { ConversationDto } from "../types";

const TICK_MS = 30_000;

export type ReplyBoxProps = {
  workspaceSlug: string;
  conversationId: string;
  platform: PlatformId;
  /** Time of the person's last message: the reply window is counted from here. */
  lastInboundAt: string | null;
  /** Whether the connected account can send messages, with the reason when it cannot. */
  send: ConversationDto["send"];
  textLimit: ConversationDto["textLimit"];
  /** False for roles that can read the inbox but not reply. */
  canReply: boolean;
  /** Request time as an ISO string: the first render uses the server's clock. */
  now: string;
  /**
   * AI SUGGESTION SLOT (Phase 9). A client component placed here is rendered directly above
   * the message box, inside `ReplyDraftProvider`; it calls `useReplyDraft().applySuggestion(text)`.
   */
  aiSuggestionSlot?: ReactNode;
};

/** Current time, starting from the server's and then following the browser clock. */
function useNow(initial: string): Date {
  const [now, setNow] = useState(() => new Date(initial));
  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, TICK_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);
  return now;
}

type ComposerProps = Omit<ReplyBoxProps, "canReply" | "now"> & { now: Date };

function Composer({ workspaceSlug, conversationId, platform, lastInboundAt, send, textLimit, now, aiSuggestionSlot }: ComposerProps) {
  const draft = useReplyDraft();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const label = platformName(platform);
  const replyWindow = getReplyWindowState({ platform, lastInboundAt, now });
  const blockedReason = !send.allowed ? send.reason : replyWindow.canSend ? null : describeReplyWindow(replyWindow, label);
  const blocked = blockedReason !== null;

  const size = textLimit ? measureMessage(draft.text, textLimit.unit) : Array.from(draft.text).length;
  const max = textLimit?.max ?? MESSAGE_MAX_LENGTH;
  const unit = textLimit?.unit ?? "characters";
  const tooLong = size > max;

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = await sendMessageAction({ workspaceSlug, conversationId, text: draft.text });
      if (!result.ok) {
        setError(result.error.fieldErrors?.text?.[0] ?? result.error.message);
        return;
      }
      draft.setText("");
    });
  }

  return (
    <form
      className="flex flex-col gap-3 border-t border-border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!blocked && !tooLong) submit();
      }}
    >
      <p
        className={cn(
          "flex items-start gap-2 rounded-control px-3 py-2 text-sm",
          blocked
            ? "bg-warning-soft text-text"
            : replyWindow.status === "closing_soon"
              ? "bg-warning-soft text-text"
              : "bg-surface-2 text-muted",
        )}
      >
        {blocked ? (
          <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        ) : (
          <Clock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        )}
        <span>{blockedReason ?? describeReplyWindow(replyWindow, label)}</span>
      </p>

      <AiSuggestionSlot>{aiSuggestionSlot}</AiSuggestionSlot>

      <Field
        label="Message"
        hint={
          draft.isSuggestion
            ? "This is an AI suggestion. Read it and edit it before you send it."
            : `${size.toLocaleString("en-US")} of ${max.toLocaleString("en-US")} ${unit}`
        }
        error={error ?? (tooLong ? `${label} messages can be at most ${max.toLocaleString("en-US")} ${unit}.` : null)}
      >
        <Textarea
          value={draft.text}
          onChange={(event) => draft.setText(event.target.value)}
          disabled={blocked || pending}
          rows={3}
          placeholder={blocked ? undefined : "Write a message"}
          onKeyDown={(event) => {
            // Ctrl or Cmd + Enter sends; Enter alone adds a line.
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
      </Field>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted">Ctrl + Enter sends</p>
        <Button
          type="submit"
          variant="primary"
          loading={pending}
          disabled={blocked || tooLong || draft.text.trim() === ""}
        >
          Send message
        </Button>
      </div>
    </form>
  );
}

/**
 * The message box of a conversation. Shows the reply-window state ("Reply window closes in
 * 3h") and blocks sending, with the reason, when the window is closed or the platform does
 * not allow it. The server checks the same rules again before anything is sent.
 */
export function ReplyBox({ canReply, now: initialNow, ...props }: ReplyBoxProps) {
  const now = useNow(initialNow);

  if (!canReply) {
    return (
      <p className="border-t border-border p-4 text-sm text-muted">
        Your role can read the inbox but cannot send messages. An owner or admin can give you the Editor role.
      </p>
    );
  }

  const replyWindow = getReplyWindowState({ platform: props.platform, lastInboundAt: props.lastInboundAt, now });

  return (
    <ReplyDraftProvider
      target={{ type: "conversation", id: props.conversationId }}
      canReply={props.send.allowed && replyWindow.canSend}
    >
      <Composer {...props} now={now} />
    </ReplyDraftProvider>
  );
}
