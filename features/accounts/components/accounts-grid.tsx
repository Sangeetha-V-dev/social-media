import type { PlatformId } from "@/config/platforms";

import type { SocialAccountDto } from "../types";
import { AccountCard } from "./account-card";

export type AccountsGridProps = {
  workspaceSlug: string;
  timezone: string;
  accounts: SocialAccountDto[];
  /** Platforms whose login is renewed without the person doing anything. */
  autoRenewPlatforms: readonly PlatformId[];
  canConnect: boolean;
  canDisconnect: boolean;
};

/** Account cards: one column on a phone, up to three on a wide screen. */
export function AccountsGrid({
  workspaceSlug,
  timezone,
  accounts,
  autoRenewPlatforms,
  canConnect,
  canDisconnect,
}: AccountsGridProps) {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {accounts.map((account) => (
        <li key={account.id} className="min-w-0">
          <AccountCard
            workspaceSlug={workspaceSlug}
            timezone={timezone}
            account={account}
            renewsAutomatically={autoRenewPlatforms.includes(account.platform)}
            canConnect={canConnect}
            canDisconnect={canDisconnect}
          />
        </li>
      ))}
    </ul>
  );
}
