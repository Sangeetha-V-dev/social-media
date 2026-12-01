"use client";

import type { Route } from "next";
import Link from "next/link";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { cn } from "@/lib/utils/cn";

import { buttonVariants, type ButtonSize, type ButtonVariant } from "./button";

const MenuContext = createContext<{ close: () => void } | null>(null);

function useMenu() {
  const context = useContext(MenuContext);
  if (!context) throw new Error("Dropdown menu items must be rendered inside <DropdownMenu>.");
  return context;
}

function enabledItems(menu: HTMLElement | null): HTMLElement[] {
  if (!menu) return [];
  return Array.from(
    menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])'),
  );
}

const TYPE_AHEAD_RESET_MS = 500;

export type DropdownMenuProps = {
  /** Content of the trigger button (text, or an icon together with `triggerAriaLabel`). */
  trigger: ReactNode;
  /** Accessible name for an icon-only trigger. Say which thing the menu is for. */
  triggerAriaLabel?: string;
  triggerVariant?: ButtonVariant;
  triggerSize?: ButtonSize;
  triggerClassName?: string;
  /** Which edge of the trigger the menu lines up with. */
  align?: "start" | "end";
  disabled?: boolean;
  /** Class for the menu panel. */
  className?: string;
  /** `DropdownMenuItem`, `DropdownMenuLink` and `DropdownMenuSeparator` elements. */
  children: ReactNode;
};

/**
 * Button that opens a menu of actions. Keyboard: Enter, Space or the arrow
 * keys open it; arrows, Home, End and typing a letter move; Esc closes.
 */
export function DropdownMenu({
  trigger,
  triggerAriaLabel,
  triggerVariant = "secondary",
  triggerSize = "md",
  triggerClassName,
  align = "start",
  disabled = false,
  className,
  children,
}: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const focusOnOpenRef = useRef<"first" | "last">("first");
  const typeAheadRef = useRef<{ buffer: string; timer: ReturnType<typeof setTimeout> | undefined }>({
    buffer: "",
    timer: undefined,
  });
  const triggerId = useId();
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const items = enabledItems(menuRef.current);
    (focusOnOpenRef.current === "last" ? items.at(-1) : items[0])?.focus();

    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    const typeAhead = typeAheadRef.current;
    return () => clearTimeout(typeAhead.timer);
  }, []);

  function openMenu(focus: "first" | "last") {
    focusOnOpenRef.current = focus;
    setOpen(true);
  }

  function closeAndReturnFocus() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openMenu(event.key === "ArrowDown" ? "first" : "last");
    }
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = enabledItems(menuRef.current);
    const current = items.findIndex((item) => item === document.activeElement);

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        items[(current + 1) % items.length]?.focus();
        return;
      case "ArrowUp":
        event.preventDefault();
        items[(current - 1 + items.length) % items.length]?.focus();
        return;
      case "Home":
        event.preventDefault();
        items[0]?.focus();
        return;
      case "End":
        event.preventDefault();
        items.at(-1)?.focus();
        return;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        closeAndReturnFocus();
        return;
      case "Tab":
        setOpen(false);
        return;
    }

    // Type-ahead: letters typed in quick succession jump to the matching item.
    if (event.key.length !== 1 || event.key === " ") return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const typeAhead = typeAheadRef.current;
    clearTimeout(typeAhead.timer);
    typeAhead.buffer += event.key.toLowerCase();
    typeAhead.timer = setTimeout(() => {
      typeAhead.buffer = "";
    }, TYPE_AHEAD_RESET_MS);

    // A single letter cycles through matches; a longer string keeps the current match if it still fits.
    const start = Math.max(current, 0) + (typeAhead.buffer.length === 1 ? 1 : 0);
    for (let offset = 0; offset < items.length; offset += 1) {
      const item = items[(start + offset) % items.length];
      if (item?.textContent?.trim().toLowerCase().startsWith(typeAhead.buffer)) {
        item.focus();
        return;
      }
    }
  }

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={triggerAriaLabel}
        onClick={() => (open ? setOpen(false) : openMenu("first"))}
        onKeyDown={handleTriggerKeyDown}
        className={buttonVariants({
          variant: triggerVariant,
          size: triggerSize,
          className: cn("[&_svg]:size-4", triggerClassName),
        })}
      >
        {trigger}
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-labelledby={triggerId}
          tabIndex={-1}
          onKeyDown={handleMenuKeyDown}
          className={cn(
            "absolute top-full z-50 mt-1 flex max-h-80 min-w-48 flex-col overflow-y-auto rounded-control border border-border bg-surface p-1 text-text shadow-popover outline-hidden",
            align === "end" ? "right-0" : "left-0",
            className,
          )}
        >
          <MenuContext value={{ close: closeAndReturnFocus }}>{children}</MenuContext>
        </div>
      ) : null}
    </div>
  );
}

const ITEM_CLASSES =
  "flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-xs px-2 py-1.5 text-left text-sm whitespace-nowrap hover:bg-surface-2 focus:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-60 aria-disabled:hover:bg-transparent [&_svg]:size-4 [&_svg]:shrink-0";

export type DropdownMenuItemProps = {
  /** Runs when the item is chosen. The menu then closes and focus returns to the trigger. */
  onSelect?: () => void;
  disabled?: boolean;
  /** `danger` for destructive actions. Still confirm them with `ConfirmDialog`. */
  variant?: "default" | "danger";
  /** Decorative lucide icon shown before the text. */
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
};

export function DropdownMenuItem({
  onSelect,
  disabled = false,
  variant = "default",
  icon,
  className,
  children,
}: DropdownMenuItemProps) {
  const { close } = useMenu();

  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (disabled) return;
        close();
        onSelect?.();
      }}
      className={cn(ITEM_CLASSES, variant === "danger" ? "text-danger" : "text-text", className)}
    >
      {icon ? <span aria-hidden="true">{icon}</span> : null}
      {children}
    </button>
  );
}

export type DropdownMenuLinkProps = {
  href: Route;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
};

/** Menu item that navigates. */
export function DropdownMenuLink({ href, icon, className, children }: DropdownMenuLinkProps) {
  const { close } = useMenu();

  return (
    <Link
      href={href}
      role="menuitem"
      tabIndex={-1}
      onClick={close}
      className={cn(ITEM_CLASSES, "text-text", className)}
    >
      {icon ? <span aria-hidden="true">{icon}</span> : null}
      {children}
    </Link>
  );
}

export function DropdownMenuSeparator({ className }: { className?: string }) {
  return <div role="separator" className={cn("my-1 h-px shrink-0 bg-border", className)} />;
}
