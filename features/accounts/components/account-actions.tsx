"use client";

import { EllipsisVertical, Pencil, Unplug } from "lucide-react";
import { useRef, useState, useTransition, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import type { PlatformId } from "@/config/platforms";

import { disconnectAccountAction, renameAccountAction } from "../actions";
import { DISPLAY_NAME_MAX_LENGTH } from "../schemas";
import { ReconnectButton } from "./reconnect-button";

export type AccountActionsProps = {
  workspaceSlug: string;
  accountId: string;
  platform: PlatformId;
  platformName: string;
  displayName: string;
  /** Show "Reconnect" (the account is not healthy and its platform is enabled). */
  showReconnect: boolean;
  /** The role may rename and reconnect (`accounts.connect`). */
  canConnect: boolean;
  /** The role may disconnect and the account is still connected. */
  canDisconnect: boolean;
};

/**
 * Buttons of one account card: Reconnect, and a menu with Rename and Disconnect.
 * Hiding is a convenience; every Server Action checks the role again.
 */
export function AccountActions({
  workspaceSlug,
  accountId,
  platform,
  platformName,
  displayName,
  showReconnect,
  canConnect,
  canDisconnect,
}: AccountActionsProps) {
  const toast = useToast();
  const [dialog, setDialog] = useState<"rename" | "disconnect" | null>(null);
  const [name, setName] = useState(displayName);
  const [nameError, setNameError] = useState<string | undefined>();
  const [isPending, startTransition] = useTransition();
  const nameRef = useRef<HTMLInputElement>(null);
  const formId = `rename-account-${accountId}`;

  if (!canConnect && !canDisconnect) return null;

  function disconnect() {
    startTransition(async () => {
      const result = await disconnectAccountAction({ workspaceSlug, accountId });
      setDialog(null);
      if (!result.ok) {
        toast.error("The account was not disconnected", result.error.message);
        return;
      }
      toast.success(
        "Account disconnected",
        result.data.revokedAtPlatform
          ? `${displayName} was disconnected and ${platformName} removed this app's access.`
          : `${displayName} was disconnected and its saved login was deleted. To remove the app at ${platformName} as well, use the app settings of your ${platformName} account.`,
      );
    });
  }

  function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNameError(undefined);
    startTransition(async () => {
      const result = await renameAccountAction({ workspaceSlug, accountId, displayName: name });
      if (!result.ok) {
        setNameError(result.error.fieldErrors?.displayName?.[0] ?? result.error.message);
        nameRef.current?.focus();
        return;
      }
      setDialog(null);
      toast.success("Account renamed");
    });
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {showReconnect && canConnect ? (
          <ReconnectButton
            workspaceSlug={workspaceSlug}
            accountId={accountId}
            platform={platform}
            accountName={displayName}
          />
        ) : null}
        <DropdownMenu
          trigger={<EllipsisVertical aria-hidden="true" />}
          triggerAriaLabel={`Actions for ${displayName}`}
          triggerVariant="ghost"
          triggerSize="sm"
          align="end"
          disabled={isPending}
        >
          {canConnect ? (
            <DropdownMenuItem
              icon={<Pencil />}
              onSelect={() => {
                setName(displayName);
                setNameError(undefined);
                setDialog("rename");
              }}
            >
              Rename
            </DropdownMenuItem>
          ) : null}
          {canDisconnect ? (
            <DropdownMenuItem variant="danger" icon={<Unplug />} onSelect={() => setDialog("disconnect")}>
              Disconnect
            </DropdownMenuItem>
          ) : null}
        </DropdownMenu>
      </div>

      <ConfirmDialog
        open={dialog === "disconnect"}
        onCancel={() => setDialog(null)}
        onConfirm={disconnect}
        loading={isPending}
        title={`Disconnect ${displayName}?`}
        description={`The saved ${platformName} login is deleted and posts that are still scheduled for this account are cancelled. Published posts and statistics stay. You can connect the account again later.`}
        confirmLabel="Disconnect account"
      />

      <Dialog
        open={dialog === "rename"}
        onClose={() => setDialog(null)}
        title="Rename account"
        description={`The name is used inside this workspace only. Nothing changes at ${platformName}.`}
        size="sm"
        initialFocusRef={nameRef}
        footer={
          <>
            <Button onClick={() => setDialog(null)}>Cancel</Button>
            <Button type="submit" form={formId} variant="primary" loading={isPending}>
              Save name
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={rename} noValidate>
          <Field label="Name" required error={nameError}>
            <Input
              ref={nameRef}
              name="displayName"
              autoComplete="off"
              maxLength={DISPLAY_NAME_MAX_LENGTH}
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={isPending}
            />
          </Field>
        </form>
      </Dialog>
    </>
  );
}
