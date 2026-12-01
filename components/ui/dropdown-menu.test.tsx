import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from "./dropdown-menu";

function renderMenu() {
  const onEdit = vi.fn();
  const onExport = vi.fn();
  render(
    <>
      <DropdownMenu trigger="Actions">
        <DropdownMenuItem onSelect={onEdit}>Edit</DropdownMenuItem>
        <DropdownMenuItem>Duplicate</DropdownMenuItem>
        <DropdownMenuItem disabled onSelect={onExport}>
          Export
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="danger">Delete</DropdownMenuItem>
      </DropdownMenu>
      <button type="button">Outside</button>
    </>,
  );
  return { onEdit, onExport, trigger: screen.getByRole("button", { name: "Actions" }) };
}

const item = (name: string) => screen.getByRole("menuitem", { name });

describe("DropdownMenu", () => {
  it("is closed at first and opens on click with focus on the first item", async () => {
    const { trigger } = renderMenu();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");

    await userEvent.click(trigger);

    expect(screen.getByRole("menu")).toHaveAccessibleName("Actions");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(item("Edit")).toHaveFocus();
  });

  it("moves with the arrow keys, Home and End, skipping disabled items and wrapping", async () => {
    const { trigger } = renderMenu();
    trigger.focus();

    await userEvent.keyboard("{ArrowDown}");
    expect(item("Edit")).toHaveFocus();

    await userEvent.keyboard("{ArrowDown}");
    expect(item("Duplicate")).toHaveFocus();

    await userEvent.keyboard("{ArrowDown}");
    expect(item("Delete")).toHaveFocus();

    await userEvent.keyboard("{ArrowDown}");
    expect(item("Edit")).toHaveFocus();

    await userEvent.keyboard("{ArrowUp}");
    expect(item("Delete")).toHaveFocus();

    await userEvent.keyboard("{Home}");
    expect(item("Edit")).toHaveFocus();

    await userEvent.keyboard("{End}");
    expect(item("Delete")).toHaveFocus();
  });

  it("opens on the last item with ArrowUp", async () => {
    const { trigger } = renderMenu();
    trigger.focus();

    await userEvent.keyboard("{ArrowUp}");

    expect(item("Delete")).toHaveFocus();
  });

  it("jumps to the item that starts with the typed letters", async () => {
    const { trigger } = renderMenu();
    await userEvent.click(trigger);

    await userEvent.keyboard("d");
    expect(item("Duplicate")).toHaveFocus();

    await userEvent.keyboard("e");
    expect(item("Delete")).toHaveFocus();
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    const { trigger } = renderMenu();
    await userEvent.click(trigger);

    await userEvent.keyboard("{Escape}");

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("closes on a click outside", async () => {
    const { trigger } = renderMenu();
    await userEvent.click(trigger);

    await userEvent.click(screen.getByRole("button", { name: "Outside" }));

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("runs onSelect with Enter, then closes and returns focus", async () => {
    const { onEdit, trigger } = renderMenu();
    await userEvent.click(trigger);

    await userEvent.keyboard("{Enter}");

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("does not run a disabled item", async () => {
    const { onExport, trigger } = renderMenu();
    await userEvent.click(trigger);

    await userEvent.click(item("Export"));

    expect(onExport).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });
});
