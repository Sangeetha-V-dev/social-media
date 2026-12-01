"use client";

import type { MouseEvent } from "react";

export const MAIN_CONTENT_ID = "main-content";

/**
 * "Skip to content" link, the first focusable element of every page.
 *
 * Next.js keeps the page it navigated away from in the document, hidden, so two
 * elements can carry the main-content id at once. A plain `#main-content` link
 * would then go to whichever comes first, which may be the hidden one. This
 * moves focus to the main area that is actually shown. Without JavaScript the
 * href still works for the common single-page case.
 */
export function SkipLink() {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    const candidates = document.querySelectorAll<HTMLElement>(`[id="${MAIN_CONTENT_ID}"]`);
    const visible = Array.from(candidates).find((element) => element.getClientRects().length > 0);
    if (!visible) return;

    event.preventDefault();
    if (!visible.hasAttribute("tabindex")) visible.setAttribute("tabindex", "-1");
    visible.focus({ preventScroll: true });
    visible.scrollIntoView({ block: "start" });
  }

  return (
    <a
      href={`#${MAIN_CONTENT_ID}`}
      onClick={handleClick}
      className="sr-only rounded-control bg-primary px-3 py-2 text-primary-fg focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50"
    >
      Skip to content
    </a>
  );
}
