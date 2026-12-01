"use client";

import { Bell, CheckCheck, ChevronLeft, ChevronRight } from "lucide-react";
import type { Route } from "next";
import Form from "next/form";
import { useOptimistic, useTransition, type ReactNode } from "react";

import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { focusRing } from "@/components/ui/styles";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils/cn";

import { markAllNotificationsReadAction, markNotificationReadAction } from "../actions";
import type { NotificationDto, NotificationSeverity } from "../types";

/** A notification plus its time as text, formatted on the server in the workspace time zone. */
export type NotificationListItem = NotificationDto & {
  createdAtLabel: string;
};

export type NotificationsListFilter = {
  /** Value of the `filter` query parameter. */
  id: string;
  label: string;
};

export type NotificationsListProps = {
  workspaceSlug: string;
  /** One page, newest first. */
  items: readonly NotificationListItem[];
  /** Unread notifications of the user in this workspace, on every page. */
  unreadCount: number;
  /**
   * The notifications page without a query (`routes.workspace(slug).notifications()`).
   * Filters and pages are GET forms on it, so the state lives in the URL
   * (`?filter=…&cursor=…`) and works without JavaScript.
   */
  baseHref: Route;
  filters: readonly NotificationsListFilter[];
  activeFilterId: string;
  /** Cursors of the neighbouring pages; a missing one disables its button. */
  previousCursor?: string | null;
  nextCursor?: string | null;
};

type ListState = { items: readonly NotificationListItem[]; unreadCount: number };
type OptimisticChange = { type: "read"; id: string; at: string } | { type: "read_all"; at: string };

function applyChange(state: ListState, change: OptimisticChange): ListState {
  if (change.type === "read_all") {
    return {
      items: state.items.map((item) => (item.readAt ? item : { ...item, readAt: change.at })),
      unreadCount: 0,
    };
  }
  const target = state.items.find((item) => item.id === change.id);
  if (!target || target.readAt) return state;
  return {
    items: state.items.map((item) => (item.id === change.id ? { ...item, readAt: change.at } : item)),
    unreadCount: Math.max(state.unreadCount - 1, 0),
  };
}

// Only problems get a label; "info" and "success" need no extra emphasis.
const SEVERITY_BADGES: Partial<Record<NotificationSeverity, { label: string; variant: BadgeVariant }>> = {
  warning: { label: "Warning", variant: "warning" },
  error: { label: "Problem", variant: "danger" },
};

const EMPTY_TEXT: Record<string, { title: string; description: string }> = {
  unread: { title: "Nothing unread", description: "You have read every notification in this workspace." },
  problems: { title: "No problems reported", description: "Warnings and failures will be listed here." },
};

/** One page button: a GET form that keeps the filter and carries the cursor. Disabled without a cursor. */
function PageForm({
  baseHref,
  filter,
  cursor,
  children,
}: {
  baseHref: Route;
  filter: string;
  cursor: string | null;
  children: ReactNode;
}) {
  return (
    <Form action={baseHref}>
      <input type="hidden" name="filter" value={filter} />
      {cursor ? <input type="hidden" name="cursor" value={cursor} /> : null}
      <button type="submit" disabled={!cursor} className={buttonVariants({ variant: "secondary", size: "sm" })}>
        {children}
      </button>
    </Form>
  );
}

/**
 * The full notification list: filters as links, mark as read, and "Previous / Next".
 * Titles and bodies come from platform and user input and are rendered as plain text.
 */
export function NotificationsList({
  workspaceSlug,
  items,
  unreadCount,
  baseHref,
  filters,
  activeFilterId,
  previousCursor,
  nextCursor,
}: NotificationsListProps) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [state, applyOptimistic] = useOptimistic<ListState, OptimisticChange>(
    { items, unreadCount },
    applyChange,
  );

  function markRead(id: string) {
    startTransition(async () => {
      applyOptimistic({ type: "read", id, at: new Date().toISOString() });
      const result = await markNotificationReadAction({ workspaceSlug, notificationId: id });
      if (!result.ok) toast.error("Notification was not marked as read", result.error.message);
    });
  }

  function markAllRead() {
    startTransition(async () => {
      applyOptimistic({ type: "read_all", at: new Date().toISOString() });
      const result = await markAllNotificationsReadAction({ workspaceSlug });
      if (!result.ok) toast.error("Notifications were not marked as read", result.error.message);
    });
  }

  const empty = EMPTY_TEXT[activeFilterId] ?? {
    title: "No notifications yet",
    description: "When something needs your attention in this workspace, it appears here.",
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Filter notifications" className="flex flex-wrap gap-1">
          {filters.map((filter) => {
            const current = filter.id === activeFilterId;
            return (
              // One GET form per filter: <Form> sends the form's fields, not the button's own value.
              <Form key={filter.id} action={baseHref}>
                <input type="hidden" name="filter" value={filter.id} />
                <button
                  type="submit"
                  aria-pressed={current}
                  className={cn(
                    "flex min-h-9 cursor-pointer items-center rounded-control px-3 text-sm whitespace-nowrap motion-safe:transition-colors motion-safe:duration-150",
                    focusRing,
                    current
                      ? "bg-primary-soft font-medium text-primary"
                      : "text-muted hover:bg-surface-2 hover:text-text",
                  )}
                >
                  {filter.label}
                </button>
              </Form>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted" aria-live="polite">
            {state.unreadCount === 0 ? "No unread notifications" : `${state.unreadCount} unread`}
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={markAllRead}
            disabled={state.unreadCount === 0 || pending}
          >
            <CheckCheck aria-hidden="true" className="size-4" />
            Mark all as read
          </Button>
        </div>
      </div>

      {state.items.length === 0 ? (
        <EmptyState icon={<Bell />} title={empty.title} description={empty.description} />
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-card border border-border bg-surface">
          {state.items.map((item) => {
            const unread = item.readAt === null;
            const severity = SEVERITY_BADGES[item.severity];
            return (
              <li key={item.id} className={cn("flex items-start gap-3 p-4", unread && "bg-surface-2")}>
                <span
                  aria-hidden="true"
                  className={cn("mt-1.5 size-2 shrink-0 rounded-full", unread ? "bg-primary" : "bg-transparent")}
                />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-medium wrap-anywhere text-text">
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
                    </h2>
                    {severity ? <Badge variant={severity.variant}>{severity.label}</Badge> : null}
                  </div>
                  {item.body ? <p className="text-sm wrap-anywhere text-muted">{item.body}</p> : null}
                  <p className="text-xs text-muted">
                    <time dateTime={item.createdAt}>{item.createdAtLabel}</time>
                  </p>
                </div>
                {unread ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="shrink-0"
                    aria-label={`Mark as read: ${item.title}`}
                    onClick={() => markRead(item.id)}
                    disabled={pending}
                  >
                    Mark as read
                  </Button>
                ) : (
                  <span className="shrink-0 px-3 py-1.5 text-xs text-muted">Read</span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {previousCursor || nextCursor ? (
        <nav aria-label="Notification pages" className="flex items-center justify-end gap-2">
          <PageForm baseHref={baseHref} filter={activeFilterId} cursor={previousCursor ?? null}>
            <ChevronLeft aria-hidden="true" className="size-4" />
            Previous
          </PageForm>
          <PageForm baseHref={baseHref} filter={activeFilterId} cursor={nextCursor ?? null}>
            Next
            <ChevronRight aria-hidden="true" className="size-4" />
          </PageForm>
        </nav>
      ) : null}
    </div>
  );
}
