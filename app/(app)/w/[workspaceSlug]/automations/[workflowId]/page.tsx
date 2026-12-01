import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/shared/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { RunHistory } from "@/features/automations/components/run-history";
import { TestRunPanel } from "@/features/automations/components/test-run-panel";
import { WorkflowBuilder } from "@/features/automations/components/workflow-builder";
import { WorkflowControls } from "@/features/automations/components/workflow-controls";
import { formatRunTime, WorkflowStatusBadge } from "@/features/automations/components/workflow-list";
import { WorkflowTabs } from "@/features/automations/components/workflow-tabs";
import { getBuilderOptions, getWorkflow, listRecentEvents, listRuns } from "@/features/automations/queries";
import { definitionSendsExternally } from "@/lib/automations/definition";
import { routes } from "@/lib/constants/routes";
import { can } from "@/lib/dal/permissions";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Workflow" };

/** One workflow: status and controls, the step list, the test run and the run history. */
export default async function AutomationPage({ params }: PageProps<"/w/[workspaceSlug]/automations/[workflowId]">) {
  const { workspaceSlug, workflowId } = await params;
  // Not-found for non-members and for roles without the permission.
  const { workspace, role } = await requireWorkspacePermission(workspaceSlug, "automations.manage");

  const workflow = await getWorkflow(workspace.slug, workflowId);
  if (!workflow) notFound();

  const triggerType = workflow.definition?.trigger.type ?? "comment_received";
  const [options, runs, recentEvents] = await Promise.all([
    getBuilderOptions(workspace.slug),
    listRuns(workspace.slug, workflow.id),
    workflow.definition ? listRecentEvents(workspace.slug, triggerType) : Promise.resolve([]),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={workflow.name}
        description={workflow.description ?? undefined}
        className="pb-0"
        actions={
          <Link href={routes.workspace(workspace.slug).automations()} className={buttonVariants({ variant: "secondary" })}>
            Back to automations
          </Link>
        }
      />

      <section aria-label="Status" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center gap-2">
          <WorkflowStatusBadge status={workflow.status} />
          {workflow.autoSend.enabled ? <Badge variant="warning">Sends without approval</Badge> : null}
          <span className="text-sm text-muted">Last run: {formatRunTime(workflow.lastRunAt, workspace.timezone)}</span>
        </div>
        {workflow.status === "error" ? (
          <p role="status" className="rounded-control border border-danger bg-danger-soft px-3 py-2 text-sm text-text">
            This workflow was stopped because it failed five times in a row. Look at the run history, fix the cause, then activate it again.
          </p>
        ) : null}
        {workflow.definition ? null : (
          <p role="status" className="rounded-control border border-danger bg-danger-soft px-3 py-2 text-sm text-text">
            The saved steps of this workflow cannot be read, so it cannot run. Build the steps again and save.
          </p>
        )}
        <WorkflowControls
          workspaceSlug={workspace.slug}
          canEnableAutoSend={can(role, "automations.enable_auto_send")}
          workflow={{
            id: workflow.id,
            name: workflow.name,
            status: workflow.status,
            sendsExternally: workflow.definition ? definitionSendsExternally(workflow.definition) : false,
            autoSendEnabled: workflow.autoSend.enabled,
            autoSendDailyCap: workflow.autoSend.dailyCap,
          }}
        />
      </section>

      <WorkflowTabs
        builder={
          <WorkflowBuilder
            // A saved change gives a new version of the steps: start the form from it.
            key={workflow.updatedAt}
            workspaceSlug={workspace.slug}
            options={options}
            workflow={{
              id: workflow.id,
              name: workflow.name,
              description: workflow.description,
              definition: workflow.definition,
              autoSendEnabled: workflow.autoSend.enabled,
            }}
          />
        }
        test={
          <TestRunPanel
            workspaceSlug={workspace.slug}
            workflowId={workflow.id}
            trigger={triggerType}
            timezone={workspace.timezone}
            accounts={options.accounts}
            recentEvents={recentEvents}
          />
        }
        history={<RunHistory key={runs.items[0]?.id ?? "empty"} workspaceSlug={workspace.slug} workflowId={workflow.id} timezone={workspace.timezone} initial={runs} />}
      />
    </div>
  );
}
