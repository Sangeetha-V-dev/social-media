import { FileText } from "lucide-react";
import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/layout/section-placeholder";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Posts" };

// Placeholder until the feature phase replaces this page (docs/DEVELOPMENT_ROADMAP.md).
export default async function PostsPage({
  params,
}: PageProps<"/w/[workspaceSlug]/posts">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  await requireWorkspacePermission(workspaceSlug, "workspace.read");

  return (
    <SectionPlaceholder
      title="Posts"
      description="Find every draft, scheduled, published and failed post."
      icon={<FileText />}
    />
  );
}
