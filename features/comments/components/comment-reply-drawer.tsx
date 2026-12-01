"use client";

import { Archive, Eye, EyeOff, MailOpen, Trash2 } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type ReactNode } from "react";

import { AccountChip } from "@/components/shared/account-chip";
import { platformName } from "@/components/shared/platform-icon";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/drawer";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { AiSuggestionSlot, ReplyDraftProvider, useReplyDraft } from "@/features/engagement/components/reply-draft";
import { UntrustedText } from "@/features/engagement/components/untrusted-text";
import { LINK_REL } from "@/features/engagement/linkify";
import type { AssigneeDto, EngagementPermissionsDto } from "@/features/engagement/types";
import { cn } from "@/lib/utils/cn";
import { MISSING_VALUE, formatRelativeTime } from "@/lib/utils/format";
import type { ActionResult } from "@/lib/utils/result";

import {
  assignCommentAction,
  deleteCommentAction,
  hideCommentAction,
  replyToCommentAction,
  setCommentStatusAction,
} from "../actions";
import { COMMENT_REPLY_MAX_LENGTH } from "../schemas";
import {
  COMMENT_SENTIMENT_LABELS,
  COMMENT_STATUS_LABELS,
  type CommentDto,
  type CommentThreadDto,
  type SettableCommentStatus,
} from "../types";

import { COMMENT_STATUS_BADGES, commentAuthor } from "./comment-list";

export type CommentReplyDrawerProps = {
  workspaceSlug: string;
  thread: CommentThreadDto;
  permissions: EngagementPermissionsDto;
  /** Members the comment can be given to. Empty when the caller cannot assign. */
  assignees: readonly AssigneeDto[];
  /** Where closing the drawer goes: the list with the same filters. */
  closeHref: Route;
  /** Request time as an ISO string, so server and browser render the same relative times. */
  now: string;
  /**
   * AI SUGGESTION SLOT (Phase 9). A client component placed here is rendered directly above
   * the reply box, inside `ReplyDraftProvider`; it calls `useReplyDraft().applySuggestion(text)`
   * to put a draft into the box. Nothing is rendered while this is empty.
   */
  aiSuggestionSlot?: ReactNode;
};

function CommentBlock({ comment, now, highlighted }: { comment: CommentDto; now: Date; highlighted: boolean }) {
  const author = commentAuthor(comment);
  const own = comment.direction === "outbound";
  return (
    <article
      className={cn(
        "flex gap-3 rounded-card border border-border p-3",
        own ? "bg-primary-soft" : "bg-surface",
        highlighted && "border-primary",
      )}
    >
      <Avatar name={author} src={comment.authorAvatarUrl} size="sm" aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 truncate text-sm font-medium text-text">{author}</span>
          {own ? <Badge variant="primary">Your account</Badge> : null}
          <time dateTime={comment.platformCreatedAt} className="text-xs text-muted">
            {formatRelativeTime(comment.platformCreatedAt, now)}
          </time>
          {comment.isHidden ? <Badge variant="warning">Hidden</Badge> : null}
        </div>
        {comment.body.trim() === "" ? (
          <p className="text-sm text-muted">No text (the comment may be an image or a sticker)</p>
        ) : (
          <UntrustedText text={comment.body} className="text-sm text-text" />
        )}
      </div>
    </article>
  );
}

type ReplyFormProps = {
  workspaceSlug: string;
  commentId: string;
  platformLabel: string;
  disabledReason: string | null;
  aiSuggestionSlot?: ReactNode;
};

function ReplyForm({ workspaceSlug, commentId, platformLabel, disabledReason, aiSuggestionSlot }: ReplyFormProps) {
  const draft = useReplyDraft();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const disabled = disabledReason !== null;
  const length = Array.from(draft.text).length;

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = await replyToCommentAction({ workspaceSlug, commentId, text: draft.text });
      if (!result.ok) {
        setError(result.error.fieldErrors?.text?.[0] ?? result.error.message);
        return;
      }
      draft.setText("");
      toast.success("Reply posted", `Your reply is now public on ${platformLabel}.`);
    });
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <AiSuggestionSlot>{aiSuggestionSlot}</AiSuggestionSlot>
      <Field
        label="Your reply"
        hint={
          disabledReason ??
          (draft.isSuggestion
            ? "This is an AI suggestion. Read it and edit it before you send it."
            : `Posted publicly on ${platformLabel} from the connected account. ${length} of ${COMMENT_REPLY_MAX_LENGTH} characters.`)
        }
        error={error}
      >
        <Textarea
          value={draft.text}
          onChange={(event) => draft.setText(event.target.value)}
          maxLength={COMMENT_REPLY_MAX_LENGTH}
          disabled={disabled || pending}
          rows={4}
          placeholder={disabled ? undefined : "Write a public reply"}
        />
      </Field>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={pending} disabled={disabled || draft.text.trim() === ""}>
          Send reply
        </Button>
      </div>
    </form>
  );
}

/**
 * The thread of one comment with the reply box, moderation and assignment. Controls the
 * connected platform does not support are disabled and say why; controls the member's role
 * does not allow are not shown (the Server Actions check both again).
 */
export function CommentReplyDrawer({
  workspaceSlug,
  thread,
  permissions,
  assignees,
  closeHref,
  now: nowIso,
  aiSuggestionSlot,
}: CommentReplyDrawerProps) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const assignId = useId();
  const hideReasonId = useId();
  const deleteReasonId = useId();

  const now = new Date(nowIso);
  const selected = thread.replies.find((reply) => reply.id === thread.selectedId) ?? thread.root;
  const platformLabel = platformName(thread.account.platform);
  const { capabilities } = thread;
  const isDeleted = selected.status === "deleted";

  const close = () => router.push(closeHref, { scroll: false });

  function run(action: () => Promise<ActionResult>, success: string, failure: string, after?: () => void) {
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        toast.error(failure, result.error.message);
        return;
      }
      toast.success(success);
      after?.();
    });
  }

  const setStatus = (status: SettableCommentStatus, success: string) =>
    run(
      () => setCommentStatusAction({ workspaceSlug, commentIds: [selected.id], status }),
      success,
      "The status was not changed",
    );

  const replyDisabledReason = isDeleted
    ? "This comment was deleted, so it cannot be answered."
    : capabilities.reply.allowed
      ? null
      : capabilities.reply.reason;

  return (
    <Drawer
      open
      onClose={close}
      title="Comment"
      description={`From ${commentAuthor(thread.root)} on ${platformLabel}`}
      className="max-w-lg"
    >
      <div className="flex flex-col gap-5">
        <section aria-label="Post" className="flex flex-col gap-2 rounded-card bg-surface-2 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <AccountChip
              platform={thread.account.platform}
              handle={thread.account.username ? `@${thread.account.username}` : thread.account.displayName}
              name={thread.account.displayName}
              avatarUrl={thread.account.avatarUrl}
            />
            {thread.post.url ? (
              <a
                href={thread.post.url}
                target="_blank"
                rel={LINK_REL}
                className="text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                View post<span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : null}
          </div>
          <p className="text-sm wrap-anywhere text-muted">
            {thread.post.excerpt ?? "This post was published outside SocialFlow, so its text is not available here."}
          </p>
        </section>

        <section aria-label="Thread" className="flex flex-col gap-2">
          <CommentBlock comment={thread.root} now={now} highlighted={thread.root.id === selected.id} />
          {thread.replies.length > 0 ? (
            <ul className="ml-6 flex flex-col gap-2">
              {thread.replies.map((reply) => (
                <li key={reply.id}>
                  <CommentBlock comment={reply} now={now} highlighted={reply.id === selected.id} />
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted">Status</dt>
          <dd>
            <Badge variant={COMMENT_STATUS_BADGES[selected.status]}>{COMMENT_STATUS_LABELS[selected.status]}</Badge>
          </dd>
          <dt className="text-muted">Sentiment</dt>
          <dd className="text-text">
            {selected.sentiment ? COMMENT_SENTIMENT_LABELS[selected.sentiment] : MISSING_VALUE}
          </dd>
          {permissions.canAssign ? (
            <>
              <dt>
                <label htmlFor={assignId} className="text-muted">
                  Assigned to
                </label>
              </dt>
              <dd>
                <Select
                  id={assignId}
                  value={selected.assignedTo ?? ""}
                  disabled={pending}
                  onChange={(event) => {
                    const assigneeId = event.target.value || null;
                    run(
                      () => assignCommentAction({ workspaceSlug, commentId: selected.id, assigneeId }),
                      assigneeId ? "Comment assigned" : "Assignment cleared",
                      "The comment was not assigned",
                    );
                  }}
                >
                  <option value="">Nobody</option>
                  {assignees.map((assignee) => (
                    <option key={assignee.userId} value={assignee.userId}>
                      {assignee.name}
                    </option>
                  ))}
                  {selected.assignedTo && !assignees.some((assignee) => assignee.userId === selected.assignedTo) ? (
                    <option value={selected.assignedTo}>A former member</option>
                  ) : null}
                </Select>
              </dd>
            </>
          ) : null}
        </dl>

        {permissions.canReply && !isDeleted ? (
          <div className="flex flex-wrap gap-2">
            {selected.status === "new" ? (
              <Button size="sm" disabled={pending} onClick={() => setStatus("read", "Marked as read")}>
                <MailOpen aria-hidden="true" className="size-4" />
                Mark as read
              </Button>
            ) : null}
            {selected.status === "read" ? (
              <Button size="sm" disabled={pending} onClick={() => setStatus("new", "Marked as new")}>
                Mark as new
              </Button>
            ) : null}
            {selected.status === "archived" ? (
              <Button size="sm" disabled={pending} onClick={() => setStatus("read", "Moved back to open comments")}>
                Move back to open comments
              </Button>
            ) : (
              <Button size="sm" disabled={pending} onClick={() => setStatus("archived", "Comment archived")}>
                <Archive aria-hidden="true" className="size-4" />
                Archive
              </Button>
            )}
          </div>
        ) : null}

        {permissions.canHide && !isDeleted ? (
          <section aria-label="Moderation" className="flex flex-col gap-2 border-t border-border pt-4">
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={pending || !capabilities.hide.allowed}
                aria-describedby={capabilities.hide.allowed ? undefined : hideReasonId}
                onClick={() =>
                  run(
                    () => hideCommentAction({ workspaceSlug, commentId: selected.id, hidden: !selected.isHidden }),
                    selected.isHidden ? `Comment is visible again on ${platformLabel}` : `Comment hidden on ${platformLabel}`,
                    "The comment was not changed",
                  )
                }
              >
                {selected.isHidden ? (
                  <Eye aria-hidden="true" className="size-4" />
                ) : (
                  <EyeOff aria-hidden="true" className="size-4" />
                )}
                {selected.isHidden ? "Show comment" : "Hide comment"}
              </Button>
              <Button
                size="sm"
                disabled={pending || !capabilities.delete.allowed}
                aria-describedby={capabilities.delete.allowed ? undefined : deleteReasonId}
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 aria-hidden="true" className="size-4" />
                Delete comment
              </Button>
            </div>
            {capabilities.hide.allowed ? null : (
              <p id={hideReasonId} className="text-xs text-muted">
                {capabilities.hide.reason}
              </p>
            )}
            {capabilities.delete.allowed ? null : (
              <p id={deleteReasonId} className="text-xs text-muted">
                {capabilities.delete.reason}
              </p>
            )}
          </section>
        ) : null}

        <section aria-label="Reply" className="border-t border-border pt-4">
          {permissions.canReply ? (
            <ReplyDraftProvider target={{ type: "comment", id: selected.id }} canReply={replyDisabledReason === null}>
              <ReplyForm
                workspaceSlug={workspaceSlug}
                commentId={selected.id}
                platformLabel={platformLabel}
                disabledReason={replyDisabledReason}
                aiSuggestionSlot={aiSuggestionSlot}
              />
            </ReplyDraftProvider>
          ) : (
            <p className="rounded-card border border-border bg-surface-2 p-3 text-sm text-muted">
              Your role can read comments but cannot reply to them. An owner or admin can give you the Editor role.
            </p>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete this comment?"
        description={`It will be removed from ${platformLabel} for everyone, together with its replies. This cannot be undone.`}
        confirmLabel="Delete comment"
        loading={pending}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() =>
          run(
            () => deleteCommentAction({ workspaceSlug, commentId: selected.id }),
            `Comment deleted on ${platformLabel}`,
            "The comment was not deleted",
            () => {
              setConfirmDelete(false);
              close();
            },
          )
        }
      />
    </Drawer>
  );
}
