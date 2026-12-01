import { Inbox } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";

import { PlatformIcon } from "@/components/shared/platform-icon";
import { Avatar } from "@/components/ui/avatar";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/utils/cn";
import { formatRelativeTime } from "@/lib/utils/format";

import {
  CONVERSATION_STATUSES,
  CONVERSATION_STATUS_LABELS,
  type ConversationListItemDto,
  type ConversationStatus,
} from "../types";

/** Name to show for the other person. Platform data: plain text only. */
export function participantLabel(name: string | null): string {
  return name?.trim() || "Unnamed person";
}

const EMPTY_TEXT: Readonly<Record<ConversationStatus, { title: string; description: string }>> = {
  open: {
    title: "No open conversations",
    description:
      "Direct messages to your connected Facebook Pages and Instagram accounts appear here when someone writes to you.",
  },
  pending: {
    title: "No pending conversations",
    description: "Conversations you set to pending, for example while you wait for an answer, appear here.",
  },
  closed: {
    title: "No closed conversations",
    description: "Conversations you close appear here. A closed conversation opens again when the person writes.",
  },
  spam: { title: "No spam", description: "Conversations you mark as spam appear here." },
};

export type ConversationListProps = {
  items: readonly ConversationListItemDto[];
  /** The status tab that is shown. */
  status: ConversationStatus;
  /** Id of the conversation that is open in the thread pane. */
  selectedId?: string | null;
  statusHref: (status: ConversationStatus) => Route;
  conversationHref: (conversationId: string) => Route;
  /** Link to the next page of the list, when there is one. */
  olderHref?: Route | null;
  now: Date;
  className?: string;
};

/** First pane of the inbox: status tabs and the conversations of that status, newest first. */
export function ConversationList({
  items,
  status,
  selectedId,
  statusHref,
  conversationHref,
  olderHref,
  now,
  className,
}: ConversationListProps) {
  return (
    <section
      aria-label="Conversations"
      className={cn("flex min-h-0 flex-col overflow-hidden rounded-card border border-border bg-surface", className)}
    >
      <nav aria-label="Conversation status" className="relative flex gap-1 overflow-x-auto border-b border-border p-2">
        {CONVERSATION_STATUSES.map((option) => (
          <Link
            key={option}
            href={statusHref(option)}
            aria-current={option === status ? "page" : undefined}
            className={cn(
              "rounded-control px-2.5 py-1.5 text-sm font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              option === status ? "bg-primary-soft text-primary" : "text-muted hover:bg-surface-2 hover:text-text",
            )}
          >
            {CONVERSATION_STATUS_LABELS[option]}
          </Link>
        ))}
      </nav>

      {items.length === 0 ? (
        <EmptyState
          as="h2"
          icon={<Inbox />}
          title={EMPTY_TEXT[status].title}
          description={EMPTY_TEXT[status].description}
          className="m-3 border-0"
        />
      ) : (
        <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
          {items.map((item) => {
            const name = participantLabel(item.participantName);
            const selected = item.id === selectedId;
            const unread = item.unreadCount > 0;
            return (
              <li key={item.id}>
                <Link
                  href={conversationHref(item.id)}
                  aria-current={selected ? "page" : undefined}
                  className={cn(
                    "flex gap-3 px-3 py-3 hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                    selected && "bg-primary-soft",
                  )}
                >
                  <Avatar name={name} src={item.participantAvatarUrl} aria-hidden="true" />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                      <span className={cn("min-w-0 flex-1 truncate text-sm text-text", unread ? "font-semibold" : "font-medium")}>
                        {name}
                      </span>
                      {item.lastMessageAt ? (
                        <time dateTime={item.lastMessageAt} className="shrink-0 text-xs text-muted">
                          {formatRelativeTime(item.lastMessageAt, now)}
                        </time>
                      ) : null}
                    </div>
                    <p className={cn("truncate text-sm", unread ? "text-text" : "text-muted")}>
                      {item.lastMessagePreview ?? "No messages yet"}
                    </p>
                    <div className="flex items-center gap-2 pt-0.5">
                      <PlatformIcon platform={item.platform} size="sm" />
                      <span className="min-w-0 flex-1 truncate text-xs text-muted">{item.accountName}</span>
                      {unread ? (
                        <span className="rounded-full bg-primary px-1.5 py-0.5 text-xs leading-none font-semibold text-primary-fg">
                          {item.unreadCount > 99 ? "99+" : item.unreadCount}
                          <span className="sr-only"> unread</span>
                        </span>
                      ) : null}
                    </div>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      {olderHref ? (
        <div className="border-t border-border p-2">
          <Link href={olderHref} rel="next" className={buttonVariants({ variant: "ghost", size: "sm", className: "w-full" })}>
            Older conversations
          </Link>
        </div>
      ) : null}
    </section>
  );
}
