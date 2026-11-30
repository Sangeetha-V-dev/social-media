"use client";

import { History } from "lucide-react";
import { useState, useTransition } from "react";

import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ACTION_LABELS, type ActionType } from "@/lib/automations/definition";

import { listRunsAction } from "../actions";
import { RUN_STATUS_LABELS, type RunDto, type RunPageDto, type RunStatus, type StepResult, type StepStatus } from "../types";
import { formatRunTime } from "./workflow-list";

export type RunHistoryProps = {
  workspaceSlug: string;
  workflowId: string;
  timezone: string;
  /** The newest page, loaded by the server component. */
  initial: RunPageDto;
};

const RUN_VARIANTS: Readonly<Record<RunStatus, BadgeVariant>> = {
  queued: "neutral",
  running: "info",
  waiting_approval: "warning",
  succeeded: "success",
  failed: "danger",
  skipped: "neutral",
  cancelled: "neutral",
};

const STEP_LABELS: Readonly<Record<StepStatus, { label: string; variant: BadgeVariant }>> = {
  succeeded: { label: "Done", variant: "success" },
  failed: { label: "Failed", variant: "danger" },
  skipped: { label: "Skipped", variant: "neutral" },
  waiting_approval: { label: "Waiting for approval", variant: "warning" },
};

function stepTitle(step: StepResult): string {
  if (step.kind === "conditions") return "Conditions";
  return `Action ${step.index + 1}: ${ACTION_LABELS[step.type as ActionType] ?? step.type}`;
}

function RunItem({ run, timezone }: { run: RunDto; timezone: string }) {
  return (
    <li className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col">
          <span className="text-sm font-medium text-text">{run.triggerLabel}</span>
          <time dateTime={run.createdAt} className="text-xs text-muted">
            {formatRunTime(run.createdAt, timezone)}
          </time>
        </div>
        <Badge variant={RUN_VARIANTS[run.status]}>{RUN_STATUS_LABELS[run.status]}</Badge>
      </div>

      {/* Written by the engine in plain language; rendered as text. */}
      {run.errorMessage ? <p className="text-sm text-text">{run.errorMessage}</p> : null}

      {run.steps.length > 0 ? (
        <ol className="flex flex-col gap-2 border-t border-border pt-3">
          {run.steps.map((step) => (
            <li key={`${step.kind}-${step.index}`} className="flex flex-col gap-0.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-text">{stepTitle(step)}</span>
                <Badge variant={STEP_LABELS[step.status].variant}>{STEP_LABELS[step.status].label}</Badge>
              </div>
              <p className="text-sm text-muted">{step.message}</p>
            </li>
          ))}
        </ol>
      ) : run.status === "queued" ? (
        <p className="text-sm text-muted">Waiting for the next run of the automation job (about a minute).</p>
      ) : null}
    </li>
  );
}

/** Run history with each step's result in plain language. Older pages load on request. */
export function RunHistory({ workspaceSlug, workflowId, timezone, initial }: RunHistoryProps) {
  const [runs, setRuns] = useState<RunDto[]>(initial.items);
  const [cursor, setCursor] = useState<string | null>(initial.nextCursor);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function loadOlder() {
    if (!cursor) return;
    setError(null);
    startTransition(async () => {
      const result = await listRunsAction({ workspaceSlug, workflowId, cursor });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setRuns((current) => {
        const known = new Set(current.map((run) => run.id));
        return [...current, ...result.data.items.filter((run) => !known.has(run.id))];
      });
      setCursor(result.data.nextCursor);
    });
  }

  return (
    <section aria-labelledby="run-history-heading" className="flex flex-col gap-4">
      <h2 id="run-history-heading" className="text-lg font-semibold text-text">
        Run history
      </h2>

      {runs.length === 0 ? (
        <EmptyState
          as="h3"
          icon={<History />}
          title="No runs yet"
          description="Each time the trigger happens while the workflow is active, a run appears here with the result of every step."
        />
      ) : (
        <ol className="flex flex-col gap-3">
          {runs.map((run) => (
            <RunItem key={run.id} run={run} timezone={timezone} />
          ))}
        </ol>
      )}

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {cursor ? (
        <div>
          <Button onClick={loadOlder} loading={isPending}>
            Older runs
          </Button>
        </div>
      ) : null}
    </section>
  );
}
