"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useOptimistic, useTransition } from "react";

import { NotificationBell } from "@/components/layout/notification-bell";
import { useToast } from "@/components/ui/toast";
import { createClient } from "@/lib/supabase/client";

import { markAllNotificationsReadAction, markNotificationReadAction } from "../actions";
import { notificationCreatedPayloadSchema } from "../schemas";
import {
  NOTIFICATION_CREATED_EVENT,
  notificationsChannelName,
  type NotificationDto,
} from "../types";

type BellState = { items: readonly NotificationDto[]; unreadCount: number };

type OptimisticChange = { type: "read"; id: string; at: string } | { type: "read_all"; at: string };

function applyChange(state: BellState, change: OptimisticChange): BellState {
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

export type NotificationBellLiveProps = {
  /** Verified id of the signed-in user (from the server). Names the private channel. */
  userId: string;
  workspaceId: string;
  workspaceSlug: string;
  /** Latest notifications, newest first, read on the server. */
  items: readonly NotificationDto[];
  unreadCount: number;
  viewAllHref: Route;
  /** Set when the server could not load the notifications. */
  errorMessage?: string | null;
};

/**
 * The notifications bell with live updates. Subscribes to the user's private
 * Realtime channel and re-reads the server data when a notification arrives;
 * the broadcast itself carries ids only and is never rendered.
 */
export function NotificationBellLive({
  userId,
  workspaceId,
  workspaceSlug,
  items,
  unreadCount,
  viewAllHref,
  errorMessage,
}: NotificationBellLiveProps) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [state, applyOptimistic] = useOptimistic<BellState, OptimisticChange>(
    { items, unreadCount },
    applyChange,
  );

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;

    async function subscribe() {
      try {
        // Private channels are authorized with the user's token (RLS on realtime.messages).
        await supabase.realtime.setAuth();
      } catch {
        // Without a token there are no live updates; the list still loads with each page.
        return;
      }
      if (cancelled) return;

      channel = supabase
        .channel(notificationsChannelName(userId), { config: { private: true } })
        .on("broadcast", { event: NOTIFICATION_CREATED_EVENT }, (message) => {
          const payload = notificationCreatedPayloadSchema.safeParse(message.payload);
          if (!payload.success || payload.data.workspace_id !== workspaceId) return;
          router.refresh();
        })
        .subscribe();
    }

    void subscribe();

    return () => {
      cancelled = true;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [userId, workspaceId, router]);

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

  return (
    <NotificationBell
      items={state.items}
      unreadCount={state.unreadCount}
      viewAllHref={viewAllHref}
      onMarkRead={markRead}
      onMarkAllRead={markAllRead}
      pending={pending}
      errorMessage={errorMessage}
    />
  );
}
