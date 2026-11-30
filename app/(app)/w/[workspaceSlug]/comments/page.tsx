import { MessageSquare } from "lucide-react";
import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/layout/section-placeholder";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Comments" };

// Placeholder until the feature phase replaces this page (docs/DEVELOPMENT_ROADMAP.md).
export default async function CommentsPage({
  params,
}: PageProps<"/w/[workspaceSlug]/comments">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  await requireWorkspacePermission(workspaceSlug, "engagement.read");

  return (
    <SectionPlaceholder
      title="Comments"
      description="Read and answer comments on your published posts."
      icon={<MessageSquare />}
    />
  );
}
