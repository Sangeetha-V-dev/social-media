"use client";

import type { Route } from "next";
import { Bell, CheckCheck } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { focusRing } from "@/components/ui/styles";
import { cn } from "@/lib/utils/cn";
import { formatRelativeTime } from "@/lib/utils/format";

export type NotificationBellSeverity = "info" | "success" | "warning" | "error";

export type NotificationBellItem = {
  id: string;
  title: string;
  body: string | null;
  severity: NotificationBellSeverity;
  /** Internal path (starts with one `/`) to open, or null. */
  actionUrl: string | null;
  /** ISO timestamp, or null while unread. */
  readAt: string | null;
  /** ISO timestamp. */
  createdAt: string;
};

export type NotificationBellProps = {
  /** Newest first. The bell shows what it is given (the latest ten). */
  items: readonly NotificationBellItem[];
  /** Total unread, which can be more than the unread items in `items`. */
  unreadCount: number;
  /** The full notifications page. */
  viewAllHref: Route;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  /** True while a mark-as-read request runs. */
  pending?: boolean;
  /** Shown instead of the list when the notifications could not be loaded. */
  errorMessage?: string | null;
  className?: string;
};

// Only problems get a label; "info" and "success" need no extra emphasis.
const SEVERITY_BADGES: Partial<Record<NotificationBellSeverity, { label: string; variant: BadgeVariant }>> = {
  warning: { label: "Warning", variant: "warning" },
  error: { label: "Problem", variant: "danger" },
};

const MAX_BADGE_COUNT = 99;

/**
 * Bell button with the unread count and a panel of the latest notifications.
 * Presentational: data and the mark-as-read callbacks come from the feature.
 * Notification text is platform- and user-derived, so it is rendered as plain text.
 */
export function NotificationBell({
  items,
  unreadCount,
  viewAllHref,
  onMarkRead,
  onMarkAllRead,
  pending = false,
  errorMessage,
  className,
}: NotificationBellProps) {
  // The time the panel was opened doubles as the open flag and as "now" for relative times.
  const [openedAt, setOpenedAt] = useState<Date | null>(null);
  const open = openedAt !== null;
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const headingId = useId();

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setOpenedAt(null);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function close({ returnFocus }: { returnFocus: boolean }) {
    setOpenedAt(null);
    if (returnFocus) buttonRef.current?.focus();
  }

  const countText = unreadCount > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : String(unreadCount);
  const buttonLabel =
    unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications, none unread";

  return (
    <div
      ref={rootRef}
      className={cn("sm:relative", className)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          close({ returnFocus: true });
        }
      }}
    >
      <IconButton
        ref={buttonRef}
        aria-label={buttonLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpenedAt(open ? null : new Date())}
        className="relative"
      >
        <Bell aria-hidden="true" />
        {unreadCount > 0 ? (
          <span
            aria-hidden="true"
            className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[0.625rem] leading-none font-semibold text-primary-fg tabular-nums"
          >
            {countText}
          </span>
        ) : null}
      </IconButton>

      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-labelledby={headingId}
          className="fixed inset-x-4 top-14 z-50 mt-1 flex max-h-[min(32rem,calc(100dvh-5rem))] flex-col overflow-hidden rounded-card border border-border bg-surface text-text shadow-popover sm:absolute sm:inset-x-auto sm:top-full sm:right-0 sm:w-96"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <h2 id={headingId} className="text-sm font-medium text-text">
              Notifications
            </h2>
            {unreadCount > 0 && !errorMessage ? (
              <Button variant="ghost" size="sm" loading={pending} onClick={onMarkAllRead}>
                {pending ? null : <CheckCheck aria-hidden="true" className="size-4" />}
                Mark all as read
              </Button>
            ) : null}
          </div>

          {errorMessage ? (
            <p role="alert" className="px-4 py-8 text-center text-sm text-muted">
              {errorMessage}
            </p>
          ) : items.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-muted">
              No notifications yet. Failed posts, approvals and account problems will show up here.
            </p>
          ) : (
            <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
              {items.map((item) => {
                const unread = item.readAt === null;
                const severity = SEVERITY_BADGES[item.severity];
                return (
                  <li key={item.id} className={cn("flex flex-col gap-1 px-4 py-3", unread && "bg-surface-2")}>
                    <div className="flex items-start gap-2">
                      <span
                        aria-hidden="true"
                        className={cn(
                          "mt-1.5 size-2 shrink-0 rounded-full",
                          unread ? "bg-primary" : "bg-transparent",
                        )}
                      />
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <p className="text-sm font-medium wrap-anywhere text-text">
                          {unread ? <span className="sr-only">Unread: </span> : null}
                          {item.actionUrl ? (
                            // Stored paths are not known to typed routes, so this is a plain anchor.
                            <a
                              href={item.actionUrl}
                              className={cn("rounded-xs underline-offset-4 hover:underline", focusRing)}
                            >
                              {item.title}
                            </a>
                          ) : (
                            item.title
                          )}
                        </p>
                        {item.body ? (
                          <p className="line-clamp-3 text-sm wrap-anywhere text-muted">{item.body}</p>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                          {severity ? <Badge variant={severity.variant}>{severity.label}</Badge> : null}
                          <time dateTime={item.createdAt}>
                            {formatRelativeTime(item.createdAt, openedAt ?? undefined)}
                          </time>
                          {unread ? (
                            <Button
                              variant="link"
                              disabled={pending}
                              aria-label={`Mark as read: ${item.title}`}
                              onClick={() => onMarkRead(item.id)}
                              className="ml-auto text-xs"
                            >
                              Mark as read
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="border-t border-border px-4 py-2">
            <Link
              href={viewAllHref}
              onClick={() => close({ returnFocus: false })}
              className={cn(
                "inline-flex min-h-8 items-center rounded-xs text-sm font-medium text-primary underline-offset-4 hover:underline",
                focusRing,
              )}
            >
              View all notifications
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
