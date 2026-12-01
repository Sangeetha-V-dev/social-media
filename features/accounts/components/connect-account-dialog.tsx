"use client";

import { Check, Plus, X } from "lucide-react";
import { useState, useTransition } from "react";

import { FormError } from "@/components/forms/form-error";
import { PlatformIcon } from "@/components/shared/platform-icon";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Radio } from "@/components/ui/radio";
import type { PlatformId } from "@/config/platforms";

import { startConnectAction } from "../actions";
import type { ConnectablePlatformDto } from "../types";

export type ConnectAccountDialogProps = {
  workspaceSlug: string;
  /** Enabled platforms only. A platform that is switched off is never passed in. */
  platforms: ConnectablePlatformDto[];
  /** Label of the trigger button. */
  label?: string;
  variant?: "primary" | "secondary";
};

function NoteList({ title, items, tone }: { title: string; items: string[]; tone: "yes" | "no" | "plain" }) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="text-xs font-semibold tracking-wide text-muted uppercase">{title}</h4>
      <ul className="flex flex-col gap-1">
        {items.map((item) => (
          <li key={item} className="flex items-start gap-2 text-sm text-text">
            {tone === "yes" ? (
              <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
            ) : tone === "no" ? (
              <X aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted" />
            ) : (
              <span aria-hidden="true" className="mt-2 size-1 shrink-0 rounded-full bg-muted" />
            )}
            <span className="min-w-0 wrap-anywhere">{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * "Connect account" button and its dialog: choose a platform, read what it needs and what
 * it can and cannot do, then continue to the platform. Rendered only for roles that may
 * connect accounts; the Server Action checks the role again.
 */
export function ConnectAccountDialog({
  workspaceSlug,
  platforms,
  label = "Connect account",
  variant = "primary",
}: ConnectAccountDialogProps) {
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<PlatformId | null>(platforms[0]?.platform ?? null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const selected = platforms.find((platform) => platform.platform === selectedId) ?? null;

  function close() {
    setOpen(false);
    if (!isPending) setError(null);
  }

  function connect() {
    if (!selected) return;
    setError(null);
    startTransition(async () => {
      // On success the action redirects the browser to the platform and never returns.
      const result = await startConnectAction({ workspaceSlug, platform: selected.platform });
      if (result?.ok === false) {
        setError(result.error.message);
        setOpen(true);
      }
    });
  }

  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}>
        <Plus aria-hidden="true" className="size-4" />
        {label}
      </Button>

      <Dialog
        open={open}
        onClose={close}
        title="Connect account"
        description="Choose a platform and check what it needs. You then sign in at the platform itself; your password is never entered here."
        size="lg"
        closeOnBackdropClick={!isPending}
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button
              variant="primary"
              loading={isPending}
              disabled={!selected || !selected.configured}
              onClick={connect}
            >
              {selected ? `Continue to ${selected.displayName}` : "Continue"}
            </Button>
          </>
        }
      >
        {platforms.length === 0 ? (
          <p className="text-sm text-muted">No platform can be connected in this environment yet.</p>
        ) : (
          <div className="flex flex-col gap-5">
            <FormError message={error} />
            <fieldset className="flex flex-col gap-2" disabled={isPending}>
              <legend className="pb-2 text-sm font-medium text-text">Platform</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {platforms.map((platform) => (
                  <Radio
                    key={platform.platform}
                    name="platform"
                    value={platform.platform}
                    checked={platform.platform === selectedId}
                    onChange={() => {
                      setSelectedId(platform.platform);
                      setError(null);
                    }}
                    className="w-full items-center rounded-control border border-border px-3 py-2 has-checked:border-primary has-checked:bg-primary-soft"
                    label={
                      <span className="flex items-center gap-2">
                        <PlatformIcon platform={platform.platform} decorative />
                        <span className="font-medium">{platform.displayName}</span>
                      </span>
                    }
                  />
                ))}
              </div>
            </fieldset>

            {selected ? (
              <section
                aria-live="polite"
                aria-label={`${selected.displayName} requirements`}
                className="flex flex-col gap-4 rounded-card border border-border bg-surface-2 p-4"
              >
                <h3 className="text-sm font-semibold text-text">Before you connect {selected.displayName}</h3>
                {!selected.configured ? (
                  <p role="status" className="rounded-control border border-warning bg-warning-soft px-3 py-2 text-sm text-text">
                    {selected.displayName} is not set up in this environment yet, so it cannot be connected.
                  </p>
                ) : null}
                <NoteList title="You need" items={selected.requirements} tone="plain" />
                <NoteList title="What works" items={selected.supported} tone="yes" />
                <NoteList title="Not available" items={selected.notSupported} tone="no" />
                <NoteList title="Limits" items={selected.limits} tone="plain" />
              </section>
            ) : null}
          </div>
        )}
      </Dialog>
    </>
  );
}
