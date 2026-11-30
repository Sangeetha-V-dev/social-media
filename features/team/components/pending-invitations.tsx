"use client";

import { useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { formatDateInTimeZone } from "@/lib/utils/timezone";

import { resendInvitationAction, revokeInvitationAction } from "../actions";
import { ROLE_LABELS, type InvitationDto } from "../types";
import { InviteLinkPanel } from "./invite-link-panel";

export type PendingInvitationsProps = {
  workspaceSlug: string;
  /** Workspace time zone, for the dates. */
  timezone: string;
  invitations: readonly InvitationDto[];
};

function formatDate(iso: string, timezone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return formatDateInTimeZone(date, timezone);
  } catch {
    return formatDateInTimeZone(date, "UTC");
  }
}

/** Pending invitations with "Resend" and "Revoke". Rendered only for roles that may invite. */
export function PendingInvitations({ workspaceSlug, timezone, invitations }: PendingInvitationsProps) {
  const toast = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<InvitationDto | null>(null);
  const [link, setLink] = useState<{ email: string; inviteUrl: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  function resend(invitation: InvitationDto) {
    setBusyId(invitation.id);
    startTransition(async () => {
      const result = await resendInvitationAction({ workspaceSlug, invitationId: invitation.id });
      setBusyId(null);
      if (!result.ok) {
        toast.error("The invitation was not re-sent", result.error.message);
      } else if (result.data.emailSent) {
        toast.success("Invitation re-sent", `${invitation.email} got a new link. The old link no longer works.`);
      } else if (result.data.inviteUrl) {
        setLink({ email: invitation.email, inviteUrl: result.data.inviteUrl });
      } else {
        toast.toast({
          variant: "warning",
          title: "A new link was created, but the email was not sent",
          description: "Try “Resend” again in a moment.",
        });
      }
    });
  }

  function revoke() {
    if (!revoking) return;
    const invitation = revoking;
    setBusyId(invitation.id);
    startTransition(async () => {
      const result = await revokeInvitationAction({ workspaceSlug, invitationId: invitation.id });
      setBusyId(null);
      setRevoking(null);
      if (result.ok) toast.success("Invitation revoked", `The link sent to ${invitation.email} no longer works.`);
      else toast.error("The invitation was not revoked", result.error.message);
    });
  }

  return (
    <>
      <Table>
        <TableCaption>Pending invitations</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Email</TableHead>
            <TableHead>Role</TableHead>
            <TableHead>Sent</TableHead>
            <TableHead>Expires</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {invitations.map((invitation) => {
            const busy = isPending && busyId === invitation.id;
            return (
              <TableRow key={invitation.id}>
                <TableCell className="font-medium wrap-anywhere">{invitation.email}</TableCell>
                <TableCell label="Role">
                  <Badge>{ROLE_LABELS[invitation.role]}</Badge>
                </TableCell>
                <TableCell label="Sent" className="whitespace-nowrap text-muted">
                  {formatDate(invitation.createdAt, timezone)}
                </TableCell>
                <TableCell label="Expires" className="whitespace-nowrap text-muted">
                  {invitation.isExpired ? (
                    <Badge variant="warning">Expired</Badge>
                  ) : (
                    formatDate(invitation.expiresAt, timezone)
                  )}
                </TableCell>
                <TableCell className="md:text-right">
                  <span className="inline-flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      loading={busy && !revoking}
                      disabled={isPending}
                      aria-label={`Resend invitation to ${invitation.email}`}
                      onClick={() => resend(invitation)}
                    >
                      Resend
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={isPending}
                      aria-label={`Revoke invitation to ${invitation.email}`}
                      onClick={() => setRevoking(invitation)}
                    >
                      Revoke
                    </Button>
                  </span>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <ConfirmDialog
        open={revoking !== null}
        onCancel={() => setRevoking(null)}
        onConfirm={revoke}
        loading={isPending}
        title={revoking ? `Revoke the invitation to ${revoking.email}?` : "Revoke this invitation?"}
        description="The link in their email stops working. You can invite them again later."
        confirmLabel="Revoke invitation"
      />

      <Dialog
        open={link !== null}
        onClose={() => setLink(null)}
        title="New invitation link"
        footer={
          <Button variant="primary" onClick={() => setLink(null)}>
            Done
          </Button>
        }
      >
        {link ? <InviteLinkPanel email={link.email} inviteUrl={link.inviteUrl} /> : null}
      </Dialog>
    </>
  );
}
