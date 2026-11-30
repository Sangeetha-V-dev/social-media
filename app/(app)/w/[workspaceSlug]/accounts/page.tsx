import { Share2 } from "lucide-react";
import type { Metadata } from "next";

import { SectionPlaceholder } from "@/components/layout/section-placeholder";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Accounts" };

// Placeholder until the feature phase replaces this page (docs/DEVELOPMENT_ROADMAP.md).
export default async function AccountsPage({
  params,
}: PageProps<"/w/[workspaceSlug]/accounts">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  await requireWorkspacePermission(workspaceSlug, "accounts.read");

  return (
    <SectionPlaceholder
      title="Accounts"
      description="Connect social accounts and check their connection status."
      icon={<Share2 />}
    />
  );
}
