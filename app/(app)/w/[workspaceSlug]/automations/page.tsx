import { Workflow } from "lucide-react";
import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/layout/section-placeholder";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Automations" };

// Placeholder until the feature phase replaces this page (docs/DEVELOPMENT_ROADMAP.md).
export default async function AutomationsPage({
  params,
}: PageProps<"/w/[workspaceSlug]/automations">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  await requireWorkspacePermission(workspaceSlug, "automations.manage");

  return (
    <SectionPlaceholder
      title="Automations"
      description="Set up rules that act on comments, messages and posts."
      icon={<Workflow />}
    />
  );
}
