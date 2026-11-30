"use client";

import { useRef, useState, useTransition } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";

import { rejectPostAction } from "../actions";
import { POST_LIMITS } from "../schemas";

export type RejectPostDialogProps = {
  open: boolean;
  onClose: () => void;
  workspaceSlug: string;
  postId: string;
  /**
   * `updatedAt` of the version the reviewer is looking at, read when "Send back" is pressed.
   * A post that changed since then is not sent back.
   */
  getExpectedUpdatedAt: () => string | undefined;
  /** Called after the post went back to draft. */
  onRejected: () => void;
};

/** Asks for the reason and sends the post back to its author as a draft. */
export function RejectPostDialog({
  open,
  onClose,
  workspaceSlug,
  postId,
  getExpectedUpdatedAt,
  onRejected,
}: RejectPostDialogProps) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  const reasonRef = useRef<HTMLTextAreaElement>(null);

  function submit() {
    setError(null);
    setFieldError(undefined);
    if (reason.trim().length === 0) {
      setFieldError("Say what should change so the author can fix it.");
      reasonRef.current?.focus();
      return;
    }
    startTransition(async () => {
      const expectedUpdatedAt = getExpectedUpdatedAt();
      if (!expectedUpdatedAt) {
        setError("Reload the page and review the post again.");
        return;
      }
      const result = await rejectPostAction({ workspaceSlug, postId, reason, expectedUpdatedAt });
      if (!result.ok) {
        setError(result.error.message);
        setFieldError(result.error.fieldErrors?.reason?.[0]);
        return;
      }
      setReason("");
      onRejected();
    });
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Send back for changes"
      description="The post becomes a draft again and its author is told why."
      size="md"
      initialFocusRef={reasonRef}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={pending} onClick={submit}>
            Send back
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <FormError message={error} />
        <Field label="What should change?" required error={fieldError}>
          <Textarea
            ref={reasonRef}
            rows={4}
            maxLength={POST_LIMITS.maxRejectReasonLength}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}
