import { Sparkles } from "lucide-react";
import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/layout/section-placeholder";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "AI Studio" };

// Placeholder until the feature phase replaces this page (docs/DEVELOPMENT_ROADMAP.md).
export default async function AIStudioPage({
  params,
}: PageProps<"/w/[workspaceSlug]/ai-studio">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  await requireWorkspacePermission(workspaceSlug, "ai.use");

  return (
    <SectionPlaceholder
      title="AI Studio"
      description="Draft captions, hashtags and post ideas that you review before use."
      icon={<Sparkles />}
    />
  );
}
