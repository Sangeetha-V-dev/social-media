import { EyeOff, MessageSquare } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";

import { AccountChip } from "@/components/shared/account-chip";
import { Avatar } from "@/components/ui/avatar";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { LINK_REL } from "@/features/engagement/linkify";
import { cn } from "@/lib/utils/cn";
import { MISSING_VALUE, formatRelativeTime } from "@/lib/utils/format";

import {
  COMMENT_SENTIMENT_LABELS,
  COMMENT_STATUS_LABELS,
  type CommentDto,
  type CommentPostGroupDto,
  type CommentStatus,
} from "../types";

export const COMMENT_STATUS_BADGES: Readonly<Record<CommentStatus, BadgeVariant>> = {
  new: "primary",
  read: "neutral",
  replied: "success",
  archived: "neutral",
  deleted: "danger",
};

/** Name to show for whoever wrote a comment. Platform data: plain text only. */
export function commentAuthor(comment: Pick<CommentDto, "authorName" | "direction">): string {
  return comment.authorName?.trim() || (comment.direction === "outbound" ? "Your account" : "Someone");
}

export type CommentListProps = {
  groups: readonly CommentPostGroupDto[];
  /** Id of the comment whose drawer is open. */
  selectedId?: string | null;
  /** Builds the link that opens a comment. */
  commentHref: (commentId: string) => Route;
  /** The request time, so every "5 minutes ago" on the page uses one clock. */
  now: Date;
};

/** Comments grouped by the post they were written on. Opening one shows the thread in a drawer. */
export function CommentList({ groups, selectedId, commentHref, now }: CommentListProps) {
  return (
    <div className="flex flex-col gap-6">
      {groups.map((group) => (
        <section
          key={group.key}
          aria-label={`Comments on a ${group.account.displayName} post`}
          className="overflow-hidden rounded-card border border-border bg-surface"
        >
          <header className="flex flex-col gap-2 border-b border-border bg-surface-2 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <AccountChip
                platform={group.account.platform}
                handle={group.account.username ? `@${group.account.username}` : group.account.displayName}
                name={group.account.displayName}
                avatarUrl={group.account.avatarUrl}
              />
              {group.post.url ? (
                <a
                  href={group.post.url}
                  target="_blank"
                  rel={LINK_REL}
                  className="text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  View post
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              ) : null}
            </div>
            <h2 className="text-sm font-medium wrap-anywhere text-text">
              {group.post.excerpt ?? "Post published outside SocialFlow"}
            </h2>
          </header>

          <ul className="divide-y divide-border">
            {group.comments.map((comment) => {
              const author = commentAuthor(comment);
              const selected = comment.id === selectedId;
              return (
                <li key={comment.id}>
                  <Link
                    href={commentHref(comment.id)}
                    scroll={false}
                    aria-current={selected ? "true" : undefined}
                    className={cn(
                      "flex gap-3 px-4 py-3 hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                      selected && "bg-primary-soft",
                    )}
                  >
                    <Avatar name={author} src={comment.authorAvatarUrl} aria-hidden="true" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span
                          className={cn(
                            "min-w-0 truncate text-sm text-text",
                            comment.status === "new" ? "font-semibold" : "font-medium",
                          )}
                        >
                          {author}
                        </span>
                        <time dateTime={comment.platformCreatedAt} className="text-xs text-muted">
                          {formatRelativeTime(comment.platformCreatedAt, now)}
                        </time>
                      </div>
                      <p className="line-clamp-2 text-sm wrap-anywhere text-text">
                        {comment.body.trim() === "" ? (
                          <span className="text-muted">No text (the comment may be an image or a sticker)</span>
                        ) : (
                          comment.body
                        )}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <Badge variant={COMMENT_STATUS_BADGES[comment.status]}>
                          {COMMENT_STATUS_LABELS[comment.status]}
                        </Badge>
                        {comment.isHidden ? (
                          <Badge variant="warning">
                            <EyeOff aria-hidden="true" className="size-3" />
                            Hidden
                          </Badge>
                        ) : null}
                        <span className="text-xs text-muted">
                          Sentiment: {comment.sentiment ? COMMENT_SENTIMENT_LABELS[comment.sentiment] : MISSING_VALUE}
                        </span>
                      </div>
                    </div>
                    <MessageSquare aria-hidden="true" className="mt-1 size-4 shrink-0 text-subtle" />
                    <span className="sr-only">Open the thread</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
