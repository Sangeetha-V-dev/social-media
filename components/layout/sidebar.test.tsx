import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Sidebar } from "./sidebar";
import { parseSidebarCollapsed, SIDEBAR_COLLAPSED_COOKIE } from "./sidebar-state";

const navigation = vi.hoisted(() => ({ pathname: "/w/acme/dashboard" }));

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
}));

function readCookie(): string | undefined {
  return document.cookie
    .split("; ")
    .find((part) => part.startsWith(`${SIDEBAR_COLLAPSED_COOKIE}=`))
    ?.split("=")[1];
}

beforeEach(() => {
  navigation.pathname = "/w/acme/dashboard";
  document.cookie = `${SIDEBAR_COLLAPSED_COOKIE}=; path=/; max-age=0`;
});

describe("Sidebar", () => {
  it("renders the grouped links for an owner inside a labelled nav", () => {
    render(<Sidebar workspaceSlug="acme" role="owner" />);

    const nav = screen.getByRole("navigation", { name: "Workspace" });
    expect(within(nav).getAllByRole("link")).toHaveLength(14);
    expect(within(nav).getByRole("list", { name: "Engage" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Automations" })).toHaveAttribute(
      "href",
      "/w/acme/automations",
    );
    expect(within(nav).getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/w/acme/settings/profile",
    );
  });

  it("hides the items a viewer cannot use", () => {
    render(<Sidebar workspaceSlug="acme" role="viewer" />);

    expect(screen.queryByRole("link", { name: "Create" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "AI Studio" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Automations" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Analytics" })).toBeInTheDocument();
  });

  it("marks only the current section, including pages below it", () => {
    navigation.pathname = "/w/acme/posts/123/edit";
    render(<Sidebar workspaceSlug="acme" role="owner" />);

    const active = screen.getByRole("link", { name: "Posts" });
    expect(active).toHaveAttribute("aria-current", "page");
    expect(active).toHaveClass("bg-primary-soft", "text-primary");
    expect(screen.getAllByRole("link", { current: "page" })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Dashboard" })).not.toHaveAttribute("aria-current");
  });

  it("collapses to icons, keeps the link names and stores the choice in the cookie", async () => {
    const { container } = render(<Sidebar workspaceSlug="acme" role="owner" />);
    const root = container.firstElementChild;
    expect(root).toHaveClass("w-64");

    await userEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));

    expect(root).toHaveClass("w-16");
    expect(root).toHaveAttribute("data-collapsed", "true");
    expect(parseSidebarCollapsed(readCookie())).toBe(true);
    // Labels are visually hidden but still name the links.
    expect(screen.getByRole("link", { name: "Calendar" })).toHaveAttribute("title", "Calendar");

    const expand = screen.getByRole("button", { name: "Expand sidebar" });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(expand);

    expect(root).toHaveClass("w-64");
    expect(parseSidebarCollapsed(readCookie())).toBe(false);
  });

  it("starts collapsed when the server read the cookie as collapsed", () => {
    const { container } = render(<Sidebar workspaceSlug="acme" role="owner" defaultCollapsed />);
    expect(container.firstElementChild).toHaveClass("w-16");
    expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeInTheDocument();
  });

  it("shows the footer only when expanded and real badge counts only when given", async () => {
    render(
      <Sidebar
        workspaceSlug="acme"
        role="owner"
        footer={<p>Plan usage</p>}
        badges={{ inbox: 3, comments: 0 }}
      />,
    );
    expect(screen.getByText("Plan usage")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^Inbox\s*\(3\)$/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Comments" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(screen.queryByText("Plan usage")).not.toBeInTheDocument();
  });
});

describe("parseSidebarCollapsed", () => {
  it("treats only the value 1 as collapsed", () => {
    expect(parseSidebarCollapsed("1")).toBe(true);
    expect(parseSidebarCollapsed("0")).toBe(false);
    expect(parseSidebarCollapsed(undefined)).toBe(false);
    expect(parseSidebarCollapsed("true")).toBe(false);
  });
});
