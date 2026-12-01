"use client";

import { ArrowRightLeft, Bell, LayoutGrid, Search, SquarePen, type LucideIcon } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";

import { focusRing } from "@/components/ui/styles";
import { useModal } from "@/components/ui/use-modal";
import { getVisibleNavigation } from "@/config/navigation";
import { routes } from "@/lib/constants/routes";
import { can, type Role } from "@/lib/dal/permissions";
import { cn } from "@/lib/utils/cn";

/** Dispatched on `window` by the trigger button; the palette listens for it. */
export const COMMAND_PALETTE_OPEN_EVENT = "socialflow:command-palette-open";

export type CommandPaletteWorkspace = {
  slug: string;
  name: string;
};

export type CommandPaletteProps = {
  /** Slug of the workspace being shown. */
  workspaceSlug: string;
  /** Role of the signed-in member: decides which commands exist (the server decides access). */
  role: Role;
  /** Workspaces the user is an active member of, for "Switch workspace". */
  workspaces: readonly CommandPaletteWorkspace[];
};

type CommandGroupId = "actions" | "navigation" | "workspaces";

type Command = {
  id: string;
  group: CommandGroupId;
  label: string;
  /** Extra words the search matches, never shown. */
  keywords?: string;
  icon: LucideIcon;
  href: Route;
};

const GROUP_LABELS: Record<CommandGroupId, string> = {
  actions: "Actions",
  navigation: "Go to",
  workspaces: "Switch workspace",
};

const GROUP_ORDER: readonly CommandGroupId[] = ["actions", "navigation", "workspaces"];

/**
 * Every command the role can use, in display order. Navigation comes from
 * config/navigation.ts, so the palette never offers a section the sidebar hides.
 */
export function buildCommands({ workspaceSlug, role, workspaces }: CommandPaletteProps): Command[] {
  const workspaceRoutes = routes.workspace(workspaceSlug);
  const commands: Command[] = [];

  if (can(role, "posts.create")) {
    commands.push({
      id: "action-create-post",
      group: "actions",
      label: "Create post",
      keywords: "new write compose draft",
      icon: SquarePen,
      href: workspaceRoutes.create(),
    });
  }

  for (const group of getVisibleNavigation(role)) {
    for (const item of group.items) {
      // "Create" is offered as the "Create post" action above.
      if (item.id === "create") continue;
      commands.push({
        id: `nav-${item.id}`,
        group: "navigation",
        label: item.label,
        icon: item.icon,
        href: item.href(workspaceRoutes),
      });
    }
  }
  commands.push({
    id: "nav-notifications",
    group: "navigation",
    label: "Notifications",
    keywords: "alerts bell",
    icon: Bell,
    href: workspaceRoutes.notifications(),
  });

  for (const workspace of workspaces) {
    if (workspace.slug === workspaceSlug) continue;
    commands.push({
      id: `workspace-${workspace.slug}`,
      group: "workspaces",
      label: workspace.name,
      keywords: `switch workspace ${workspace.slug}`,
      icon: ArrowRightLeft,
      href: routes.workspace(workspace.slug).dashboard(),
    });
  }
  commands.push({
    id: "workspace-all",
    group: "workspaces",
    label: "All workspaces",
    keywords: "switch list create workspace",
    icon: LayoutGrid,
    href: routes.workspaces(),
  });

  return commands;
}

/** Commands whose label or keywords contain every word of the query. */
export function filterCommands(commands: readonly Command[], query: string): Command[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...commands];
  return commands.filter((command) => {
    const haystack = `${command.label} ${command.keywords ?? ""}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

function isPaletteShortcut(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }) {
  return (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k";
}

/**
 * Command palette: `Ctrl K` / `⌘ K` opens it anywhere in the workspace. Type to filter,
 * arrow keys to move, Enter to go, Esc to close.
 *
 * Built on the native `<dialog>` (focus trap, Esc and top layer come from the browser) with
 * the combobox pattern: focus stays in the text field and `aria-activedescendant` names the
 * highlighted option. Presentational: the role and the workspace list arrive as props.
 */
export function CommandPalette({ workspaceSlug, role, workspaces }: CommandPaletteProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const baseId = useId();
  const listId = `${baseId}-list`;

  const { ref, handleClose, handleBackdropClick, requestClose } = useModal({
    open,
    onClose: () => setOpen(false),
    initialFocusRef: inputRef,
  });

  const commands = useMemo(
    () => buildCommands({ workspaceSlug, role, workspaces }),
    [workspaceSlug, role, workspaces],
  );
  const results = useMemo(() => filterCommands(commands, query), [commands, query]);
  const active = results[Math.min(activeIndex, results.length - 1)];
  const optionId = (command: Command) => `${baseId}-${command.id}`;

  useEffect(() => {
    function openPalette() {
      setQuery("");
      setActiveIndex(0);
      setOpen(true);
    }
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (!isPaletteShortcut(event)) return;
      // The browser uses the same keys for its address bar search.
      event.preventDefault();
      if (ref.current?.open) ref.current.close();
      else openPalette();
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(COMMAND_PALETTE_OPEN_EVENT, openPalette);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(COMMAND_PALETTE_OPEN_EVENT, openPalette);
    };
  }, [ref]);

  useEffect(() => {
    if (!open || !active) return;
    const option = listRef.current?.querySelector<HTMLElement>(`[data-command-id="${active.id}"]`);
    // Optional call: not every environment implements it.
    option?.scrollIntoView?.({ block: "nearest" });
  }, [open, active]);

  function run(command: Command) {
    requestClose();
    router.push(command.href);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const last = results.length - 1;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActiveIndex((index) => (index >= last ? 0 : index + 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        setActiveIndex((index) => (index <= 0 ? Math.max(last, 0) : index - 1));
        break;
      case "Home":
        if (results.length > 0) {
          event.preventDefault();
          setActiveIndex(0);
        }
        break;
      case "End":
        if (results.length > 0) {
          event.preventDefault();
          setActiveIndex(last);
        }
        break;
      case "Enter":
        event.preventDefault();
        if (active) run(active);
        break;
      case "Escape":
        // The browser closes a modal dialog on Esc by itself; this covers the rest.
        event.preventDefault();
        requestClose();
        break;
    }
  }

  return (
    <dialog
      ref={ref}
      aria-label="Command palette"
      onClose={handleClose}
      onClick={handleBackdropClick}
      className="mx-auto mt-[12dvh] mb-auto max-h-[70dvh] w-[calc(100%-2rem)] max-w-xl flex-col overflow-hidden rounded-dialog border border-border bg-surface p-0 text-text shadow-dialog open:flex"
    >
      {open ? (
        <>
          <div className="flex items-center gap-2 border-b border-border px-4">
            <Search aria-hidden="true" className="size-4 shrink-0 text-muted" />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-label="Search commands"
              aria-expanded={results.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={active ? optionId(active) : undefined}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="Type a command or search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={handleKeyDown}
              className="h-12 w-full min-w-0 bg-transparent text-base text-text outline-hidden placeholder:text-subtle sm:text-sm"
            />
            <kbd className="hidden shrink-0 rounded-xs border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-muted sm:block">
              Esc
            </kbd>
          </div>

          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label="Commands"
            className={cn("min-h-0 flex-1 overflow-y-auto p-2", results.length === 0 && "hidden")}
          >
            {GROUP_ORDER.map((groupId) => {
              const groupCommands = results.filter((command) => command.group === groupId);
              if (groupCommands.length === 0) return null;
              const headingId = `${baseId}-group-${groupId}`;
              return (
                <li key={groupId} role="presentation" className="pb-1 last:pb-0">
                  <div id={headingId} role="presentation" className="px-2 py-1.5 text-xs font-medium text-muted">
                    {GROUP_LABELS[groupId]}
                  </div>
                  <ul role="group" aria-labelledby={headingId}>
                    {groupCommands.map((command) => {
                      const selected = command.id === active?.id;
                      const Icon = command.icon;
                      return (
                        <li
                          key={command.id}
                          id={optionId(command)}
                          role="option"
                          aria-selected={selected}
                          data-command-id={command.id}
                          onClick={() => run(command)}
                          onMouseMove={() => {
                            const index = results.indexOf(command);
                            if (index !== activeIndex) setActiveIndex(index);
                          }}
                          className={cn(
                            "flex min-h-10 cursor-pointer items-center gap-3 rounded-control px-2 text-sm",
                            selected ? "bg-primary-soft text-primary" : "text-text",
                          )}
                        >
                          <Icon aria-hidden="true" className="size-4 shrink-0" />
                          <span className="min-w-0 truncate">{command.label}</span>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              );
            })}
          </ul>

          {results.length === 0 ? (
            <p role="status" className="px-4 py-8 text-center text-sm text-muted">
              No command matches. Try another word.
            </p>
          ) : null}

          <p aria-hidden="true" className="hidden border-t border-border px-4 py-2 text-xs text-muted sm:block">
            Arrow keys to move, Enter to open, Esc to close.
          </p>
        </>
      ) : null}
    </dialog>
  );
}

function subscribeNever() {
  return () => {};
}

function isApplePlatform() {
  return /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export type CommandPaletteTriggerProps = {
  className?: string;
};

/**
 * Header button that opens the palette. It talks to `CommandPalette` through a window
 * event, so the two can be mounted in different places of the shell.
 */
export function CommandPaletteTrigger({ className }: CommandPaletteTriggerProps) {
  // The server cannot know the platform; it renders the Ctrl form and Apple devices switch after hydration.
  const apple = useSyncExternalStore(subscribeNever, isApplePlatform, () => false);

  return (
    <button
      type="button"
      aria-label="Open the command palette"
      aria-haspopup="dialog"
      aria-keyshortcuts="Control+K Meta+K"
      onClick={() => window.dispatchEvent(new Event(COMMAND_PALETTE_OPEN_EVENT))}
      className={cn(
        "inline-flex h-9 cursor-pointer items-center gap-2 rounded-control border border-border bg-surface px-2.5 text-sm text-muted hover:bg-surface-2 hover:text-text motion-safe:transition-colors motion-safe:duration-150",
        focusRing,
        className,
      )}
    >
      <Search aria-hidden="true" className="size-4 shrink-0" />
      <span aria-hidden="true" className="hidden lg:inline">
        Search
      </span>
      <kbd
        aria-hidden="true"
        className="hidden rounded-xs border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-xs sm:inline"
      >
        {apple ? "⌘K" : "Ctrl K"}
      </kbd>
    </button>
  );
}
