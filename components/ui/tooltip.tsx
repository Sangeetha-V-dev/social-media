"use client";

import { cloneElement, useId, useState, type ReactElement, type ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

export type TooltipProps = {
  /** Short supporting text. Never the only way to learn something essential. */
  content: ReactNode;
  side?: "top" | "bottom";
  className?: string;
  /** One focusable element (a button or link). It is described by the tooltip. */
  children: ReactElement<{ "aria-describedby"?: string }>;
};

/** Shows on hover and on keyboard focus; Esc hides it. */
export function Tooltip({ content, side = "top", className, children }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const describedBy = [children.props["aria-describedby"], id].filter(Boolean).join(" ");

  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setOpen(false);
      }}
    >
      {cloneElement(children, { "aria-describedby": describedBy })}
      {/* Always in the DOM so aria-describedby resolves; padding (not margin) keeps the pointer path unbroken. */}
      <span
        className={cn(
          "absolute left-1/2 z-50 w-max max-w-64 -translate-x-1/2 motion-safe:transition-opacity motion-safe:duration-150",
          side === "top" ? "bottom-full pb-1.5" : "top-full pt-1.5",
          open ? "visible opacity-100" : "invisible opacity-0",
        )}
      >
        <span
          id={id}
          role="tooltip"
          className={cn(
            "block rounded-control border border-border bg-surface px-2 py-1 text-xs font-normal whitespace-normal text-text shadow-popover",
            className,
          )}
        >
          {content}
        </span>
      </span>
    </span>
  );
}
