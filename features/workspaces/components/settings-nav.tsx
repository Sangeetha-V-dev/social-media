"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { focusRing } from "@/components/ui/styles";
import { routes } from "@/lib/constants/routes";
import { can, type Role } from "@/lib/dal/permissions";
import { cn } from "@/lib/utils/cn";
import { workspaceSlugSchema } from "@/lib/validations/common";

export type SettingsNavItem = {
  /** Built on the server with `routes.workspace(slug).settings.*()`. */
  href: Route;
  label: string;
};

export type SettingsNavProps = {
  /** The first links (Profile, Workspace). The other settings pages are added after them. */
  items: readonly SettingsNavItem[];
  /**
   * False renders the links without the current-page mark and without reading the URL. Used
   * as the Suspense fallback: `usePathname` suspends while a page with a dynamic segment is
   * prerendered.
   */
  trackActive?: boolean;
  /**
   * Role of the signed-in member. "Audit log" is shown only when the role holds `audit.read`
   * (owner and admin); without a role it is left out. Hiding the link is a convenience: the
   * page itself answers not-found to every other role.
   */
  role?: Role;
};

/**
 * Links to the settings pages that follow Profile and Workspace, in the documented order:
 * Notifications, Billing, Security, Audit log (docs/UI_UX_GUIDELINES.md section 10).
 * Billing is visible to every member; only the owner gets controls on that page.
 */
function buildSettingsLinks(workspaceSlug: string, role?: Role): SettingsNavItem[] {
  const settings = routes.workspace(workspaceSlug).settings;
  const links: SettingsNavItem[] = [
    { href: settings.notifications(), label: "Notifications" },
    { href: settings.billing(), label: "Billing" },
    { href: settings.security(), label: "Security" },
  ];
  if (role && can(role, "audit.read")) links.push({ href: settings.auditLog(), label: "Audit log" });
  return links;
}

/** The workspace slug of a settings URL (`/w/<slug>/settings/…`), or null. */
function settingsSlugOf(pathname: string | null): string | null {
  const match = pathname?.match(/^\/w\/([^/]+)\/settings(?:\/|$)/);
  const slug = workspaceSlugSchema.safeParse(match?.[1]);
  return slug.success ? slug.data : null;
}

function NavLinks({ items, pathname }: { items: readonly SettingsNavItem[]; pathname: string | null }) {
  return (
    <ul className="relative flex gap-1 overflow-x-auto md:flex-col">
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

function ActiveNavLinks({ items, role }: { items: readonly SettingsNavItem[]; role?: Role }) {
  const pathname = usePathname();
  const slug = settingsSlugOf(pathname);
  // The slug comes from the URL of the page being shown; links already passed in are kept as they are.
  const known = new Set(items.map((item) => item.href));
  const more = slug ? buildSettingsLinks(slug, role).filter((item) => !known.has(item.href)) : [];
  return <NavLinks items={[...items, ...more]} pathname={pathname} />;
}

/** Left sub-navigation of the settings pages (a scrolling row below `md`). */
export function SettingsNav({ items, trackActive = true, role }: SettingsNavProps) {
  return (
    <nav aria-label="Settings">
      {trackActive ? (
        <ActiveNavLinks items={items} role={role} />
      ) : (
        <NavLinks items={items} pathname={null} />
      )}
    </nav>
  );
}
