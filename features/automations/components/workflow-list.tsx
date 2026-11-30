import Link from "next/link";

import { StatusBadge } from "@/components/shared/status-badge";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TRIGGER_LABELS } from "@/lib/automations/definition";
import { routes } from "@/lib/constants/routes";
import { formatInTimeZone } from "@/lib/utils/timezone";

import type { WorkflowListItemDto, WorkflowStatus } from "../types";

/** Status with colour and text. `draft` is not one of the three run states, so it gets a neutral badge. */
export function WorkflowStatusBadge({ status }: { status: WorkflowStatus }) {
  if (status === "draft") return <Badge variant="info">Draft</Badge>;
  return <StatusBadge domain="automation" status={status} />;
}

export function formatRunTime(iso: string | null, timezone: string): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Not known";
  try {
    return formatInTimeZone(date, timezone);
  } catch {
    return date.toISOString();
  }
}

export type WorkflowListProps = {
  workspaceSlug: string;
  timezone: string;
  workflows: readonly WorkflowListItemDto[];
};

/** Workflows with status and last run (docs/UI_UX_GUIDELINES.md section 10). */
export function WorkflowList({ workspaceSlug, timezone, workflows }: WorkflowListProps) {
  const paths = routes.workspace(workspaceSlug);
  return (
    <Table>
      <TableCaption className="sr-only">Automation workflows with their trigger, status and last run</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Workflow</TableHead>
          <TableHead scope="col">Trigger</TableHead>
          <TableHead scope="col">Status</TableHead>
          <TableHead scope="col">Last run</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {workflows.map((workflow) => (
          <TableRow key={workflow.id}>
            <TableCell label="Workflow">
              <div className="flex flex-col gap-0.5">
                <Link href={paths.automation(workflow.id)} className="font-medium text-text underline-offset-4 hover:underline">
                  {workflow.name}
                </Link>
                {workflow.description ? <span className="text-xs text-muted">{workflow.description}</span> : null}
              </div>
            </TableCell>
            <TableCell label="Trigger">
              <span className="text-sm text-text">{TRIGGER_LABELS[workflow.triggerType]}</span>
              <span className="block text-xs text-muted">
                {workflow.actionCount} {workflow.actionCount === 1 ? "action" : "actions"}
              </span>
            </TableCell>
            <TableCell label="Status">
              <div className="flex flex-wrap items-center gap-2">
                <WorkflowStatusBadge status={workflow.status} />
                {workflow.autoSendEnabled ? <Badge variant="warning">Sends without approval</Badge> : null}
              </div>
            </TableCell>
            <TableCell label="Last run">
              <span className="text-sm text-muted">{formatRunTime(workflow.lastRunAt, timezone)}</span>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
