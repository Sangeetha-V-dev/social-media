import { ArrowLeft, MessagesSquare } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { AccountChip } from "@/components/shared/account-chip";
import { PlatformIcon, platformName } from "@/components/shared/platform-icon";
import { Avatar } from "@/components/ui/avatar";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { describeReplyWindow, getReplyWindowState } from "@/features/engagement/reply-window";
import type { AssigneeDto, EngagementPermissionsDto } from "@/features/engagement/types";
import { cn } from "@/lib/utils/cn";
import { formatRelativeTime } from "@/lib/utils/format";

import { CONVERSATION_STATUS_LABELS, type ConversationDto, type ConversationStatus } from "../types";

import { ConversationControls } from "./conversation-controls";
import { participantLabel } from "./conversation-list";
import { MessageList } from "./message-list";
import { ReplyBox } from "./reply-box";

const STATUS_BADGES: Readonly<Record<ConversationStatus, BadgeVariant>> = {
  open: "primary",
  pending: "warning",
  closed: "neutral",
  spam: "danger",
};

const PANE = "min-h-0 overflow-hidden rounded-card border border-border bg-surface";

/**
 * The inbox frame. At `lg` and wider: conversation list · thread · contact panel side by side,
 * each scrolling on its own. Below `lg` the panes stack, and the pages decide which ones are
 * shown (the list on /inbox, the thread on /inbox/<id>).
 */
export function InboxPanes({ children }: { children: ReactNode }) {
  return (
    <div className="grid gap-4 lg:h-[calc(100dvh-15rem)] lg:min-h-112 lg:grid-cols-[15rem_minmax(0,1fr)_13rem] xl:grid-cols-[20rem_minmax(0,1fr)_18rem]">
      {children}
    </div>
  );
}

/** Thread and contact panes of /inbox while no conversation is chosen (shown at `lg` only). */
export function NoConversationSelected() {
  return (
    <section
      aria-label="Message thread"
      className={cn(PANE, "hidden items-center justify-center p-6 lg:col-span-2 lg:flex")}
    >
      <EmptyState
        as="h2"
        icon={<MessagesSquare />}
        title="Choose a conversation"
        description="Pick a conversation from the list to read it and reply."
        className="border-0"
      />
    </section>
  );
}

export type MessageThreadProps = {
  workspaceSlug: string;
  conversation: ConversationDto;
  permissions: EngagementPermissionsDto;
  /** Link back to the conversation list (shown below `lg`, where the list is another page). */
  backHref: Route;
  /** Request time as an ISO string. */
  now: string;
  /** AI SUGGESTION SLOT (Phase 9): passed through to `ReplyBox`. */
  aiSuggestionSlot?: ReactNode;
};

/** Second pane: who the conversation is with, the messages, and the reply box. */
export function MessageThread({ workspaceSlug, conversation, permissions, backHref, now, aiSuggestionSlot }: MessageThreadProps) {
  const name = participantLabel(conversation.participantName);
  return (
    <section aria-label="Message thread" className={cn(PANE, "flex h-[calc(100dvh-13rem)] min-h-96 flex-col lg:h-auto")}>
      <header className="flex items-center gap-3 border-b border-border px-4 py-3">
        <Link
          href={backHref}
          className="-ml-1 inline-flex size-9 shrink-0 items-center justify-center rounded-control text-muted hover:bg-surface-2 hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:hidden"
        >
          <ArrowLeft aria-hidden="true" className="size-5" />
          <span className="sr-only">Back to conversations</span>
        </Link>
        <Avatar name={name} src={conversation.participantAvatarUrl} aria-hidden="true" />
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate text-sm font-semibold text-text">{name}</h2>
          <p className="flex items-center gap-1.5 text-xs text-muted">
            <PlatformIcon platform={conversation.platform} size="sm" decorative />
            <span className="truncate">
              {platformName(conversation.platform)} · {conversation.account.displayName}
            </span>
          </p>
        </div>
        <Badge variant={STATUS_BADGES[conversation.status]}>{CONVERSATION_STATUS_LABELS[conversation.status]}</Badge>
      </header>

      <MessageList
        messages={conversation.messages}
        participantName={name}
        accountName={conversation.account.displayName}
        hasOlderMessages={conversation.hasOlderMessages}
        now={now}
      />

      <ReplyBox
        key={conversation.id}
        workspaceSlug={workspaceSlug}
        conversationId={conversation.id}
        platform={conversation.platform}
        lastInboundAt={conversation.lastInboundAt}
        send={conversation.send}
        textLimit={conversation.textLimit}
        canReply={permissions.canReply}
        now={now}
        aiSuggestionSlot={aiSuggestionSlot}
      />
    </section>
  );
}

export type ContactPanelProps = {
  workspaceSlug: string;
  conversation: ConversationDto;
  permissions: EngagementPermissionsDto;
  assignees: readonly AssigneeDto[];
  /** Request time as an ISO string. */
  now: string;
};

/** Third pane: the person, the connected account, the reply window, status and assignment. */
export function ContactPanel({ workspaceSlug, conversation, permissions, assignees, now }: ContactPanelProps) {
  const name = participantLabel(conversation.participantName);
  const label = platformName(conversation.platform);
  const clock = new Date(now);
  const replyWindow = getReplyWindowState({
    platform: conversation.platform,
    lastInboundAt: conversation.lastInboundAt,
    now: clock,
  });
  const assignee = conversation.assignedTo
    ? (assignees.find((member) => member.userId === conversation.assignedTo)?.name ?? "A member")
    : "Nobody";

  return (
    <aside aria-label="Contact and context" className={cn(PANE, "flex flex-col gap-5 overflow-y-auto p-4")}>
      <div className="flex flex-col items-center gap-2 text-center">
        <Avatar name={name} src={conversation.participantAvatarUrl} size="lg" aria-hidden="true" />
        <h2 className="max-w-full truncate text-sm font-semibold text-text">{name}</h2>
        <p className="text-xs text-muted">Wrote to you on {label}</p>
      </div>

      <dl className="flex flex-col gap-3 text-sm">
        <div className="flex flex-col gap-1">
          <dt className="text-xs font-medium text-muted">Account</dt>
          <dd>
            <AccountChip
              platform={conversation.account.platform}
              handle={
                conversation.account.username ? `@${conversation.account.username}` : conversation.account.displayName
              }
              name={conversation.account.displayName}
              avatarUrl={conversation.account.avatarUrl}
            />
          </dd>
        </div>
        <div className="flex flex-col gap-1">
          <dt className="text-xs font-medium text-muted">Their last message</dt>
          <dd className="text-text">
            {conversation.lastInboundAt ? (
              <time dateTime={conversation.lastInboundAt}>{formatRelativeTime(conversation.lastInboundAt, clock)}</time>
            ) : (
              "They have not written yet"
            )}
          </dd>
        </div>
        <div className="flex flex-col gap-1">
          <dt className="text-xs font-medium text-muted">Reply window</dt>
          <dd className="text-text">
            {conversation.send.allowed ? describeReplyWindow(replyWindow, label) : conversation.send.reason}
          </dd>
        </div>
        {permissions.canAssign ? null : (
          <div className="flex flex-col gap-1">
            <dt className="text-xs font-medium text-muted">Assigned to</dt>
            <dd className="text-text">{conversation.assignedTo ? assignee : "Nobody"}</dd>
          </div>
        )}
      </dl>

      <ConversationControls
        workspaceSlug={workspaceSlug}
        conversationId={conversation.id}
        status={conversation.status}
        assignedTo={conversation.assignedTo}
        permissions={permissions}
        assignees={assignees}
      />
    </aside>
  );
}

/** Shape of the three panes while they load. */
export function InboxSkeleton({ withThread = false }: { withThread?: boolean }) {
  return (
    <div aria-busy="true">
      <span className="sr-only" role="status">
        Loading the inbox
      </span>
      <InboxPanes>
        <div className={cn(PANE, "flex-col gap-3 p-3", withThread ? "hidden lg:flex" : "flex")}>
          <Skeleton className="h-8" />
          {[0, 1, 2, 3, 4].map((row) => (
            <div key={row} className="flex gap-3">
              <Skeleton className="size-8 shrink-0 rounded-full" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-4" />
              </div>
            </div>
          ))}
        </div>
        <div className={cn(PANE, "flex-col gap-3 p-4", withThread ? "flex h-96 lg:h-auto" : "hidden lg:col-span-2 lg:flex")}>
          <Skeleton className="h-10 w-56" />
          <Skeleton className="h-12 w-2/3" />
          <Skeleton className="h-12 w-1/2 self-end" />
          <Skeleton className="h-12 w-3/5" />
        </div>
        {withThread ? (
          <div className={cn(PANE, "flex flex-col items-center gap-3 p-4")}>
            <Skeleton className="size-10 rounded-full" />
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-16" />
          </div>
        ) : null}
      </InboxPanes>
    </div>
  );
}
