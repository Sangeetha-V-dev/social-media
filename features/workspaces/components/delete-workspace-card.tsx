"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

import { deleteWorkspaceAction } from "../actions";

export type DeleteWorkspaceCardProps = {
  workspaceSlug: string;
  workspaceName: string;
};

const FORM_ID = "delete-workspace-form";

/** Danger zone of the workspace settings. Shown to the owner only; the server checks again. */
export function DeleteWorkspaceCard({ workspaceSlug, workspaceName }: DeleteWorkspaceCardProps) {
  const [open, setOpen] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);

  const matches = confirmName.trim() === workspaceName;

  // Esc always closes a native dialog, so closing is never refused here. If the dialog is
  // closed while the request runs, a refusal opens it again with the message.
  function close() {
    setOpen(false);
    if (isPending) return;
    setConfirmName("");
    setError(null);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!matches) {
      setError("The name does not match. Type the workspace name exactly as shown.");
      return;
    }
    setError(null);
    startTransition(async () => {
      // On success the action redirects to the workspace list and never returns here.
      const result = await deleteWorkspaceAction({ workspaceSlug, confirmName });
      // Optional chaining: after a redirect some runtimes resolve the call with nothing.
      if (result?.ok === false) {
        setError(result.error.message);
        setOpen(true);
      }
    });
  }

  return (
    <Card className="border-danger">
      <CardHeader>
        <CardTitle as="h2">Delete workspace</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-prose text-sm text-muted">
          Deleting the workspace closes it for every member at once and stops its scheduled
          posts. Its data is removed permanently after 30 days.
        </p>
        <Button variant="danger" onClick={() => setOpen(true)}>
          Delete workspace
        </Button>
      </CardContent>

      <Dialog
        open={open}
        onClose={close}
        title={`Delete ${workspaceName}?`}
        description="Every member loses access immediately, and scheduled posts will not be published. The data is removed permanently after 30 days."
        size="sm"
        initialFocusRef={inputRef}
        closeOnBackdropClick={!isPending}
        footer={
          <>
            <Button onClick={close}>
              Cancel
            </Button>
            <Button type="submit" form={FORM_ID} variant="danger" loading={isPending} disabled={!matches}>
              Delete workspace
            </Button>
          </>
        }
      >
        <form id={FORM_ID} onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
          <FormError message={error} />
          <Field
            label={
              <>
                Type <span className="font-semibold wrap-anywhere">{workspaceName}</span> to confirm
              </>
            }
            required
          >
            <Input
              ref={inputRef}
              name="confirmName"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={confirmName}
              onChange={(event) => setConfirmName(event.target.value)}
              disabled={isPending}
            />
          </Field>
        </form>
      </Dialog>
    </Card>
  );
}
