import { TrendingUp } from "lucide-react";
import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/layout/section-placeholder";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Predictions" };

// Placeholder until the feature phase replaces this page (docs/DEVELOPMENT_ROADMAP.md).
export default async function PredictionsPage({
  params,
}: PageProps<"/w/[workspaceSlug]/predictions">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  await requireWorkspacePermission(workspaceSlug, "predictions.read");

  return (
    <SectionPlaceholder
      title="Predictions"
      description="See estimates based on your own post history, with their measured error."
      icon={<TrendingUp />}
    />
  );
}
