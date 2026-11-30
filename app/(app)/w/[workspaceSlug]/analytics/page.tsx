import { ChartColumn } from "lucide-react";
import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/layout/section-placeholder";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Analytics" };

// Placeholder until the feature phase replaces this page (docs/DEVELOPMENT_ROADMAP.md).
export default async function AnalyticsPage({
  params,
}: PageProps<"/w/[workspaceSlug]/analytics">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  await requireWorkspacePermission(workspaceSlug, "analytics.read");

  return (
    <SectionPlaceholder
      title="Analytics"
      description="Read performance numbers reported by each platform."
      icon={<ChartColumn />}
    />
  );
}
