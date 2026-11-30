"use client";

import {
  createContext,
  useContext,
  useId,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { cn } from "@/lib/utils/cn";

import { focusRing } from "./styles";

type TabsContextValue = {
  value: string;
  select: (value: string) => void;
  baseId: string;
};

const TabsContext = createContext<TabsContextValue | null>(null);

function useTabs() {
  const context = useContext(TabsContext);
  if (!context) throw new Error("TabList, Tab and TabPanel must be rendered inside <Tabs>.");
  return context;
}

function partId(baseId: string, part: "tab" | "panel", value: string) {
  return `${baseId}-${part}-${value.replace(/\s+/g, "-")}`;
}

export type TabsProps = {
  /** Controlled selected tab. Leave out to let the component keep the state. */
  value?: string;
  /** Selected tab on first render when uncontrolled. */
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  className?: string;
  children: ReactNode;
};

/**
 * In-page tabs. For page-level tabs prefer links with `aria-current` driven
 * by the URL, so the state is shareable and server-rendered.
 */
export function Tabs({ value, defaultValue = "", onValueChange, className, children }: TabsProps) {
  const [internal, setInternal] = useState(defaultValue);
  const baseId = useId();
  const current = value ?? internal;

  function select(next: string) {
    if (value === undefined) setInternal(next);
    onValueChange?.(next);
  }

  return (
    <TabsContext value={{ value: current, select, baseId }}>
      <div className={cn("flex flex-col gap-4", className)}>{children}</div>
    </TabsContext>
  );
}

export type TabListProps = {
  /** Names the set of tabs for screen readers. */
  "aria-label": string;
  className?: string;
  children: ReactNode;
};

export function TabList({ "aria-label": ariaLabel, className, children }: TabListProps) {
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const tabs = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'),
    );
    const current = tabs.findIndex((tab) => tab === document.activeElement);
    if (current < 0) return;

    let next: HTMLButtonElement | undefined;
    if (event.key === "ArrowRight") next = tabs[(current + 1) % tabs.length];
    else if (event.key === "ArrowLeft") next = tabs[(current - 1 + tabs.length) % tabs.length];
    else if (event.key === "Home") next = tabs[0];
    else if (event.key === "End") next = tabs.at(-1);
    if (!next) return;

    event.preventDefault();
    next.focus();
    next.click();
  }

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      aria-orientation="horizontal"
      onKeyDown={handleKeyDown}
      className={cn("relative flex gap-1 overflow-x-auto border-b border-border", className)}
    >
      {children}
    </div>
  );
}

export type TabProps = {
  /** Matches the `value` of one `TabPanel`. Use a short token without spaces. */
  value: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
};

export function Tab({ value, disabled = false, className, children }: TabProps) {
  const tabs = useTabs();
  const selected = tabs.value === value;

  return (
    <button
      type="button"
      role="tab"
      id={partId(tabs.baseId, "tab", value)}
      aria-selected={selected}
      aria-controls={partId(tabs.baseId, "panel", value)}
      tabIndex={selected ? 0 : -1}
      disabled={disabled}
      onClick={() => tabs.select(value)}
      className={cn(
        "-mb-px inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 border-b-2 px-3 text-sm font-medium whitespace-nowrap motion-safe:transition-colors motion-safe:duration-150",
        "disabled:cursor-not-allowed disabled:opacity-60",
        "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        selected
          ? "border-primary text-primary"
          : "border-transparent text-muted hover:border-border-strong hover:text-text",
        className,
      )}
    >
      {children}
    </button>
  );
}

export type TabPanelProps = {
  value: string;
  className?: string;
  children: ReactNode;
};

/** Content of one tab. Children are mounted only while the tab is selected. */
export function TabPanel({ value, className, children }: TabPanelProps) {
  const tabs = useTabs();
  const selected = tabs.value === value;

  return (
    <div
      role="tabpanel"
      id={partId(tabs.baseId, "panel", value)}
      aria-labelledby={partId(tabs.baseId, "tab", value)}
      hidden={!selected}
      tabIndex={0}
      className={cn("rounded-control", focusRing, className)}
    >
      {selected ? children : null}
    </div>
  );
}
