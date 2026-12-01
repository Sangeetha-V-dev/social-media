import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import {
  buildCommands,
  CommandPalette,
  CommandPaletteTrigger,
  filterCommands,
  type CommandPaletteProps,
} from "./command-palette";

const WORKSPACES = [
  { slug: "acme", name: "Acme Inc" },
  { slug: "globex", name: "Globex" },
];

function renderPalette(props: Partial<CommandPaletteProps> = {}) {
  return render(<CommandPalette workspaceSlug="acme" role="owner" workspaces={WORKSPACES} {...props} />);
}

function pressShortcut(init: KeyboardEventInit = { ctrlKey: true }) {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", cancelable: true, ...init }));
  });
}

const input = () => screen.getByRole("combobox", { name: "Search commands" });
const optionNames = () => screen.getAllByRole("option").map((option) => option.textContent);
const activeOption = () => screen.getByRole("option", { selected: true });

beforeEach(() => {
  push.mockClear();
});

describe("CommandPalette", () => {
  it("is closed until the shortcut is pressed", () => {
    renderPalette();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it.each([
    ["Ctrl K", { ctrlKey: true }],
    ["⌘ K", { metaKey: true }],
    ["Ctrl Shift K (caps)", { ctrlKey: true, key: "K" }],
  ])("opens with %s and focuses the search field", (_label, init) => {
    renderPalette();
    pressShortcut(init);

    expect(input()).toHaveFocus();
    expect(input()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeInTheDocument();
  });

  it("does not open on K alone or with Alt", () => {
    renderPalette();
    pressShortcut({});
    pressShortcut({ ctrlKey: true, altKey: true });
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("prevents the browser default for the shortcut", () => {
    renderPalette();
    const event = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, cancelable: true });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
  });

  it("closes when the shortcut is pressed again and on Esc", () => {
    renderPalette();
    pressShortcut();
    pressShortcut();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();

    pressShortcut();
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("lists actions, every section and the other workspaces for an owner", () => {
    renderPalette();
    pressShortcut();

    const names = optionNames();
    expect(names[0]).toBe("Create post");
    for (const section of ["Dashboard", "Calendar", "Posts", "Inbox", "Automations", "Team", "Settings", "Notifications"]) {
      expect(names).toContain(section);
    }
    const switcher = screen.getByRole("group", { name: "Switch workspace" });
    expect(within(switcher).getByRole("option", { name: "Globex" })).toBeInTheDocument();
    // The current workspace is not offered as a switch target.
    expect(within(switcher).queryByRole("option", { name: "Acme Inc" })).not.toBeInTheDocument();
  });

  it("offers a viewer only what the role can open", () => {
    renderPalette({ role: "viewer" });
    pressShortcut();

    const names = optionNames();
    expect(names).not.toContain("Create post");
    expect(names).not.toContain("AI Studio");
    expect(names).not.toContain("Automations");
    expect(names).toContain("Dashboard");
    expect(names).toContain("Analytics");
  });

  it("filters while typing and says when nothing matches", () => {
    renderPalette();
    pressShortcut();

    fireEvent.change(input(), { target: { value: "ana" } });
    expect(optionNames()).toEqual(["Analytics"]);

    fireEvent.change(input(), { target: { value: "switch glob" } });
    expect(optionNames()).toEqual(["Globex"]);

    fireEvent.change(input(), { target: { value: "zzz" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByRole("status")).toHaveTextContent("No command matches");
    expect(input()).toHaveAttribute("aria-expanded", "false");
  });

  it("moves with the arrow keys, wraps, and names the active option on the field", () => {
    renderPalette();
    pressShortcut();

    expect(activeOption()).toHaveTextContent("Create post");
    expect(input()).toHaveAttribute("aria-activedescendant", activeOption().id);

    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(activeOption()).toHaveTextContent("Dashboard");
    expect(input()).toHaveAttribute("aria-activedescendant", activeOption().id);

    fireEvent.keyDown(input(), { key: "ArrowUp" });
    fireEvent.keyDown(input(), { key: "ArrowUp" });
    expect(activeOption()).toHaveTextContent("All workspaces");

    fireEvent.keyDown(input(), { key: "Home" });
    expect(activeOption()).toHaveTextContent("Create post");
    fireEvent.keyDown(input(), { key: "End" });
    expect(activeOption()).toHaveTextContent("All workspaces");
  });

  it("opens the selected command with Enter and closes", () => {
    renderPalette();
    pressShortcut();

    fireEvent.change(input(), { target: { value: "cal" } });
    fireEvent.keyDown(input(), { key: "Enter" });

    expect(push).toHaveBeenCalledExactlyOnceWith("/w/acme/calendar");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("creates a post, switches workspace and opens on click", () => {
    renderPalette();
    pressShortcut();
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(push).toHaveBeenLastCalledWith("/w/acme/create");

    pressShortcut();
    fireEvent.click(screen.getByRole("option", { name: "Globex" }));
    expect(push).toHaveBeenLastCalledWith("/w/globex/dashboard");
  });

  it("does nothing on Enter when nothing matches", () => {
    renderPalette();
    pressShortcut();
    fireEvent.change(input(), { target: { value: "zzz" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(push).not.toHaveBeenCalled();
  });

  it("starts empty again each time it opens", () => {
    renderPalette();
    pressShortcut();
    fireEvent.change(input(), { target: { value: "ana" } });
    pressShortcut();
    pressShortcut();
    expect(input()).toHaveValue("");
    expect(activeOption()).toHaveTextContent("Create post");
  });
});

describe("CommandPaletteTrigger", () => {
  it("opens the palette mounted elsewhere", () => {
    render(
      <>
        <CommandPaletteTrigger />
        <CommandPalette workspaceSlug="acme" role="editor" workspaces={WORKSPACES} />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open the command palette" }));
    expect(input()).toHaveFocus();
  });
});

describe("command list", () => {
  it("follows the navigation configuration for each role", () => {
    const labels = (role: CommandPaletteProps["role"]) =>
      buildCommands({ workspaceSlug: "acme", role, workspaces: [] }).map((command) => command.label);

    expect(labels("admin")).toContain("Automations");
    expect(labels("editor")).not.toContain("Automations");
    expect(labels("contributor")).toContain("Create post");
    expect(labels("viewer")).not.toContain("Create post");
    // "Create" appears once, as the action.
    expect(labels("owner").filter((label) => label.startsWith("Create"))).toEqual(["Create post"]);
  });

  it("matches every word, in any order, ignoring case", () => {
    const commands = buildCommands({ workspaceSlug: "acme", role: "owner", workspaces: WORKSPACES });
    expect(filterCommands(commands, "  POST create ").map((command) => command.label)).toEqual(["Create post"]);
    expect(filterCommands(commands, "")).toHaveLength(commands.length);
  });
});
