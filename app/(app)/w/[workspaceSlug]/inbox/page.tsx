import { Inbox } from "lucide-react";
import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/layout/section-placeholder";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Inbox" };

// Placeholder until the feature phase replaces this page (docs/DEVELOPMENT_ROADMAP.md).
export default async function InboxPage({
  params,
}: PageProps<"/w/[workspaceSlug]/inbox">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  await requireWorkspacePermission(workspaceSlug, "engagement.read");

  return (
    <SectionPlaceholder
      title="Inbox"
      description="Read and answer direct messages from your connected accounts."
      icon={<Inbox />}
    />
  );
}
