"use client";

import { UserPlus } from "lucide-react";
import { useRef, useState, useTransition, type FormEvent } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";

import { inviteMemberAction } from "../actions";
import { INVITABLE_ROLES, ROLE_DESCRIPTIONS, ROLE_LABELS, type InvitableRole } from "../types";
import { InviteLinkPanel } from "./invite-link-panel";

export type InviteMemberDialogProps = {
  workspaceSlug: string;
  workspaceName: string;
};

const FORM_ID = "invite-member-form";

type Created = { email: string; inviteUrl: string };

/** "Invite member" button and its dialog. Rendered only for roles that may invite. */
export function InviteMemberDialog({ workspaceSlug, workspaceName }: InviteMemberDialogProps) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<InvitableRole>("editor");
  const [emailError, setEmailError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [isPending, startTransition] = useTransition();
  const emailRef = useRef<HTMLInputElement>(null);

  function reset() {
    setEmail("");
    setRole("editor");
    setEmailError(undefined);
    setFormError(null);
    setCreated(null);
  }

  // Esc always closes a native dialog, so closing is never refused here. If the dialog is
  // closed while the request runs, an answer that needs it opens it again.
  function close() {
    setOpen(false);
    if (!isPending) reset();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setEmailError(undefined);
    setFormError(null);

    startTransition(async () => {
      const result = await inviteMemberAction({ workspaceSlug, email, role });
      if (!result.ok) {
        const fieldMessage = result.error.fieldErrors?.email?.[0];
        if (fieldMessage) setEmailError(fieldMessage);
        else setFormError(result.error.message);
        setOpen(true);
        emailRef.current?.focus();
        return;
      }

      const { invitation, emailSent, inviteUrl } = result.data;
      if (emailSent) {
        toast.success("Invitation sent", `${invitation.email} will get an email with a link to join.`);
        setOpen(false);
        reset();
      } else if (inviteUrl) {
        setCreated({ email: invitation.email, inviteUrl });
        setOpen(true);
      } else {
        toast.toast({
          variant: "warning",
          title: "Invitation saved, but the email was not sent",
          description: "Use “Resend” in the list of pending invitations to try again.",
        });
        setOpen(false);
        reset();
      }
    });
  }

  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        <UserPlus aria-hidden="true" className="size-4" />
        Invite member
      </Button>

      <Dialog
        open={open}
        onClose={close}
        title="Invite member"
        description={
          created
            ? undefined
            : `They get an email with a link to join ${workspaceName}. The link works once and expires in 7 days.`
        }
        initialFocusRef={created ? undefined : emailRef}
        closeOnBackdropClick={!isPending}
        footer={
          created ? (
            <Button variant="primary" onClick={close}>
              Done
            </Button>
          ) : (
            <>
              <Button onClick={close}>
                Cancel
              </Button>
              <Button type="submit" form={FORM_ID} variant="primary" loading={isPending}>
                Send invitation
              </Button>
            </>
          )
        }
      >
        {created ? (
          <InviteLinkPanel email={created.email} inviteUrl={created.inviteUrl} />
        ) : (
          <form id={FORM_ID} onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
            <FormError message={formError} />
            <Field
              label="Email address"
              required
              error={emailError}
              hint="They must sign in, or register, with this exact address to accept."
            >
              <Input
                ref={emailRef}
                type="email"
                name="email"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={isPending}
              />
            </Field>
            <Field label="Role" required hint={ROLE_DESCRIPTIONS[role]}>
              <Select
                name="role"
                value={role}
                onChange={(event) => {
                  const next = INVITABLE_ROLES.find((item) => item === event.target.value);
                  if (next) setRole(next);
                }}
                disabled={isPending}
              >
                {INVITABLE_ROLES.map((item) => (
                  <option key={item} value={item}>
                    {ROLE_LABELS[item]}
                  </option>
                ))}
              </Select>
            </Field>
          </form>
        )}
      </Dialog>
    </>
  );
}
