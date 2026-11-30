import type { Metadata } from "next";

import { PageHeader } from "@/components/shared/page-header";
import { BillingOverview } from "@/features/settings/components/billing-overview";
import { getBillingOverview } from "@/features/settings/queries";
import { requireWorkspace } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Billing" };

/**
 * The plan of the workspace and its usage. Every member can read it; there is nothing to
 * change yet because billing is not connected.
 */
export default async function BillingSettingsPage({
  params,
}: PageProps<"/w/[workspaceSlug]/settings/billing">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members.
  const { workspace } = await requireWorkspace(workspaceSlug);
  const overview = await getBillingOverview(workspace.slug);

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <PageHeader
        title="Billing"
        description={`The plan of ${workspace.name} and how much of it is used.`}
        className="pb-0"
      />
      <BillingOverview overview={overview} />
    </div>
  );
}
