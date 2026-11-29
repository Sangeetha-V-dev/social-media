"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";

import { focusRing } from "@/components/ui/styles";
import { cn } from "@/lib/utils/cn";
import { applyTheme, readThemeCookie, type Theme } from "@/lib/utils/theme";

const OPTIONS: readonly { value: Theme; label: string; icon: ReactNode }[] = [
  { value: "light", label: "Light", icon: <Sun aria-hidden="true" className="size-4" /> },
  { value: "dark", label: "Dark", icon: <Moon aria-hidden="true" className="size-4" /> },
  { value: "system", label: "System", icon: <Monitor aria-hidden="true" className="size-4" /> },
];

// The theme lives in a cookie, outside React. Toggles on the same page stay in sync through this set.
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function serverSnapshot(): Theme {
  return "system";
}

export type ThemeToggleProps = {
  /** Called after the theme is applied, for example to save it to the profile with a Server Action. */
  onChange?: (theme: Theme) => void;
  className?: string;
};

/** Light / dark / system switch. Applies the theme at once and stores it in the `theme` cookie. */
export function ThemeToggle({ onChange, className }: ThemeToggleProps) {
  const theme = useSyncExternalStore(subscribe, readThemeCookie, serverSnapshot);

  function select(next: Theme) {
    applyTheme(next);
    listeners.forEach((listener) => listener());
    onChange?.(next);
  }

  return (
    <div
      role="group"
      aria-label="Theme"
      className={cn(
        "inline-flex items-center gap-1 rounded-control border border-border bg-surface-2 p-1",
        className,
      )}
    >
      {OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={theme === option.value}
          onClick={() => select(option.value)}
          className={cn(
            "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-xs px-2 text-xs font-medium motion-safe:transition-colors motion-safe:duration-150",
            focusRing,
            theme === option.value
              ? "bg-surface text-text shadow-card"
              : "text-muted hover:text-text",
          )}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}
