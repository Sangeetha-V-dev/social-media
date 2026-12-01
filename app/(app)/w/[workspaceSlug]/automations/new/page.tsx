import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/shared/page-header";
import { buttonVariants } from "@/components/ui/button";
import { WorkflowBuilder } from "@/features/automations/components/workflow-builder";
import { getBuilderOptions } from "@/features/automations/queries";
import { routes } from "@/lib/constants/routes";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "New workflow" };

/** The builder for a new workflow. Owners and admins only; saved as a draft. */
export default async function NewAutomationPage({ params }: PageProps<"/w/[workspaceSlug]/automations/new">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the permission.
  const { workspace } = await requireWorkspacePermission(workspaceSlug, "automations.manage");
  const options = await getBuilderOptions(workspace.slug);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="New workflow"
        description="Choose what starts it, when it applies and what it does. It is saved as a draft, so you can test it before it runs."
        className="pb-0"
        actions={
          <Link href={routes.workspace(workspace.slug).automations()} className={buttonVariants({ variant: "secondary" })}>
            Back to automations
          </Link>
        }
      />
      <WorkflowBuilder workspaceSlug={workspace.slug} options={options} />
    </div>
  );
}
