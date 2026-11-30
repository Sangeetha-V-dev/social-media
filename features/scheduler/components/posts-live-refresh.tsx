"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { createClient } from "@/lib/supabase/client";

import { postStatusChangedSchema, variantStatusChangedSchema } from "../schemas";
import { POST_STATUS_CHANGED_EVENT, postsChannelName, VARIANT_STATUS_CHANGED_EVENT } from "../types";

export type PostsLiveRefreshProps = {
  /** Verified workspace id (from the server). Names the private channel. */
  workspaceId: string;
  /** Only react to changes of this post. Leave out to follow every post of the workspace. */
  postId?: string;
};

const REFRESH_DELAY_MS = 400;

/**
 * Live status: subscribes to the workspace's private Realtime channel and re-reads the server
 * data when a post or one of its targets changes status. The broadcast carries ids and a
 * status only; it is validated and never rendered. Renders nothing. Without a connection the
 * page still shows the state of its last load.
 */
export function PostsLiveRefresh({ workspaceId, postId }: PostsLiveRefreshProps) {
  const router = useRouter();

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    // A post with four targets changes status several times in a second: refresh once.
    const refreshSoon = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!cancelled) router.refresh();
      }, REFRESH_DELAY_MS);
    };

    async function subscribe() {
      try {
        // Private channels are authorized with the user's token (RLS on realtime.messages).
        await supabase.realtime.setAuth();
      } catch {
        return;
      }
      if (cancelled) return;

      channel = supabase
        .channel(postsChannelName(workspaceId), { config: { private: true } })
        .on("broadcast", { event: POST_STATUS_CHANGED_EVENT }, (message) => {
          const payload = postStatusChangedSchema.safeParse(message.payload);
          if (!payload.success || (postId && payload.data.id !== postId)) return;
          refreshSoon();
        })
        .on("broadcast", { event: VARIANT_STATUS_CHANGED_EVENT }, (message) => {
          const payload = variantStatusChangedSchema.safeParse(message.payload);
          if (!payload.success || (postId && payload.data.post_id !== postId)) return;
          refreshSoon();
        })
        .subscribe();
    }

    void subscribe();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [workspaceId, postId, router]);

  return null;
}
