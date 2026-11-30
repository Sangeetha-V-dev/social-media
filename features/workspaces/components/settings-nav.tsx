"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { focusRing } from "@/components/ui/styles";
import { cn } from "@/lib/utils/cn";

export type SettingsNavItem = {
  /** Built on the server with `routes.workspace(slug).settings.*()`. */
  href: Route;
  label: string;
};

export type SettingsNavProps = {
  items: readonly SettingsNavItem[];
  /**
   * False renders the links without the current-page mark and without reading the URL. Used
   * as the Suspense fallback: `usePathname` suspends while a page with a dynamic segment is
   * prerendered.
   */
  trackActive?: boolean;
};

function NavLinks({ items, pathname }: { items: readonly SettingsNavItem[]; pathname: string | null }) {
  return (
    <ul className="flex gap-1 overflow-x-auto md:flex-col">
      {items.map((item) => {
        const current = pathname !== null && (pathname === item.href || pathname.startsWith(`${item.href}/`));
        return (
          <li key={item.href} className="shrink-0">
            <Link
              href={item.href}
              aria-current={current ? "page" : undefined}
              className={cn(
                "flex min-h-9 items-center rounded-control px-3 text-sm whitespace-nowrap motion-safe:transition-colors motion-safe:duration-150",
                focusRing,
                current
                  ? "bg-primary-soft font-medium text-primary"
                  : "text-muted hover:bg-surface-2 hover:text-text",
              )}
            >
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function ActiveNavLinks({ items }: { items: readonly SettingsNavItem[] }) {
  const pathname = usePathname();
  return <NavLinks items={items} pathname={pathname} />;
}

/** Left sub-navigation of the settings pages (a scrolling row below `md`). */
export function SettingsNav({ items, trackActive = true }: SettingsNavProps) {
  return (
    <nav aria-label="Settings">
      {trackActive ? <ActiveNavLinks items={items} /> : <NavLinks items={items} pathname={null} />}
    </nav>
  );
}
