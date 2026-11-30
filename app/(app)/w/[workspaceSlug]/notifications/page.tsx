import { Bell } from "lucide-react";
import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/layout/section-placeholder";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Notifications" };

// Placeholder until the feature phase replaces this page (docs/DEVELOPMENT_ROADMAP.md).
export default async function NotificationsPage({
  params,
}: PageProps<"/w/[workspaceSlug]/notifications">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  await requireWorkspacePermission(workspaceSlug, "workspace.read");

  return (
    <SectionPlaceholder
      title="Notifications"
      description="Every notification sent to you in this workspace."
      icon={<Bell />}
    />
  );
}
