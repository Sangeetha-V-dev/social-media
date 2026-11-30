import { Plus, Workflow } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/shared/page-header";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { WorkflowList } from "@/features/automations/components/workflow-list";
import { listWorkflows } from "@/features/automations/queries";
import { routes } from "@/lib/constants/routes";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Automations" };

/** Workflows of the workspace with status and last run. Owners and admins only. */
export default async function AutomationsPage({ params }: PageProps<"/w/[workspaceSlug]/automations">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  const { workspace } = await requireWorkspacePermission(workspaceSlug, "automations.manage");
  const workflows = await listWorkflows(workspace.slug);
  const paths = routes.workspace(workspace.slug);

  const newLink = (
    <Link href={paths.automationNew()} className={buttonVariants({ variant: "primary" })}>
      <Plus aria-hidden="true" className="size-4" />
      New workflow
    </Link>
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Automations"
        description="Rules that react to comments, messages and posts. Replies always wait for a person's approval unless an owner or admin switches that off for one workflow."
        className="pb-0"
        actions={workflows.length > 0 ? newLink : null}
      />

      {workflows.length === 0 ? (
        <EmptyState
          icon={<Workflow />}
          title="No workflows yet"
          description="A workflow is a trigger, optional conditions and one or more actions. For example: when a negative comment arrives, notify the admins and assign it to you."
          action={newLink}
        />
      ) : (
        <WorkflowList workspaceSlug={workspace.slug} timezone={workspace.timezone} workflows={workflows} />
      )}
    </div>
  );
}
