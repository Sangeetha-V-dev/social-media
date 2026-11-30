import { SquarePen } from "lucide-react";
import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/layout/section-placeholder";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Create" };

// Placeholder until the feature phase replaces this page (docs/DEVELOPMENT_ROADMAP.md).
export default async function CreatePage({
  params,
}: PageProps<"/w/[workspaceSlug]/create">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  await requireWorkspacePermission(workspaceSlug, "posts.create");

  return (
    <SectionPlaceholder
      title="Create"
      description="Write a post, add media and schedule it for your connected accounts."
      icon={<SquarePen />}
    />
  );
}
