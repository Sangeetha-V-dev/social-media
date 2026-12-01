import type { Metadata } from "next";

import { PageHeader } from "@/components/shared/page-header";
import { DashboardContent } from "@/features/dashboard/components/dashboard-content";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Dashboard" };

/**
 * What needs attention and what is coming. The header paints first; every widget streams
 * in behind its own Suspense boundary and fails on its own.
 */
export default async function DashboardPage({
  params,
}: PageProps<"/w/[workspaceSlug]/dashboard">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members. Every widget query checks membership again.
  const { workspace } = await requireWorkspacePermission(workspaceSlug, "workspace.read");

  return (
    <>
      <PageHeader title="Dashboard" description={`Overview of ${workspace.name}.`} />
      <DashboardContent workspaceSlug={workspace.slug} />
    </>
  );
}
