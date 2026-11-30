import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import { CurrentSectionTitle } from "@/components/layout/current-section-title";
import { Header } from "@/components/layout/header";
import { MobileNav } from "@/components/layout/mobile-nav";
import { NavDrawer, NavDrawerButton, NavDrawerProvider } from "@/components/layout/nav-drawer";
import { ShellSkeleton } from "@/components/layout/shell-skeleton";
import { Sidebar } from "@/components/layout/sidebar";
import { parseSidebarCollapsed, SIDEBAR_COLLAPSED_COOKIE } from "@/components/layout/sidebar-state";
import { UserMenu } from "@/components/layout/user-menu";
import {
  WorkspaceSwitcher,
  type WorkspaceSwitcherItem,
} from "@/components/layout/workspace-switcher";
import { CommandPalette, CommandPaletteTrigger } from "@/components/shared/command-palette";
import { Skeleton } from "@/components/ui/skeleton";
import { ReconnectBanner } from "@/features/accounts/components/reconnect-banner";
import { signOutAction } from "@/features/auth/actions";
import { NotificationBellLive } from "@/features/notifications/components/notification-bell-live";
import {
  countUnreadNotifications,
  listRecentNotifications,
} from "@/features/notifications/queries";
import { BELL_NOTIFICATION_LIMIT } from "@/features/notifications/types";
import { updateThemeAction } from "@/features/profile/actions";
import { getShellProfile, listMyWorkspaces } from "@/features/shell/queries";
import { routes } from "@/lib/constants/routes";
import { requireWorkspace } from "@/lib/dal/workspace";
import type { Theme } from "@/lib/utils/theme";

/**
 * Resolves to null when a shell extra (switcher list, profile, notifications)
 * fails, so one failed read does not take the whole application shell down.
 * Redirects and not-found pass through.
 */
async function orNull<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
}

/** Saves the theme picked in the user menu to the profile (the cookie is set in the browser). */
async function saveThemeAction(theme: Theme): Promise<void> {
  "use server";
  await updateThemeAction({ theme });
}

async function ShellNotifications({ workspaceSlug }: { workspaceSlug: string }) {
  const { user, workspace } = await requireWorkspace(workspaceSlug);
  const loaded = await orNull(
    Promise.all([
      listRecentNotifications(workspaceSlug, BELL_NOTIFICATION_LIMIT),
      countUnreadNotifications(workspaceSlug),
    ]),
  );
  const [items, unreadCount] = loaded ?? [[], 0];

  return (
    <NotificationBellLive
      userId={user.id}
      workspaceId={workspace.id}
      workspaceSlug={workspace.slug}
      items={items}
      unreadCount={unreadCount}
      viewAllHref={routes.workspace(workspace.slug).notifications()}
      errorMessage={loaded ? null : "Notifications could not be loaded. Reload the page to try again."}
    />
  );
}

async function WorkspaceShell({
  params,
  children,
}: {
  params: Promise<{ workspaceSlug: string }>;
  children: ReactNode;
}) {
  const { workspaceSlug } = await params;
  // Decides what the shell shows. It is not the security boundary: every page,
  // query and Server Action below calls the data access layer again.
  const { user, workspace, role } = await requireWorkspace(workspaceSlug);

  const [cookieStore, memberships, profile] = await Promise.all([
    cookies(),
    orNull(listMyWorkspaces()),
    orNull(getShellProfile()),
  ]);

  const workspaceRoutes = routes.workspace(workspace.slug);
  const sidebarCollapsed = parseSidebarCollapsed(cookieStore.get(SIDEBAR_COLLAPSED_COOKIE)?.value);
  const switcherItems: WorkspaceSwitcherItem[] = (
    memberships ?? [{ id: workspace.id, name: workspace.name, slug: workspace.slug, role }]
  ).map(({ id, name, slug, role: memberRole }) => ({ id, name, slug, role: memberRole }));
  // Only what the switcher shows crosses to the client.
  const currentWorkspace = { name: workspace.name, slug: workspace.slug };
  const displayName = profile?.fullName ?? user.email ?? "Your account";

  return (
    <NavDrawerProvider>
      <div className="flex min-h-dvh flex-1">
        <Sidebar
          workspaceSlug={workspace.slug}
          role={role}
          defaultCollapsed={sidebarCollapsed}
          switcher={<WorkspaceSwitcher current={currentWorkspace} workspaces={switcherItems} />}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <Header
            leading={<NavDrawerButton />}
            title={
              <CurrentSectionTitle
                workspaceSlug={workspace.slug}
                fallback={workspace.name}
                extraSections={{ notifications: "Notifications" }}
              />
            }
          >
            <CommandPaletteTrigger />
            <Suspense fallback={<Skeleton className="size-9" />}>
              <ShellNotifications workspaceSlug={workspace.slug} />
            </Suspense>
            <UserMenu
              name={displayName}
              email={user.email}
              avatarUrl={profile?.avatarUrl}
              profileHref={workspaceRoutes.settings.profile()}
              signOutAction={signOutAction}
              profileTheme={profile?.theme}
              onThemeChange={saveThemeAction}
            />
          </Header>
          {/* Accounts that need reconnecting, shown on every workspace page. */}
          <Suspense fallback={null}>
            <ReconnectBanner workspaceSlug={workspace.slug} />
          </Suspense>
          {/* Bottom padding keeps content clear of the tab bar below md. */}
          <main id="main-content" tabIndex={-1} className="flex-1 pb-20 outline-hidden md:pb-0">
            <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">{children}</div>
          </main>
        </div>
      </div>
      <MobileNav workspaceSlug={workspace.slug} role={role} />
      <NavDrawer
        workspaceSlug={workspace.slug}
        role={role}
        switcher={<WorkspaceSwitcher current={currentWorkspace} workspaces={switcherItems} />}
      />
      <CommandPalette
        workspaceSlug={workspace.slug}
        role={role}
        workspaces={switcherItems.map(({ slug, name }) => ({ slug, name }))}
      />
    </NavDrawerProvider>
  );
}

export default function WorkspaceLayout({
  children,
  params,
}: LayoutProps<"/w/[workspaceSlug]">) {
  return (
    // The workspace is runtime data, so the whole shell streams in behind this boundary.
    <Suspense fallback={<ShellSkeleton />}>
      <WorkspaceShell params={params}>{children}</WorkspaceShell>
    </Suspense>
  );
}
