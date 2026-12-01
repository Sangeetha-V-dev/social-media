"use client";

import { Crown, EllipsisVertical, LogOut, UserMinus } from "lucide-react";
import { useState, useTransition } from "react";

import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Select } from "@/components/ui/select";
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
import { canChangeMemberRole, canRemoveMember } from "@/lib/dal/permissions";
import { formatDateInTimeZone } from "@/lib/utils/timezone";

import {
  changeMemberRoleAction,
  leaveWorkspaceAction,
  removeMemberAction,
  transferOwnershipAction,
} from "../actions";
import {
  INVITABLE_ROLES,
  ROLE_LABELS,
  type InvitableRole,
  type MemberDto,
  type TeamViewerDto,
} from "../types";

export type TeamMembersTableProps = {
  workspaceSlug: string;
  workspaceName: string;
  /** Workspace time zone, for the "Joined" date. */
  timezone: string;
  viewer: TeamViewerDto;
  members: readonly MemberDto[];
};

type Confirmation =
  | { kind: "remove"; member: MemberDto }
  | { kind: "transfer"; member: MemberDto }
  | { kind: "leave" };

function displayName(member: MemberDto): string {
  return member.fullName ?? member.email ?? "Member without a name";
}

function formatJoined(iso: string, timezone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return formatDateInTimeZone(date, timezone);
  } catch {
    return formatDateInTimeZone(date, "UTC");
  }
}

/**
 * Members with their roles. Controls appear only for what the viewer's role allows:
 * a role selector and "Remove" for owners and admins (never on the owner's row or on your
 * own), "Transfer ownership" for the owner, "Leave workspace" on your own row.
 * Hiding is a convenience; every action checks the role again on the server.
 */
export function TeamMembersTable({
  workspaceSlug,
  workspaceName,
  timezone,
  viewer,
  members,
}: TeamMembersTableProps) {
  const toast = useToast();
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [roleChange, setRoleChange] = useState<{ memberId: string; role: InvitableRole } | null>(null);
  const [isPending, startTransition] = useTransition();

  function changeRole(member: MemberDto, role: InvitableRole) {
    if (role === member.role) return;
    setRoleChange({ memberId: member.memberId, role });
    startTransition(async () => {
      const result = await changeMemberRoleAction({
        workspaceSlug,
        memberId: member.memberId,
        role,
      });
      setRoleChange(null);
      if (result.ok) {
        toast.success("Role changed", `${displayName(member)} is now ${ROLE_LABELS[role]}.`);
      } else {
        toast.error("The role was not changed", result.error.message);
      }
    });
  }

  function confirm() {
    if (!confirmation) return;
    const current = confirmation;

    startTransition(async () => {
      if (current.kind === "leave") {
        // On success the action redirects to the workspace list.
        const result = await leaveWorkspaceAction({ workspaceSlug });
        if (result?.ok === false) {
          toast.error("You could not leave the workspace", result.error.message);
          setConfirmation(null);
        }
        return;
      }

      if (current.kind === "remove") {
        const result = await removeMemberAction({
          workspaceSlug,
          memberId: current.member.memberId,
        });
        setConfirmation(null);
        if (result.ok) toast.success("Member removed", `${displayName(current.member)} no longer has access.`);
        else toast.error("The member was not removed", result.error.message);
        return;
      }

      const result = await transferOwnershipAction({
        workspaceSlug,
        memberId: current.member.memberId,
        confirm: true,
      });
      setConfirmation(null);
      if (result.ok) {
        toast.success("Ownership transferred", `${displayName(current.member)} is now the owner. You are an admin.`);
      } else {
        toast.error("Ownership was not transferred", result.error.message);
      }
    });
  }

  return (
    <>
      <Table>
        <TableCaption>Members of {workspaceName}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Member</TableHead>
            <TableHead>Role</TableHead>
            <TableHead>Joined</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {members.map((member) => {
            const name = displayName(member);
            const canEditRole =
              viewer.canChangeRoles &&
              !member.isSelf &&
              canChangeMemberRole(viewer.role, member.role, "viewer");
            const canRemove = viewer.canRemove && !member.isSelf && canRemoveMember(viewer.role, member.role);
            const canTransfer =
              viewer.canTransferOwnership && !member.isSelf && member.status === "active";
            const canLeave = member.isSelf && viewer.canLeave;
            const pendingRole = roleChange?.memberId === member.memberId ? roleChange.role : null;

            return (
              <TableRow key={member.memberId}>
                <TableCell>
                  <span className="flex min-w-0 items-center gap-3">
                    <Avatar name={name} src={member.avatarUrl} aria-hidden="true" />
                    <span className="flex min-w-0 flex-col">
                      <span className="flex flex-wrap items-center gap-2 font-medium wrap-anywhere">
                        {name}
                        {member.isSelf ? <Badge>You</Badge> : null}
                        {member.status === "suspended" ? <Badge variant="warning">Suspended</Badge> : null}
                      </span>
                      {member.email && member.fullName ? (
                        <span className="text-xs wrap-anywhere text-muted">{member.email}</span>
                      ) : null}
                    </span>
                  </span>
                </TableCell>
                <TableCell label="Role">
                  {canEditRole && member.role !== "owner" ? (
                    <Select
                      aria-label={`Role of ${name}`}
                      value={pendingRole ?? member.role}
                      disabled={isPending}
                      onChange={(event) => {
                        const next = INVITABLE_ROLES.find((role) => role === event.target.value);
                        if (next) changeRole(member, next);
                      }}
                      className="w-40"
                    >
                      {INVITABLE_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {ROLE_LABELS[role]}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <Badge variant={member.role === "owner" ? "primary" : "neutral"}>
                      {ROLE_LABELS[member.role]}
                    </Badge>
                  )}
                </TableCell>
                <TableCell label="Joined" className="whitespace-nowrap text-muted">
                  {formatJoined(member.joinedAt, timezone)}
                </TableCell>
                <TableCell className="md:text-right">
                  {canLeave ? (
                    <Button size="sm" disabled={isPending} onClick={() => setConfirmation({ kind: "leave" })}>
                      <LogOut aria-hidden="true" className="size-4" />
                      Leave workspace
                    </Button>
                  ) : null}
                  {canRemove || canTransfer ? (
                    <DropdownMenu
                      trigger={<EllipsisVertical aria-hidden="true" />}
                      triggerAriaLabel={`Actions for ${name}`}
                      triggerVariant="ghost"
                      triggerSize="sm"
                      align="end"
                      disabled={isPending}
                    >
                      {canTransfer ? (
                        <DropdownMenuItem
                          icon={<Crown />}
                          onSelect={() => setConfirmation({ kind: "transfer", member })}
                        >
                          Transfer ownership
                        </DropdownMenuItem>
                      ) : null}
                      {canRemove ? (
                        <DropdownMenuItem
                          variant="danger"
                          icon={<UserMinus />}
                          onSelect={() => setConfirmation({ kind: "remove", member })}
                        >
                          Remove from workspace
                        </DropdownMenuItem>
                      ) : null}
                    </DropdownMenu>
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <ConfirmDialog
        open={confirmation?.kind === "remove"}
        onCancel={() => setConfirmation(null)}
        onConfirm={confirm}
        loading={isPending}
        title={
          confirmation?.kind === "remove"
            ? `Remove ${displayName(confirmation.member)}?`
            : "Remove this member?"
        }
        description={`They lose access to ${workspaceName} immediately. Their posts and comments stay. You can invite them again later.`}
        confirmLabel="Remove member"
      />
      <ConfirmDialog
        open={confirmation?.kind === "transfer"}
        onCancel={() => setConfirmation(null)}
        onConfirm={confirm}
        loading={isPending}
        title={
          confirmation?.kind === "transfer"
            ? `Make ${displayName(confirmation.member)} the owner?`
            : "Transfer ownership?"
        }
        description={`They get full control of ${workspaceName}, including billing and deleting the workspace. You become an admin and cannot undo this yourself.`}
        confirmLabel="Transfer ownership"
      />
      <ConfirmDialog
        open={confirmation?.kind === "leave"}
        onCancel={() => setConfirmation(null)}
        onConfirm={confirm}
        loading={isPending}
        title={`Leave ${workspaceName}?`}
        description="You lose access to this workspace immediately. An owner or admin has to invite you again if you want to come back."
        confirmLabel="Leave workspace"
      />
    </>
  );
}
