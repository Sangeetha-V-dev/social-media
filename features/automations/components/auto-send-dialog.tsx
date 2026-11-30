"use client";

import { useId, useRef, useState, useTransition, type FormEvent } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { AUTOMATION_LIMITS } from "@/lib/automations/constants";

import { enableAutoSendAction } from "../actions";

export type AutoSendDialogProps = {
  workspaceSlug: string;
  workflowId: string;
  workflowName: string;
  open: boolean;
  onClose: () => void;
  onEnabled: () => void;
};

/**
 * The opt-in for sending without approval. It states the risk in plain words, requires a
 * daily limit and a confirmation, and the Server Action checks the role and the platform
 * policy again (docs/PROJECT_ARCHITECTURE.md 8.4).
 */
export function AutoSendDialog({ workspaceSlug, workflowId, workflowName, open, onClose, onEnabled }: AutoSendDialogProps) {
  const toast = useToast();
  const formId = useId();
  const capRef = useRef<HTMLInputElement>(null);
  const [cap, setCap] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [capError, setCapError] = useState<string | undefined>();
  const [ackError, setAckError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function close() {
    onClose();
    if (!isPending) {
      setCap("");
      setAcknowledged(false);
      setCapError(undefined);
      setAckError(undefined);
      setFormError(null);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const dailyCap = Number(cap);
    const capMessage =
      cap.trim() === ""
        ? "Enter a daily limit. It is required."
        : !Number.isInteger(dailyCap) || dailyCap < 1 || dailyCap > AUTOMATION_LIMITS.maxAutoSendDailyCap
          ? `Enter a whole number from 1 to ${AUTOMATION_LIMITS.maxAutoSendDailyCap.toLocaleString("en-US")}.`
          : undefined;
    const ackMessage = acknowledged ? undefined : "Confirm that you understand the risk.";
    setCapError(capMessage);
    setAckError(ackMessage);
    if (capMessage) {
      capRef.current?.focus();
      return;
    }
    if (ackMessage) return;

    startTransition(async () => {
      const result = await enableAutoSendAction({ workspaceSlug, workflowId, dailyCap, acknowledgeRisk: true });
      if (!result.ok) {
        const fieldMessage = result.error.fieldErrors?.dailyCap?.[0];
        if (fieldMessage) setCapError(fieldMessage);
        else setFormError(result.error.message);
        return;
      }
      toast.toast({
        variant: "warning",
        title: "Sending without approval is on",
        description: `"${workflowName}" now sends up to ${dailyCap} ${dailyCap === 1 ? "reply" : "replies"} a day without review.`,
      });
      onEnabled();
      close();
    });
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Send replies without approval?"
      closeOnBackdropClick={!isPending}
      initialFocusRef={capRef}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" form={formId} variant="danger" loading={isPending}>
            Turn on sending without approval
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
        <div role="note" className="flex flex-col gap-2 rounded-control border border-warning bg-warning-soft px-3 py-3 text-sm text-text">
          <p className="font-semibold">Read this first</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              The fixed-text replies of “{workflowName}” will be sent to people on the platform as soon as its conditions match. Nobody reads them first.
            </li>
            <li>A reply that is sent is public or lands in a person’s inbox. It cannot be taken back from here.</li>
            <li>A condition that matches more than you expect can send the same text to many people. The daily limit is the only brake.</li>
            <li>AI drafts are not affected: they always wait for approval.</li>
            <li>It works only on Facebook and Instagram, inside the platform’s reply window. At the daily limit, further replies wait for approval again.</li>
            <li>Turning this on is recorded in the audit log with your name.</li>
          </ul>
        </div>

        <FormError message={formError} />

        <Field
          label="Daily limit"
          required
          error={capError}
          hint={`The most replies this workflow may send in 24 hours without approval (1 to ${AUTOMATION_LIMITS.maxAutoSendDailyCap.toLocaleString("en-US")}).`}
        >
          <Input
            ref={capRef}
            name="dailyCap"
            type="number"
            inputMode="numeric"
            min={1}
            max={AUTOMATION_LIMITS.maxAutoSendDailyCap}
            step={1}
            value={cap}
            disabled={isPending}
            onChange={(event) => setCap(event.target.value)}
          />
        </Field>

        <div className="flex flex-col gap-1">
          <Checkbox
            name="acknowledgeRisk"
            label="I understand that replies will be sent without anyone reviewing them."
            checked={acknowledged}
            disabled={isPending}
            aria-invalid={ackError ? true : undefined}
            onChange={(event) => setAcknowledged(event.target.checked)}
          />
          {ackError ? (
            <p role="alert" className="text-sm text-danger">
              {ackError}
            </p>
          ) : null}
        </div>
      </form>
    </Dialog>
  );
}
