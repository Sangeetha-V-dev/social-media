"use client";

import { Check, Copy } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type InviteLinkPanelProps = {
  email: string;
  inviteUrl: string;
};

/**
 * Shown instead of "email sent" when this server has no email provider configured: the
 * admin passes the link on by hand. The link only works for the invited address.
 */
export function InviteLinkPanel({ email, inviteUrl }: InviteLinkPanelProps) {
  const inputId = useId();
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
    } catch {
      // Clipboard access can be refused; the link stays selectable in the field.
      setCopied(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-control border border-warning bg-warning-soft p-3">
      <p className="text-sm text-text">
        The invitation was created, but this server is not set up to send email. Send this link
        to <span className="font-medium wrap-anywhere">{email}</span> yourself. It works once, for
        that address only, and expires in 7 days.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <label htmlFor={inputId} className="text-xs font-medium text-text">
            Invitation link
          </label>
          <Input
            id={inputId}
            readOnly
            value={inviteUrl}
            onFocus={(event) => event.currentTarget.select()}
            className="font-mono"
          />
        </div>
        <Button onClick={copy}>
          {copied ? <Check aria-hidden="true" className="size-4" /> : <Copy aria-hidden="true" className="size-4" />}
          {copied ? "Copied" : "Copy link"}
        </Button>
      </div>
      <p aria-live="polite" className="sr-only">
        {copied ? "Invitation link copied" : ""}
      </p>
    </div>
  );
}
