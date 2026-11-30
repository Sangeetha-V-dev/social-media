import { Suspense } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { SettingsNav, type SettingsNavItem } from "@/features/workspaces/components/settings-nav";
import { routes } from "@/lib/constants/routes";
import { lookupWorkspace } from "@/lib/dal/workspace";
import { workspaceSlugSchema } from "@/lib/validations/common";

/**
 * The slug is runtime data, so the navigation streams in behind a Suspense boundary.
 * It only builds links here; every settings page checks membership and permissions itself.
 */
async function SettingsNavigation({ params }: { params: Promise<{ workspaceSlug: string }> }) {
  const { workspaceSlug } = await params;
  const slug = workspaceSlugSchema.safeParse(workspaceSlug);
  if (!slug.success) return null;

  const settings = routes.workspace(slug.data).settings;
  // SettingsNav adds Notifications, Billing and Security itself, and Audit log
  // when the role may read it. This only decides which links show; each page
  // checks membership and permissions again.
  const items: SettingsNavItem[] = [
    { href: settings.profile(), label: "Profile" },
    { href: settings.workspace(), label: "Workspace" },
  ];
  const lookup = await lookupWorkspace(slug.data);
  const role = lookup.status === "ok" ? lookup.ctx.role : undefined;

  return (
    // `usePathname` suspends while a page with a dynamic segment is prerendered; until it
    // resolves the same links are shown without the current-page mark.
    <Suspense fallback={<SettingsNav items={items} trackActive={false} />}>
      <SettingsNav items={items} role={role} />
    </Suspense>
  );
}

function SettingsNavSkeleton() {
  return (
    <div aria-hidden="true" className="flex gap-1 md:flex-col">
      <Skeleton className="h-9 w-24 md:w-full" />
      <Skeleton className="h-9 w-24 md:w-full" />
    </div>
  );
}

/** Settings pages: sub-navigation on the left (a row above the content below `md`). */
export default function SettingsLayout({
  children,
  params,
}: LayoutProps<"/w/[workspaceSlug]/settings">) {
  return (
    <div className="flex flex-col gap-6 md:flex-row md:gap-10">
      <aside className="flex flex-col gap-3 md:w-48 md:shrink-0">
        <p className="text-xs font-medium tracking-wide text-muted uppercase">Settings</p>
        <Suspense fallback={<SettingsNavSkeleton />}>
          <SettingsNavigation params={params} />
        </Suspense>
      </aside>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
