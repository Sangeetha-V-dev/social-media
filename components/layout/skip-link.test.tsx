import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SkipLink } from "./skip-link";

function addMain(visible: boolean, label: string): HTMLElement {
  const main = document.createElement("main");
  main.id = "main-content";
  main.setAttribute("aria-label", label);
  // jsdom has no layout, so stand in for "is rendered" with getClientRects.
  main.getClientRects = () => (visible ? ([{}] as unknown as DOMRectList) : ([] as unknown as DOMRectList));
  main.scrollIntoView = vi.fn();
  document.body.append(main);
  return main;
}

describe("SkipLink", () => {
  afterEach(() => {
    document.querySelectorAll("main").forEach((element) => element.remove());
  });

  it("links to the main content id", () => {
    render(<SkipLink />);
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute(
      "href",
      "#main-content",
    );
  });

  it("moves focus to the visible main area when a hidden one comes first", async () => {
    const hidden = addMain(false, "previous page");
    const shown = addMain(true, "current page");
    render(<SkipLink />);

    await userEvent.click(screen.getByRole("link", { name: "Skip to content" }));

    expect(shown).toHaveFocus();
    expect(hidden).not.toHaveFocus();
    expect(shown).toHaveAttribute("tabindex", "-1");
  });

  it("leaves the default link behaviour when no main area is visible", async () => {
    const hidden = addMain(false, "previous page");
    render(<SkipLink />);

    await userEvent.click(screen.getByRole("link", { name: "Skip to content" }));

    expect(hidden).not.toHaveFocus();
  });
});
