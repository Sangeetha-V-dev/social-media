import { Images } from "lucide-react";
import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/layout/section-placeholder";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Media" };

// Placeholder until the feature phase replaces this page (docs/DEVELOPMENT_ROADMAP.md).
export default async function MediaPage({
  params,
}: PageProps<"/w/[workspaceSlug]/media">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  await requireWorkspacePermission(workspaceSlug, "workspace.read");

  return (
    <SectionPlaceholder
      title="Media"
      description="Store and organise the images and videos used in posts."
      icon={<Images />}
    />
  );
}
