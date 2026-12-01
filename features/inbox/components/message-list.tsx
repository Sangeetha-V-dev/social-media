"use client";

import { useEffect, useRef } from "react";

import { UntrustedText } from "@/features/engagement/components/untrusted-text";
import { LINK_REL } from "@/features/engagement/linkify";
import { cn } from "@/lib/utils/cn";
import { formatRelativeTime } from "@/lib/utils/format";

import { MESSAGE_TYPE_LABELS, type MessageDto } from "../types";

export type MessageListProps = {
  messages: readonly MessageDto[];
  /** Name of the other person, for the accessible label of their messages. */
  participantName: string;
  /** Name of the connected account, for the label of sent messages. */
  accountName: string;
  hasOlderMessages: boolean;
  /** Request time as an ISO string, so server and browser render the same relative times. */
  now: string;
};

/** The messages of one conversation, oldest first. Keeps the newest message in view. */
export function MessageList({ messages, participantName, accountName, hasOlderMessages, now }: MessageListProps) {
  const endRef = useRef<HTMLDivElement>(null);
  const lastId = messages.at(-1)?.id;
  const clock = new Date(now);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [lastId]);

  return (
    <div
      role="log"
      aria-label={`Messages with ${participantName}`}
      // A scrollable region must be reachable with the keyboard.
      tabIndex={0}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      {hasOlderMessages ? (
        <p className="text-center text-xs text-muted">
          Only the most recent messages are shown. Older ones stay on the platform.
        </p>
      ) : null}
      {messages.length === 0 ? (
        <p className="m-auto max-w-sm text-center text-sm text-muted">
          No messages have been synced for this conversation yet.
        </p>
      ) : null}
      {messages.map((message) => {
        const outbound = message.direction === "outbound";
        return (
          <article
            key={message.id}
            aria-label={`${outbound ? accountName : participantName}, ${formatRelativeTime(message.sentAt, clock)}`}
            className={cn("flex max-w-[85%] flex-col gap-1", outbound ? "items-end self-end" : "items-start self-start")}
          >
            <div
              className={cn(
                "flex flex-col gap-2 rounded-card border px-3 py-2 text-sm text-text",
                outbound ? "border-transparent bg-primary-soft" : "border-border bg-surface-2",
              )}
            >
              {message.body ? <UntrustedText text={message.body} /> : null}
              {message.attachments.map((attachment, index) => (
                <p key={index} className="text-sm">
                  <span className="text-muted">{MESSAGE_TYPE_LABELS[attachment.type]} attachment</span>
                  {attachment.url ? (
                    <>
                      {" · "}
                      <a
                        href={attachment.url}
                        target="_blank"
                        rel={LINK_REL}
                        className="text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      >
                        Open<span className="sr-only"> attachment in a new tab</span>
                      </a>
                    </>
                  ) : null}
                </p>
              ))}
              {!message.body && message.attachments.length === 0 ? (
                <p className="text-muted">{MESSAGE_TYPE_LABELS[message.messageType]} without text</p>
              ) : null}
            </div>
            <p className="px-1 text-xs text-muted">
              <time dateTime={message.sentAt}>{formatRelativeTime(message.sentAt, clock)}</time>
              {message.status === "failed" ? " · Not delivered" : null}
              {outbound && message.senderType === "automation" ? " · Sent by an automation" : null}
            </p>
          </article>
        );
      })}
      <div ref={endRef} />
    </div>
  );
}
