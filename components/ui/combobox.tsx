"use client";

import { Check, ChevronsUpDown } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { cn } from "@/lib/utils/cn";

import type { FieldControlProps } from "./field";
import { controlBase, focusRing } from "./styles";

export type ComboboxOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

export type ComboboxProps = FieldControlProps & {
  options: readonly ComboboxOption[];
  /** Selected option value, or `null` when nothing is chosen. */
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Shown when no option matches the typed text. */
  emptyMessage?: string;
  /** When set, the selected value is submitted with the surrounding form under this name. */
  name?: string;
  disabled?: boolean;
  /** Accessible name when the combobox is not inside a `Field`. */
  "aria-label"?: string;
  className?: string;
};

function nextEnabled(options: readonly ComboboxOption[], from: number, step: 1 | -1): number {
  for (let offset = 1; offset <= options.length; offset += 1) {
    const index = (from + step * offset + options.length * offset) % options.length;
    if (options[index] && !options[index].disabled) return index;
  }
  return from;
}

/** Searchable single select (accounts, timezones, hashtags). Type to filter, arrows to move, Enter to choose. */
export function Combobox({
  options,
  value,
  onChange,
  placeholder,
  emptyMessage = "No results",
  name,
  disabled = false,
  className,
  id,
  required,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
}: ComboboxProps) {
  const [open, setOpen] = useState(false);
  // `null` means the user is not typing: the input shows the selected label.
  const [query, setQuery] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  const selected = options.find((option) => option.value === value);
  const needle = query?.trim().toLowerCase() ?? "";
  const filtered = needle
    ? options.filter((option) => option.label.toLowerCase().includes(needle))
    : options;
  const active = open ? filtered[activeIndex] : undefined;
  const optionId = (index: number) => `${listId}-option-${index}`;

  useEffect(() => {
    if (!open) return;
    // Optional call: jsdom does not implement scrollIntoView.
    listRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeIndex]);

  function openList() {
    const selectedIndex = filtered.findIndex((option) => option.value === value);
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : nextEnabled(filtered, -1, 1));
    setOpen(true);
  }

  function closeList() {
    setOpen(false);
    setQuery(null);
  }

  function choose(option: ComboboxOption) {
    if (option.disabled) return;
    onChange(option.value);
    closeList();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        if (open) setActiveIndex(nextEnabled(filtered, activeIndex, 1));
        else openList();
        return;
      case "ArrowUp":
        event.preventDefault();
        if (open) setActiveIndex(nextEnabled(filtered, activeIndex, -1));
        else openList();
        return;
      case "Enter":
        if (open && active) {
          event.preventDefault();
          choose(active);
        }
        return;
      case "Escape":
        if (open) {
          event.preventDefault();
          event.stopPropagation();
          closeList();
        }
        return;
    }
  }

  return (
    <div className={cn("relative", className)}>
      <input
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active ? optionId(activeIndex) : undefined}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-required={required || undefined}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        placeholder={placeholder}
        value={query ?? selected?.label ?? ""}
        onChange={(event) => {
          const text = event.target.value;
          const matches = text.trim()
            ? options.filter((option) =>
                option.label.toLowerCase().includes(text.trim().toLowerCase()),
              )
            : options;
          setQuery(text);
          setActiveIndex(nextEnabled(matches, -1, 1));
          setOpen(true);
        }}
        onClick={() => {
          if (!open) openList();
        }}
        onBlur={closeList}
        onKeyDown={handleKeyDown}
        className={cn(controlBase, "h-9 pr-9", focusRing)}
      />
      <ChevronsUpDown
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted"
      />
      {name ? <input type="hidden" name={name} value={value ?? ""} /> : null}
      {open ? (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={ariaLabel ?? "Options"}
          className="absolute top-full right-0 left-0 z-50 mt-1 max-h-60 overflow-y-auto rounded-control border border-border bg-surface p-1 text-sm text-text shadow-popover"
        >
          {filtered.length === 0 ? (
            <li role="option" aria-selected={false} aria-disabled="true" className="px-2 py-1.5 text-muted">
              {emptyMessage}
            </li>
          ) : (
            filtered.map((option, index) => (
              <li
                key={option.value}
                id={optionId(index)}
                role="option"
                aria-selected={option.value === value}
                aria-disabled={option.disabled || undefined}
                data-active={index === activeIndex}
                // Keep focus in the input so the list does not close before the click lands.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(option)}
                onMouseEnter={() => {
                  if (!option.disabled) setActiveIndex(index);
                }}
                className={cn(
                  "flex min-h-8 cursor-pointer items-center justify-between gap-2 rounded-xs px-2 py-1.5",
                  index === activeIndex && "bg-surface-2",
                  option.disabled && "cursor-not-allowed opacity-60",
                )}
              >
                <span className="min-w-0 truncate">{option.label}</span>
                {option.value === value ? (
                  <Check aria-hidden="true" className="size-4 shrink-0 text-primary" />
                ) : null}
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
