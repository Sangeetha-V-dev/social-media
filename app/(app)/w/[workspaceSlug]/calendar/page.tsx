import { CalendarDays } from "lucide-react";
import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/layout/section-placeholder";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Calendar" };

// Placeholder until the feature phase replaces this page (docs/DEVELOPMENT_ROADMAP.md).
export default async function CalendarPage({
  params,
}: PageProps<"/w/[workspaceSlug]/calendar">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  await requireWorkspacePermission(workspaceSlug, "workspace.read");

  return (
    <SectionPlaceholder
      title="Calendar"
      description="See scheduled and published posts by day, in the workspace time zone."
      icon={<CalendarDays />}
    />
  );
}
