"use client";

import type { Route } from "next";
import { Check, LogOut, Monitor, Moon, Sun, UserRound } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import { Avatar } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLink,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { applyTheme, readThemeCookie, THEME_COOKIE, type Theme } from "@/lib/utils/theme";

const THEME_OPTIONS: readonly { value: Theme; label: string; icon: ReactNode }[] = [
  { value: "light", label: "Light theme", icon: <Sun /> },
  { value: "dark", label: "Dark theme", icon: <Moon /> },
  { value: "system", label: "System theme", icon: <Monitor /> },
];

export type UserMenuProps = {
  /** Full name, or the email address when the profile has no name. */
  name: string;
  email: string | null;
  avatarUrl?: string | null;
  profileHref: Route;
  /** Server Action that signs the user out and redirects to the login page. */
  signOutAction: () => Promise<void>;
  /** Theme saved in the profile. Applied once on a browser that has no theme cookie yet. */
  profileTheme?: Theme;
  /** Called after the theme is applied, for example to save it to the profile. */
  onThemeChange?: (theme: Theme) => void;
};

/**
 * The three themes as menu items. A segmented `ThemeToggle` cannot be used here:
 * inside `role="menu"` only menu items are reachable with the arrow keys.
 * Rendered only while the menu is open, so the cookie is read in the browser.
 */
function ThemeMenuItems({ onThemeChange }: Pick<UserMenuProps, "onThemeChange">) {
  const current = readThemeCookie();

  return THEME_OPTIONS.map((option) => (
    <DropdownMenuItem
      key={option.value}
      icon={option.icon}
      onSelect={() => {
        applyTheme(option.value);
        onThemeChange?.(option.value);
      }}
    >
      <span className="flex-1">{option.label}</span>
      {current === option.value ? (
        <>
          <Check aria-hidden="true" className="text-primary" />
          <span className="sr-only"> (selected)</span>
        </>
      ) : null}
    </DropdownMenuItem>
  ));
}

/** Avatar button with the account menu: profile, theme, sign out. */
export function UserMenu({
  name,
  email,
  avatarUrl,
  profileHref,
  signOutAction,
  profileTheme,
  onThemeChange,
}: UserMenuProps) {
  const signOutFormRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    // New browser, existing account: start with the theme the user chose elsewhere.
    if (!profileTheme || document.cookie.includes(`${THEME_COOKIE}=`)) return;
    applyTheme(profileTheme);
  }, [profileTheme]);

  return (
    <>
      <DropdownMenu
        align="end"
        triggerAriaLabel={`Account menu for ${name}`}
        triggerVariant="ghost"
        triggerClassName="size-9 rounded-full px-0"
        className="w-60 max-w-[calc(100vw-2rem)]"
        trigger={<Avatar name={name} src={avatarUrl} aria-hidden="true" />}
      >
        <div role="presentation" className="flex min-w-0 flex-col px-2 py-1.5">
          <span className="truncate text-sm font-medium text-text">{name}</span>
          {email && email !== name ? (
            <span className="truncate text-xs text-muted">{email}</span>
          ) : null}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuLink href={profileHref} icon={<UserRound />}>
          Profile
        </DropdownMenuLink>
        <DropdownMenuSeparator />
        <ThemeMenuItems onThemeChange={onThemeChange} />
        <DropdownMenuSeparator />
        <DropdownMenuItem
          icon={<LogOut />}
          onSelect={() => signOutFormRef.current?.requestSubmit()}
        >
          Sign out
        </DropdownMenuItem>
      </DropdownMenu>
      {/* Outside the menu so it is still mounted when the menu closes and the item submits it. */}
      <form ref={signOutFormRef} action={signOutAction} hidden />
    </>
  );
}
