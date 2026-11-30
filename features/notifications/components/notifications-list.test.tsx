import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Route } from "next";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  markRead: vi.fn(),
  markAllRead: vi.fn(),
  toast: { toast: vi.fn(), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("../actions", () => ({
  markNotificationReadAction: mocks.markRead,
  markAllNotificationsReadAction: mocks.markAllRead,
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));
// The real component navigates on submit; a plain GET form is what it renders without JavaScript.
vi.mock("next/form", () => ({
  default: ({ action, ...props }: ComponentProps<"form"> & { action: string }) => (
    <form method="get" action={action} {...props} />
  ),
}));

import { NotificationsList, type NotificationListItem } from "./notifications-list";

const BASE = "/w/acme/notifications" as Route;

const FILTERS = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "problems", label: "Problems" },
];

const ITEMS: NotificationListItem[] = [
  {
    id: "00000000-0000-4000-8000-000000000001",
    type: "post_failed",
    severity: "error",
    title: "A post could not be published",
    body: "<b>Weekend offer</b> failed on LinkedIn.",
    actionUrl: "/w/acme/posts/1",
    readAt: null,
    createdAt: "2026-11-30T10:00:00+00:00",
    createdAtLabel: "Nov 30, 2026, 10:00 AM",
  },
  {
    id: "00000000-0000-4000-8000-000000000002",
    type: "approval_requested",
    severity: "info",
    title: "A post is waiting for approval",
    body: null,
    actionUrl: null,
    readAt: "2026-11-29T09:00:00+00:00",
    createdAt: "2026-11-29T08:00:00+00:00",
    createdAtLabel: "Nov 29, 2026, 8:00 AM",
  },
];

function renderList(props: Partial<ComponentProps<typeof NotificationsList>> = {}) {
  return render(
    <NotificationsList
      workspaceSlug="acme"
      items={ITEMS}
      unreadCount={1}
      baseHref={BASE}
      filters={FILTERS}
      activeFilterId="all"
      {...props}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.markRead.mockResolvedValue({ ok: true, data: undefined });
  mocks.markAllRead.mockResolvedValue({ ok: true, data: undefined });
});

describe("NotificationsList", () => {
  it("shows each notification as plain text, with a link only for an internal path", () => {
    renderList();

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(screen.getByRole("link", { name: "A post could not be published" })).toHaveAttribute(
      "href",
      "/w/acme/posts/1",
    );
    // Markup in a body stays text.
    expect(screen.getByText("<b>Weekend offer</b> failed on LinkedIn.")).toBeInTheDocument();
    expect(document.querySelector("b")).toBeNull();
    expect(within(items[0] as HTMLElement).getByText("Problem")).toBeInTheDocument();
    expect(within(items[1] as HTMLElement).getByText("Read")).toBeInTheDocument();
    expect(within(items[1] as HTMLElement).queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("1 unread")).toBeInTheDocument();
  });

  it("marks one notification as read", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(screen.getByRole("button", { name: "Mark as read: A post could not be published" }));

    expect(mocks.markRead).toHaveBeenCalledExactlyOnceWith({
      workspaceSlug: "acme",
      notificationId: ITEMS[0]?.id,
    });
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it("marks everything as read", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(screen.getByRole("button", { name: "Mark all as read" }));

    expect(mocks.markAllRead).toHaveBeenCalledExactlyOnceWith({ workspaceSlug: "acme" });
  });

  it("says so when marking as read fails", async () => {
    mocks.markRead.mockResolvedValue({ ok: false, error: { code: "INTERNAL", message: "Try again." } });
    const user = userEvent.setup();
    renderList();

    await user.click(screen.getByRole("button", { name: /^Mark as read:/ }));

    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith("Notification was not marked as read", "Try again."),
    );
    // The optimistic change is rolled back.
    expect(screen.getByRole("button", { name: /^Mark as read:/ })).toBeInTheDocument();
  });

  it("disables 'Mark all as read' when nothing is unread", () => {
    renderList({ items: [ITEMS[1] as NotificationListItem], unreadCount: 0 });

    expect(screen.getByRole("button", { name: "Mark all as read" })).toBeDisabled();
    expect(screen.getByText("No unread notifications")).toBeInTheDocument();
  });

  it("marks the active filter and submits each filter as a query parameter", () => {
    renderList({ activeFilterId: "unread" });

    const group = screen.getByRole("group", { name: "Filter notifications" });
    expect(within(group).getByRole("button", { name: "Unread" })).toHaveAttribute("aria-pressed", "true");
    const all = within(group).getByRole("button", { name: "All" });
    expect(all).toHaveAttribute("aria-pressed", "false");
    const form = all.closest("form");
    expect(form).toHaveAttribute("action", BASE);
    expect(form?.querySelector('input[name="filter"]')).toHaveValue("all");
    // A filter always starts on the first page.
    expect(form?.querySelector('input[name="cursor"]')).toBeNull();
  });

  it("offers only the pages that exist and keeps the filter", () => {
    renderList({ activeFilterId: "problems", nextCursor: "next-cursor", previousCursor: null });

    const pages = screen.getByRole("navigation", { name: "Notification pages" });
    expect(within(pages).getByRole("button", { name: "Previous" })).toBeDisabled();
    const next = within(pages).getByRole("button", { name: "Next" });
    expect(next).toBeEnabled();
    const form = next.closest("form");
    expect(form).toHaveAttribute("action", BASE);
    expect(form?.querySelector('input[name="cursor"]')).toHaveValue("next-cursor");
    expect(form?.querySelector('input[name="filter"]')).toHaveValue("problems");
  });

  it("has no page controls for a single page", () => {
    renderList();
    expect(screen.queryByRole("navigation", { name: "Notification pages" })).not.toBeInTheDocument();
  });

  it.each([
    ["all", "No notifications yet"],
    ["unread", "Nothing unread"],
    ["problems", "No problems reported"],
  ])("explains an empty %s list", (filter, title) => {
    renderList({ items: [], unreadCount: 0, activeFilterId: filter });
    expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
  });
});
