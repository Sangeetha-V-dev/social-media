"use client";

import { Pause, Play, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { routes } from "@/lib/constants/routes";

import { activateWorkflowAction, deleteWorkflowAction, disableAutoSendAction, pauseWorkflowAction } from "../actions";
import type { WorkflowStatus } from "../types";
import { AutoSendDialog } from "./auto-send-dialog";

export type WorkflowControlsProps = {
  workspaceSlug: string;
  workflow: {
    id: string;
    name: string;
    status: WorkflowStatus;
    /** True when a step sends a reply or a message: only then the opt-in is offered. */
    sendsExternally: boolean;
    autoSendEnabled: boolean;
    autoSendDailyCap: number | null;
  };
  /** Owners and admins. The Server Actions check the role again. */
  canEnableAutoSend: boolean;
};

/** Activate, pause, delete and the auto-send opt-in of one workflow. */
export function WorkflowControls({ workspaceSlug, workflow, canEnableAutoSend }: WorkflowControlsProps) {
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const [busy, setBusy] = useState<"activate" | "pause" | "delete" | "disable" | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [autoSendOpen, setAutoSendOpen] = useState(false);
  const ref = { workspaceSlug, workflowId: workflow.id };

  function activate() {
    setBusy("activate");
    setProblems([]);
    startTransition(async () => {
      const result = await activateWorkflowAction(ref);
      setBusy(null);
      if (!result.ok) {
        const reasons = Object.values(result.error.fieldErrors ?? {}).flat();
        setProblems(reasons.length > 0 ? [...new Set(reasons)] : [result.error.message]);
        return;
      }
      toast.success("Workflow activated", "It now runs for new events.");
      router.refresh();
    });
  }

  function pause() {
    setBusy("pause");
    setProblems([]);
    startTransition(async () => {
      const result = await pauseWorkflowAction(ref);
      setBusy(null);
      if (!result.ok) {
        setProblems([result.error.message]);
        return;
      }
      toast.success("Workflow paused", "Events that arrive while it is paused are not run later.");
      router.refresh();
    });
  }

  function remove() {
    setBusy("delete");
    startTransition(async () => {
      const result = await deleteWorkflowAction(ref);
      setBusy(null);
      setConfirmDelete(false);
      if (!result.ok) {
        setProblems([result.error.message]);
        return;
      }
      toast.success("Workflow deleted");
      router.push(routes.workspace(workspaceSlug).automations());
    });
  }

  function disableAutoSend() {
    setBusy("disable");
    startTransition(async () => {
      const result = await disableAutoSendAction(ref);
      setBusy(null);
      setConfirmDisable(false);
      if (!result.ok) {
        setProblems([result.error.message]);
        return;
      }
      toast.success("Replies wait for approval again");
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {workflow.status === "active" ? (
          <Button onClick={pause} loading={isPending && busy === "pause"} disabled={isPending}>
            <Pause aria-hidden="true" className="size-4" />
            Pause
          </Button>
        ) : (
          <Button variant="primary" onClick={activate} loading={isPending && busy === "activate"} disabled={isPending}>
            <Play aria-hidden="true" className="size-4" />
            {workflow.status === "draft" ? "Activate" : "Activate again"}
          </Button>
        )}

        {workflow.sendsExternally && canEnableAutoSend ? (
          workflow.autoSendEnabled ? (
            <Button onClick={() => setConfirmDisable(true)} disabled={isPending}>
              Require approval again
            </Button>
          ) : (
            <Button onClick={() => setAutoSendOpen(true)} disabled={isPending}>
              Send without approval…
            </Button>
          )
        ) : null}

        <Button variant="ghost" onClick={() => setConfirmDelete(true)} disabled={isPending}>
          <Trash2 aria-hidden="true" className="size-4" />
          Delete
        </Button>
      </div>

      {workflow.sendsExternally ? (
        <p className="text-sm text-muted">
          {workflow.autoSendEnabled
            ? `Sending without approval is on: up to ${workflow.autoSendDailyCap ?? 0} fixed-text replies a day are sent without review.`
            : "Replies of this workflow wait in the approval queue until a person approves them."}
        </p>
      ) : null}

      {problems.length > 0 ? (
        <div role="alert" className="rounded-control border border-danger bg-danger-soft px-3 py-2 text-sm text-text">
          <p className="font-medium">This could not be done:</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmDelete}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={remove}
        title={`Delete “${workflow.name}”?`}
        description="The workflow and its run history are removed. Replies that already wait for approval stay in the approval queue. This cannot be undone."
        confirmLabel="Delete workflow"
        loading={isPending && busy === "delete"}
      />
      <ConfirmDialog
        open={confirmDisable}
        onCancel={() => setConfirmDisable(false)}
        onConfirm={disableAutoSend}
        title="Require approval again?"
        description="From now on every reply of this workflow waits for a person to approve it. The change is recorded in the audit log."
        confirmLabel="Require approval"
        variant="primary"
        loading={isPending && busy === "disable"}
      />
      <AutoSendDialog
        workspaceSlug={workspaceSlug}
        workflowId={workflow.id}
        workflowName={workflow.name}
        open={autoSendOpen}
        onClose={() => setAutoSendOpen(false)}
        onEnabled={() => router.refresh()}
      />
    </div>
  );
}
