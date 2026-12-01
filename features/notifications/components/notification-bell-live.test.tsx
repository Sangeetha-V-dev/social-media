import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Route } from "next";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";

import type { NotificationDto } from "../types";
import { NotificationBellLive } from "./notification-bell-live";

const USER_ID = "a0000000-0000-4000-8000-000000000001";
const WORKSPACE_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const NOTIFICATION_ID = "cccccccc-0000-4000-8000-000000000001";

type BroadcastHandler = (message: { payload: unknown }) => void;

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  setAuth: vi.fn(),
  channel: vi.fn(),
  removeChannel: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
  order: [] as string[],
  handlers: [] as { event: string; handler: (message: { payload: unknown }) => void }[],
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    realtime: { setAuth: mocks.setAuth },
    channel: mocks.channel,
    removeChannel: mocks.removeChannel,
  }),
}));

vi.mock("../actions", () => ({
  markNotificationReadAction: mocks.markRead,
  markAllNotificationsReadAction: mocks.markAllRead,
}));

const ITEMS: NotificationDto[] = [
  {
    id: NOTIFICATION_ID,
    type: "post.failed",
    severity: "error",
    title: "Post failed on LinkedIn",
    body: null,
    actionUrl: null,
    readAt: null,
    createdAt: "2026-11-29T09:00:00.000Z",
  },
];

function renderBell() {
  return render(
    <ToastProvider>
      <NotificationBellLive
        userId={USER_ID}
        workspaceId={WORKSPACE_ID}
        workspaceSlug="acme"
        items={ITEMS}
        unreadCount={1}
        viewAllHref={"/w/acme/notifications" as Route}
      />
    </ToastProvider>,
  );
}

function emit(payload: unknown) {
  const handler: BroadcastHandler | undefined = mocks.handlers[0]?.handler;
  if (!handler) throw new Error("No broadcast handler registered");
  act(() => handler({ payload }));
}

beforeEach(() => {
  mocks.order.length = 0;
  mocks.handlers.length = 0;
  mocks.refresh.mockReset();
  mocks.removeChannel.mockReset().mockResolvedValue("ok");
  mocks.markRead.mockReset().mockResolvedValue({ ok: true, data: undefined });
  mocks.markAllRead.mockReset().mockResolvedValue({ ok: true, data: undefined });
  mocks.setAuth.mockReset().mockImplementation(async () => {
    mocks.order.push("setAuth");
  });
  mocks.channel.mockReset().mockImplementation(() => {
    mocks.order.push("channel");
    const channel = {
      on(_type: string, filter: { event: string }, handler: BroadcastHandler) {
        mocks.handlers.push({ event: filter.event, handler });
        return channel;
      },
      subscribe() {
        mocks.order.push("subscribe");
        return channel;
      },
    };
    return channel;
  });
});

describe("NotificationBellLive", () => {
  it("authorizes Realtime, then subscribes to the user's private channel", async () => {
    renderBell();

    await waitFor(() => expect(mocks.order).toEqual(["setAuth", "channel", "subscribe"]));
    expect(mocks.channel).toHaveBeenCalledWith(`user:${USER_ID}:notifications`, {
      config: { private: true },
    });
    expect(mocks.handlers.map((entry) => entry.event)).toEqual(["notification.created"]);
  });

  it("re-reads the server data when a notification for this workspace arrives", async () => {
    renderBell();
    await waitFor(() => expect(mocks.handlers).toHaveLength(1));

    emit({ id: NOTIFICATION_ID, workspace_id: WORKSPACE_ID, type: "post.failed", severity: "error" });

    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("ignores events for another workspace and malformed payloads", async () => {
    renderBell();
    await waitFor(() => expect(mocks.handlers).toHaveLength(1));

    emit({ id: NOTIFICATION_ID, workspace_id: OTHER_WORKSPACE_ID });
    emit({ workspace_id: "not-a-uuid" });
    emit("<script>alert(1)</script>");

    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("removes the channel when it unmounts", async () => {
    const { unmount } = renderBell();
    await waitFor(() => expect(mocks.handlers).toHaveLength(1));

    unmount();

    expect(mocks.removeChannel).toHaveBeenCalledTimes(1);
  });

  it("does not subscribe when Realtime cannot be authorized", async () => {
    mocks.setAuth.mockRejectedValue(new Error("no session"));
    renderBell();

    await waitFor(() => expect(mocks.setAuth).toHaveBeenCalledTimes(1));
    expect(mocks.channel).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Notifications, 1 unread" })).toBeInTheDocument();
  });

  it("marks one notification as read through the Server Action", async () => {
    renderBell();
    await userEvent.click(screen.getByRole("button", { name: /^Notifications/ }));
    await userEvent.click(
      screen.getByRole("button", { name: "Mark as read: Post failed on LinkedIn" }),
    );

    await waitFor(() =>
      expect(mocks.markRead).toHaveBeenCalledWith({
        workspaceSlug: "acme",
        notificationId: NOTIFICATION_ID,
      }),
    );
  });

  it("tells the user when marking all as read fails", async () => {
    mocks.markAllRead.mockResolvedValue({
      ok: false,
      error: { code: "INTERNAL", message: "The notifications could not be marked as read. Try again." },
    });
    renderBell();
    await userEvent.click(screen.getByRole("button", { name: /^Notifications/ }));
    await userEvent.click(screen.getByRole("button", { name: "Mark all as read" }));

    expect(await screen.findByText("Notifications were not marked as read")).toBeInTheDocument();
    expect(mocks.markAllRead).toHaveBeenCalledWith({ workspaceSlug: "acme" });
  });
});
