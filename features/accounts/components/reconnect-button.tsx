"use client";

import { RefreshCw } from "lucide-react";
import { useTransition } from "react";

import { Button, type ButtonSize, type ButtonVariant } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import type { PlatformId } from "@/config/platforms";

import { startConnectAction } from "../actions";

export type ReconnectButtonProps = {
  workspaceSlug: string;
  accountId: string;
  platform: PlatformId;
  /** Name of the account, for the accessible name: "Reconnect Fake Bakery". */
  accountName: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
};

/** Starts the OAuth flow again for an existing account. On success the browser leaves for the platform. */
export function ReconnectButton({
  workspaceSlug,
  accountId,
  platform,
  accountName,
  variant = "secondary",
  size = "sm",
}: ReconnectButtonProps) {
  const toast = useToast();
  const [isPending, startTransition] = useTransition();

  function reconnect() {
    startTransition(async () => {
      const result = await startConnectAction({ workspaceSlug, platform, reconnectAccountId: accountId });
      if (result?.ok === false) toast.error("The account was not reconnected", result.error.message);
    });
  }

  return (
    <Button variant={variant} size={size} loading={isPending} onClick={reconnect} aria-label={`Reconnect ${accountName}`}>
      <RefreshCw aria-hidden="true" className="size-4" />
      Reconnect
    </Button>
  );
}
