import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Role } from "@/lib/dal/permissions";

import { MobileNav } from "./mobile-nav";
import { NavDrawer, NavDrawerButton, NavDrawerProvider } from "./nav-drawer";

const navigation = vi.hoisted(() => ({ pathname: "/w/acme/dashboard" }));

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
}));

function renderShell(role: Role) {
  return render(
    <NavDrawerProvider>
      <NavDrawerButton />
      <MobileNav workspaceSlug="acme" role={role} />
      <NavDrawer workspaceSlug="acme" role={role} switcher={<p>Acme Inc</p>} />
    </NavDrawerProvider>,
  );
}

const bar = () => screen.getByRole("navigation", { name: "Quick navigation" });

beforeEach(() => {
  navigation.pathname = "/w/acme/dashboard";
});

describe("MobileNav", () => {
  it("shows Dashboard, Calendar, Create, Inbox and More, in that order", () => {
    renderShell("editor");

    const items = within(bar()).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Dashboard",
      "Calendar",
      "Create",
      "Inbox",
      "More",
    ]);
    expect(within(bar()).getByRole("link", { name: "Create" })).toHaveAttribute(
      "href",
      "/w/acme/create",
    );
  });

  it("leaves Create out for a viewer", () => {
    renderShell("viewer");
    expect(within(bar()).queryByRole("link", { name: "Create" })).not.toBeInTheDocument();
    expect(within(bar()).getAllByRole("listitem")).toHaveLength(4);
  });

  it("marks the current tab", () => {
    navigation.pathname = "/w/acme/calendar";
    renderShell("editor");

    expect(within(bar()).getByRole("link", { name: "Calendar" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(bar()).getByRole("link", { name: "Dashboard" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("gives every tab a touch target of at least 44px", () => {
    renderShell("editor");
    for (const control of [
      ...within(bar()).getAllByRole("link"),
      within(bar()).getByRole("button", { name: "More" }),
    ]) {
      // min-h-14 is 56px; the tabs share the full width of the bar.
      expect(control).toHaveClass("min-h-14", "w-full");
    }
  });

  it("opens the navigation drawer from More and closes it again", async () => {
    renderShell("viewer");
    const more = within(bar()).getByRole("button", { name: "More" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("navigation", { name: "Workspace menu" })).not.toBeInTheDocument();

    await userEvent.click(more);

    const drawerNav = screen.getByRole("navigation", { name: "Workspace menu" });
    expect(within(drawerNav).getByRole("link", { name: "Team" })).toBeInTheDocument();
    expect(within(drawerNav).queryByRole("link", { name: "Automations" })).not.toBeInTheDocument();
    expect(screen.getByText("Acme Inc")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("navigation", { name: "Workspace menu" })).not.toBeInTheDocument();
  });

  it("opens the same drawer from the header button and closes it when a link is followed", async () => {
    renderShell("owner");

    await userEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    const drawerNav = screen.getByRole("navigation", { name: "Workspace menu" });

    const link = within(drawerNav).getByRole("link", { name: "Analytics" });
    // jsdom does not navigate; stop the default so the click only runs the handlers.
    link.addEventListener("click", (event) => event.preventDefault());
    await userEvent.click(link);

    expect(screen.queryByRole("navigation", { name: "Workspace menu" })).not.toBeInTheDocument();
  });
});
