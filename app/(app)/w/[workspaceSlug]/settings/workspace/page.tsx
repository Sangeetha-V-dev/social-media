import type { Metadata } from "next";

import { PageHeader } from "@/components/shared/page-header";
import { DeleteWorkspaceCard } from "@/features/workspaces/components/delete-workspace-card";
import { WorkspaceSettingsForm } from "@/features/workspaces/components/workspace-settings-form";
import { getWorkspaceSettings } from "@/features/workspaces/queries";
import { listTimeZones } from "@/features/workspaces/time-zones";

export const metadata: Metadata = { title: "Workspace settings" };

/**
 * Workspace name, time zone and approval setting. Every member can read them; owners and
 * admins can change them; only the owner sees the delete section. The Server Actions check
 * the role again.
 */
export default async function WorkspaceSettingsPage({
  params,
}: PageProps<"/w/[workspaceSlug]/settings/workspace">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members (inside the query, through the data access layer).
  const { workspace, canUpdate, canDelete } = await getWorkspaceSettings(workspaceSlug);

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <PageHeader
        title="Workspace"
        description="Settings that apply to everyone in this workspace."
        className="pb-0"
      />
      <WorkspaceSettingsForm
        // A saved change gives the form its new starting values.
        key={`${workspace.name}:${workspace.timezone}:${workspace.approvalRequired}`}
        workspace={workspace}
        canUpdate={canUpdate}
        timeZones={listTimeZones()}
      />
      {canDelete ? (
        <DeleteWorkspaceCard workspaceSlug={workspace.slug} workspaceName={workspace.name} />
      ) : null}
    </div>
  );
}
