"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { createClient } from "@/lib/supabase/client";

import { INBOX_EVENTS, inboxBroadcastSchema, inboxChannelName, type InboxEvent } from "../types";

export type EngagementLiveProps = {
  /** Verified workspace id from the server. Names the private channel. */
  workspaceId: string;
  /** Which broadcasts make this screen re-read its data. */
  events?: readonly InboxEvent[];
};

const REFRESH_DELAY_MS = 400;

/**
 * Live updates for the comments and inbox screens. Subscribes to the workspace's private
 * Realtime channel and re-reads the server data when something changes. The broadcast
 * carries ids only and is never rendered. Renders nothing.
 */
export function EngagementLive({ workspaceId, events = INBOX_EVENTS }: EngagementLiveProps) {
  const router = useRouter();
  const eventKey = events.join(",");

  useEffect(() => {
    const supabase = createClient();
    const wanted = eventKey.split(",").filter((name): name is InboxEvent =>
      (INBOX_EVENTS as readonly string[]).includes(name),
    );
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let channel: ReturnType<typeof supabase.channel> | null = null;

    // Several rows often change together (a message and its conversation): refresh once.
    const scheduleRefresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => router.refresh(), REFRESH_DELAY_MS);
    };

    async function subscribe() {
      try {
        // Private channels are authorized with the user's token (RLS on realtime.messages).
        await supabase.realtime.setAuth();
      } catch {
        // Without a token there are no live updates; the data still loads with each page.
        return;
      }
      if (cancelled) return;

      let next = supabase.channel(inboxChannelName(workspaceId), { config: { private: true } });
      for (const event of wanted) {
        next = next.on("broadcast", { event }, (message) => {
          if (inboxBroadcastSchema.safeParse(message.payload).success) scheduleRefresh();
        });
      }
      channel = next.subscribe();
    }

    void subscribe();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [workspaceId, eventKey, router]);

  return null;
}
