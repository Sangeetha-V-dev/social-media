"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";

import { FormError } from "@/components/forms/form-error";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { routes } from "@/lib/constants/routes";

import { cancelAccountSelectionAction, completeAccountSelectionAction } from "../actions";
import type { SelectableAccountDto } from "../types";

export type AccountSelectionFormProps = {
  workspaceSlug: string;
  /** Id of the pending connection. Not a secret and not the OAuth state value. */
  stateId: string;
  platformName: string;
  accounts: SelectableAccountDto[];
};

/**
 * Selection screen after the platform returned several Pages or channels: nothing is
 * connected until the person ticks the ones to add and confirms.
 */
export function AccountSelectionForm({ workspaceSlug, stateId, platformName, accounts }: AccountSelectionFormProps) {
  const router = useRouter();
  const available = accounts.filter((account) => account.unavailableReason === null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const errorRef = useRef<HTMLDivElement>(null);
  const accountsPage = routes.workspace(workspaceSlug);

  function toggle(id: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selected.size === 0) {
      setError("Choose at least one account to connect.");
      errorRef.current?.focus();
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await completeAccountSelectionAction({
        workspaceSlug,
        stateId,
        externalAccountIds: [...selected],
      });
      if (!result.ok) {
        setError(result.error.message);
        errorRef.current?.focus();
        return;
      }
      router.push(accountsPage.accounts({ connected: result.data.platform }));
    });
  }

  function cancel() {
    startTransition(async () => {
      // Whatever the answer, the person leaves; the pending record expires by itself anyway.
      await cancelAccountSelectionAction({ workspaceSlug, stateId });
      router.push(accountsPage.accounts({ error: "cancelled" }));
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5">
      <FormError ref={errorRef} message={error} />

      <fieldset disabled={isPending} className="flex flex-col gap-2">
        <legend className="pb-2 text-sm font-medium text-text">
          {platformName} accounts this login can manage
        </legend>
        <ul className="flex flex-col divide-y divide-border rounded-card border border-border bg-surface">
          {accounts.map((account) => {
            const disabled = account.unavailableReason !== null;
            return (
              <li key={account.externalAccountId} className="px-4 py-3">
                <Checkbox
                  name="externalAccountIds"
                  value={account.externalAccountId}
                  checked={selected.has(account.externalAccountId)}
                  disabled={disabled}
                  onChange={(event) => toggle(account.externalAccountId, event.target.checked)}
                  className="w-full items-center gap-3"
                  label={
                    <span className="flex min-w-0 items-center gap-3">
                      <Avatar name={account.displayName} src={account.avatarUrl} aria-hidden="true" />
                      <span className="flex min-w-0 flex-col">
                        <span className="flex flex-wrap items-center gap-2 font-medium wrap-anywhere">
                          {account.displayName}
                          {account.alreadyConnected ? <Badge variant="info">Already connected</Badge> : null}
                        </span>
                        {account.username ? (
                          <span className="text-xs wrap-anywhere text-muted">{account.username}</span>
                        ) : null}
                      </span>
                    </span>
                  }
                  description={
                    disabled
                      ? `Cannot be connected: ${account.unavailableReason}`
                      : account.alreadyConnected
                        ? "Choosing it again replaces its saved login."
                        : undefined
                  }
                />
              </li>
            );
          })}
        </ul>
      </fieldset>

      {available.length === 0 ? (
        <p role="status" className="rounded-control border border-warning bg-warning-soft px-3 py-2 text-sm text-text">
          None of these accounts can be connected with this login. Check the reasons above, then try again.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button onClick={cancel} disabled={isPending}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={isPending} disabled={available.length === 0}>
          {selected.size > 1 ? `Connect ${selected.size} accounts` : "Connect account"}
        </Button>
      </div>
    </form>
  );
}
