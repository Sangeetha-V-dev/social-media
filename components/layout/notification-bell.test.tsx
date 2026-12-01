import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Route } from "next";
import { describe, expect, it, vi } from "vitest";

import { NotificationBell, type NotificationBellItem } from "./notification-bell";

const VIEW_ALL = "/w/acme/notifications" as Route;

const ITEMS: NotificationBellItem[] = [
  {
    id: "n1",
    title: "Post failed on LinkedIn",
    body: "The token expired. <b>Reconnect</b> the account.",
    severity: "error",
    actionUrl: "/w/acme/posts/p1",
    readAt: null,
    createdAt: "2026-11-29T09:00:00.000Z",
  },
  {
    id: "n2",
    title: "Post published",
    body: null,
    severity: "success",
    actionUrl: null,
    readAt: "2026-11-29T08:00:00.000Z",
    createdAt: "2026-11-29T07:00:00.000Z",
  },
];

function renderBell(overrides: Partial<Parameters<typeof NotificationBell>[0]> = {}) {
  const onMarkRead = vi.fn();
  const onMarkAllRead = vi.fn();
  render(
    <>
      <NotificationBell
        items={ITEMS}
        unreadCount={1}
        viewAllHref={VIEW_ALL}
        onMarkRead={onMarkRead}
        onMarkAllRead={onMarkAllRead}
        {...overrides}
      />
      <button type="button">Outside</button>
    </>,
  );
  return { onMarkRead, onMarkAllRead };
}

describe("NotificationBell", () => {
  it("names the button with the unread count and starts closed", () => {
    renderBell();
    const button = screen.getByRole("button", { name: "Notifications, 1 unread" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("says when nothing is unread and caps the visible count at 99+", () => {
    renderBell({ unreadCount: 0 });
    expect(screen.getByRole("button", { name: "Notifications, none unread" })).toBeInTheDocument();

    cleanup();
    renderBell({ unreadCount: 250 });
    const many = screen.getByRole("button", { name: "Notifications, 250 unread" });
    expect(within(many).getByText("99+")).toBeInTheDocument();
  });

  it("lists the notifications as plain text with a link and a mark-as-read control", async () => {
    const { onMarkRead } = renderBell();
    await userEvent.click(screen.getByRole("button", { name: /^Notifications/ }));

    const panel = screen.getByRole("dialog", { name: "Notifications" });
    expect(within(panel).getAllByRole("listitem")).toHaveLength(2);
    expect(within(panel).getByRole("link", { name: "Post failed on LinkedIn" })).toHaveAttribute(
      "href",
      "/w/acme/posts/p1",
    );
    // Markup in a notification is shown as text, never rendered.
    expect(within(panel).getByText(/<b>Reconnect<\/b>/)).toBeInTheDocument();
    expect(within(panel).getByText("Problem")).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: "View all notifications" })).toHaveAttribute(
      "href",
      VIEW_ALL,
    );

    await userEvent.click(
      within(panel).getByRole("button", { name: "Mark as read: Post failed on LinkedIn" }),
    );
    expect(onMarkRead).toHaveBeenCalledWith("n1");
    expect(
      within(panel).queryByRole("button", { name: "Mark as read: Post published" }),
    ).not.toBeInTheDocument();
  });

  it("marks everything as read from the panel header", async () => {
    const { onMarkAllRead } = renderBell();
    await userEvent.click(screen.getByRole("button", { name: /^Notifications/ }));
    await userEvent.click(screen.getByRole("button", { name: "Mark all as read" }));
    expect(onMarkAllRead).toHaveBeenCalledTimes(1);
  });

  it("closes on Esc with focus back on the bell, and on a click outside", async () => {
    renderBell();
    const button = screen.getByRole("button", { name: /^Notifications/ });

    await userEvent.click(button);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(button).toHaveFocus();

    await userEvent.click(button);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows an empty state and no mark-all button when there is nothing", async () => {
    renderBell({ items: [], unreadCount: 0 });
    await userEvent.click(screen.getByRole("button", { name: /^Notifications/ }));
    expect(screen.getByText(/No notifications yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark all as read" })).not.toBeInTheDocument();
  });

  it("shows the load error instead of the list", async () => {
    renderBell({ items: [], unreadCount: 0, errorMessage: "Notifications could not be loaded." });
    await userEvent.click(screen.getByRole("button", { name: /^Notifications/ }));
    expect(screen.getByRole("alert")).toHaveTextContent("Notifications could not be loaded.");
    expect(screen.queryByText(/No notifications yet/)).not.toBeInTheDocument();
  });
});
