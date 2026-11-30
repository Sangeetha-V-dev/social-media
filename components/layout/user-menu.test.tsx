import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Route } from "next";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { UserMenu } from "./user-menu";

const PROFILE = "/w/acme/settings/profile" as Route;

function renderMenu(overrides: Partial<Parameters<typeof UserMenu>[0]> = {}) {
  const signOutAction = vi.fn(async () => {});
  render(
    <UserMenu
      name="Olivia Owner"
      email="owner@acme.test"
      profileHref={PROFILE}
      signOutAction={signOutAction}
      {...overrides}
    />,
  );
  return { signOutAction, trigger: screen.getByRole("button", { name: "Account menu for Olivia Owner" }) };
}

beforeEach(() => {
  document.cookie = "theme=; path=/; max-age=0";
  document.documentElement.classList.remove("dark");
  // jsdom has no matchMedia; the theme helper asks it for the system preference.
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
});

describe("UserMenu", () => {
  it("shows who is signed in and links to the profile", async () => {
    const { trigger } = renderMenu();
    await userEvent.click(trigger);

    expect(screen.getByText("owner@acme.test")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Profile" })).toHaveAttribute("href", PROFILE);
  });

  it("applies the chosen theme, stores it and reports it", async () => {
    const onThemeChange = vi.fn();
    const { trigger } = renderMenu({ onThemeChange });

    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole("menuitem", { name: "Dark theme" }));

    expect(document.documentElement).toHaveClass("dark");
    expect(document.cookie).toContain("theme=dark");
    expect(onThemeChange).toHaveBeenCalledWith("dark");

    await userEvent.click(trigger);
    expect(screen.getByRole("menuitem", { name: /^Dark theme\s*\(selected\)$/ })).toBeInTheDocument();
  });

  it("uses the profile theme on a browser without a theme cookie, and never overrides a cookie", () => {
    renderMenu({ profileTheme: "dark" });
    expect(document.documentElement).toHaveClass("dark");

    cleanup();
    document.cookie = "theme=light; path=/";
    document.documentElement.classList.remove("dark");
    renderMenu({ profileTheme: "dark" });
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("signs out through the form action", async () => {
    const { signOutAction, trigger } = renderMenu();

    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));

    await waitFor(() => expect(signOutAction).toHaveBeenCalledTimes(1));
  });
});
