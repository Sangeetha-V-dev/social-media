"use client";

import { useId, useState, useTransition } from "react";

import { PlatformIcon, platformName } from "@/components/shared/platform-icon";
import { StatusBadge } from "@/components/shared/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { SyntheticLabel } from "@/features/ai-studio/components/ai-shared";
import { UntrustedText } from "@/features/engagement/components/untrusted-text";

import { approveSuggestionAction, rejectSuggestionAction } from "../actions";
import { SUGGESTION_TEXT_MAX, type PendingSuggestionDto } from "../types";

export type ApprovalQueueProps = {
  workspaceSlug: string;
  items: PendingSuggestionDto[];
  /** Role holds `engagement.approve_ai_reply`. Without it the queue is read-only. */
  canApprove: boolean;
  /** True when the AI provider is the fake one: drafts are placeholder text. */
  synthetic: boolean;
};

function QueueItem({
  workspaceSlug,
  item,
  canApprove,
  synthetic,
}: Omit<ApprovalQueueProps, "items"> & { item: PendingSuggestionDto }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.text);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<"sent" | "rejected" | "closed" | null>(null);
  const [approving, startApproving] = useTransition();
  const [rejecting, startRejecting] = useTransition();
  const busy = approving || rejecting;
  const trimmed = text.trim();
  const tooLong = Array.from(trimmed).length > SUGGESTION_TEXT_MAX;

  function approve() {
    setError(null);
    startApproving(async () => {
      const result = await approveSuggestionAction({
        workspaceSlug,
        suggestionId: item.id,
        finalText: trimmed !== item.text ? trimmed : undefined,
      });
      if (!result.ok) {
        const message = result.error.fieldErrors?.finalText?.[0] ?? result.error.message;
        setError(message);
        // A draft that failed or expired leaves this list when it reloads; the toast keeps the reason.
        if (result.error.code !== "VALIDATION") toast.error("The reply was not sent", message);
        if (result.error.code === "CONFLICT") setOutcome("closed");
        return;
      }
      setOutcome("sent");
      toast.success("Reply sent", `Approved and posted on ${platformName(item.platform)}.`);
    });
  }

  function reject() {
    setError(null);
    startRejecting(async () => {
      const result = await rejectSuggestionAction({ workspaceSlug, suggestionId: item.id });
      if (!result.ok) {
        setError(result.error.message);
        if (result.error.code === "CONFLICT") setOutcome("closed");
        return;
      }
      setOutcome("rejected");
    });
  }

  return (
    <li data-slot="ai-approval-item" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <PlatformIcon platform={item.platform} size="sm" decorative />
        <span className="text-sm font-medium wrap-anywhere text-text">
          {platformName(item.platform)} · {item.accountName}
        </span>
        <Badge>{item.targetType === "comment" ? "Comment reply" : "Direct message"}</Badge>
        {outcome === "sent" ? (
          <StatusBadge domain="ai_reply" status="sent" />
        ) : outcome === "rejected" ? (
          <StatusBadge domain="ai_reply" status="rejected" />
        ) : outcome === "closed" ? (
          <Badge>Closed</Badge>
        ) : (
          <StatusBadge domain="ai_reply" status="pending_approval" />
        )}
        {synthetic ? <SyntheticLabel className="ml-auto" /> : null}
      </div>

      <div className="flex flex-col gap-1">
        <p className="text-xs text-muted">{item.authorName ? `${item.authorName} wrote` : "They wrote"}</p>
        {item.incomingText ? (
          <UntrustedText text={item.incomingText} className="border-l-2 border-border-strong pl-3 text-sm text-muted" />
        ) : (
          <p className="text-sm text-muted">The original text is not available.</p>
        )}
      </div>

      {editing && outcome === null ? (
        <Field
          label="Reply"
          hint={`${Array.from(trimmed).length.toLocaleString("en-US")} of ${SUGGESTION_TEXT_MAX.toLocaleString("en-US")} characters`}
          error={tooLong ? `Use at most ${SUGGESTION_TEXT_MAX.toLocaleString("en-US")} characters.` : null}
        >
          <Textarea rows={4} value={text} disabled={busy} onChange={(event) => setText(event.target.value)} />
        </Field>
      ) : (
        <div className="flex flex-col gap-1">
          <p className="text-xs text-muted">Suggested reply</p>
          <p data-slot="ai-approval-text" className="text-sm wrap-anywhere whitespace-pre-wrap text-text">
            {outcome === null ? trimmed || item.text : trimmed}
          </p>
        </div>
      )}

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}

      {canApprove && outcome === null ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button size="sm" variant="ghost" loading={rejecting} disabled={approving} onClick={reject}>
            Reject
          </Button>
          <Button size="sm" disabled={busy} aria-pressed={editing} onClick={() => setEditing((current) => !current)}>
            {editing ? "Done editing" : "Edit"}
          </Button>
          <Button
            size="sm"
            variant="primary"
            loading={approving}
            disabled={rejecting || trimmed === "" || tooLong}
            onClick={approve}
          >
            Approve and send
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/**
 * AI reply drafts that wait for a person. "Approve and send" is the only way one of them
 * reaches a platform; the reviewer can edit the text first, or reject it.
 */
export function ApprovalQueue({ workspaceSlug, items, canApprove, synthetic }: ApprovalQueueProps) {
  // The previous page can still be in the document: a fixed id would not be unique.
  const headingId = useId();
  if (items.length === 0) return null;

  return (
    <section aria-labelledby={headingId} data-slot="ai-approval-queue" className="flex flex-col gap-3">
      <div>
        <h2 id={headingId} className="text-sm font-medium text-text">
          AI replies waiting for approval
        </h2>
        <p className="text-xs text-muted">
          {canApprove
            ? "Nothing is sent until you approve it. You can edit a reply first."
            : "Someone who may reply has to approve these before they are sent."}
        </p>
      </div>
      <ul className="flex flex-col gap-3">
        {items.map((item) => (
          <QueueItem key={item.id} workspaceSlug={workspaceSlug} item={item} canApprove={canApprove} synthetic={synthetic} />
        ))}
      </ul>
    </section>
  );
}
