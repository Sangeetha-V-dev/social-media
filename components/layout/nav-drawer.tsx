"use client";

import { Menu } from "lucide-react";
import { usePathname } from "next/navigation";
import { createContext, useContext, useState, type ReactNode } from "react";

import { Drawer } from "@/components/ui/drawer";
import { IconButton } from "@/components/ui/icon-button";
import type { NavItemId } from "@/config/navigation";
import type { Role } from "@/lib/dal/permissions";
import { cn } from "@/lib/utils/cn";

import { NavList } from "./nav-list";

type NavDrawerState = {
  open: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
};

const NavDrawerContext = createContext<NavDrawerState | null>(null);

/**
 * Shares the open state of the mobile navigation drawer between the header
 * button, the "More" tab and the drawer itself. Wrap the shell in it.
 */
export function NavDrawerProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  // The drawer is open only for the page it was opened on, so following any
  // link (or going back) closes it without an effect.
  const [openedOn, setOpenedOn] = useState<string | null>(null);

  const value: NavDrawerState = {
    open: openedOn === pathname,
    openDrawer: () => setOpenedOn(pathname),
    closeDrawer: () => setOpenedOn(null),
  };

  return <NavDrawerContext value={value}>{children}</NavDrawerContext>;
}

export function useNavDrawer(): NavDrawerState {
  const context = useContext(NavDrawerContext);
  if (!context) throw new Error("useNavDrawer must be used inside <NavDrawerProvider>.");
  return context;
}

/** Header menu button. Hidden at `lg`, where the sidebar is always visible. */
export function NavDrawerButton({ className }: { className?: string }) {
  const { open, openDrawer } = useNavDrawer();

  return (
    <IconButton
      aria-label="Open navigation"
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={openDrawer}
      className={cn("lg:hidden", className)}
    >
      <Menu aria-hidden="true" />
    </IconButton>
  );
}

export type NavDrawerProps = {
  workspaceSlug: string;
  role: Role;
  /** Top slot: the workspace switcher. */
  switcher?: ReactNode;
  badges?: Partial<Record<NavItemId, number>>;
};

/** The navigation as a left drawer below `lg`. Focus trap and Esc come from the native dialog. */
export function NavDrawer({ workspaceSlug, role, switcher, badges }: NavDrawerProps) {
  const { open, closeDrawer } = useNavDrawer();

  return (
    <Drawer open={open} onClose={closeDrawer} title="Navigation" side="left" className="max-w-xs">
      <div className="flex flex-col gap-4">
        {switcher}
        <NavList
          workspaceSlug={workspaceSlug}
          role={role}
          badges={badges}
          onNavigate={closeDrawer}
          label="Workspace menu"
        />
      </div>
    </Drawer>
  );
}
