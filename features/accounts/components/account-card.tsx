import { StatusBadge } from "@/components/shared/status-badge";
import { PlatformIcon } from "@/components/shared/platform-icon";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { getPlatform } from "@/config/platforms";
import { MISSING_VALUE } from "@/lib/utils/format";
import { formatDateInTimeZone, formatInTimeZone } from "@/lib/utils/timezone";

import { summariseCapabilities } from "../capability-summary";
import type { SocialAccountDto } from "../types";
import { AccountActions } from "./account-actions";

export type AccountCardProps = {
  workspaceSlug: string;
  /** Workspace time zone, for the dates on the card. */
  timezone: string;
  account: SocialAccountDto;
  /** True when the platform renews the login by itself (no "expires" date is shown then). */
  renewsAutomatically: boolean;
  canConnect: boolean;
  canDisconnect: boolean;
};

function dateOrNull(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function connectionText(account: SocialAccountDto, renewsAutomatically: boolean, timezone: string): string {
  if (account.status === "disconnected") return "Not connected";
  if (account.status === "needs_reauth") return "Stopped working: reconnect";
  const expires = dateOrNull(account.tokenExpiresAt);
  if (account.status === "expiring_soon" && expires) {
    return `Expires ${formatDateInTimeZone(expires, timezone)}: reconnect before then`;
  }
  if (renewsAutomatically) return "Renewed automatically";
  if (!expires) return "No expiry date from the platform";
  return `Expires ${formatDateInTimeZone(expires, timezone)}`;
}

/** One connected account: who it is, whether the connection is healthy, and what it can do. */
export function AccountCard({
  workspaceSlug,
  timezone,
  account,
  renewsAutomatically,
  canConnect,
  canDisconnect,
}: AccountCardProps) {
  const platformName = getPlatform(account.platform).displayName;
  const handle = account.username
    ? account.username.startsWith("@")
      ? account.username
      : `@${account.username}`
    : null;
  const lastSync = dateOrNull(account.lastSyncedAt);
  const summary = account.capabilities ? summariseCapabilities(account.capabilities) : null;
  const connected = account.status !== "disconnected";

  return (
    <Card className="flex h-full flex-col">
      <CardContent className="flex flex-1 flex-col gap-4">
        <div className="flex items-start gap-3">
          <Avatar name={account.displayName} src={account.avatarUrl} size="lg" aria-hidden="true" />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h3 className="text-sm font-semibold wrap-anywhere text-text">{account.displayName}</h3>
            <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted">
              <PlatformIcon platform={account.platform} size="sm" decorative />
              <span>{platformName}</span>
              {handle ? <span className="min-w-0 wrap-anywhere">· {handle}</span> : null}
            </p>
          </div>
          {account.status === "error" ? (
            <Badge variant="danger">Error</Badge>
          ) : (
            <StatusBadge domain="social_account" status={account.status} />
          )}
        </div>

        {account.lastError && connected ? (
          <p className="rounded-control border border-danger bg-danger-soft px-3 py-2 text-xs wrap-anywhere text-text">
            {account.lastError}
          </p>
        ) : null}
        {!account.platformEnabled ? (
          <p className="text-xs text-muted">{platformName} is switched off in this environment.</p>
        ) : null}

        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
          <div className="flex min-w-0 flex-col gap-0.5">
            <dt className="text-xs text-muted">Connection</dt>
            <dd className="wrap-anywhere text-text">{connectionText(account, renewsAutomatically, timezone)}</dd>
          </div>
          <div className="flex min-w-0 flex-col gap-0.5">
            <dt className="text-xs text-muted">Last sync</dt>
            <dd className="wrap-anywhere text-text">
              {lastSync ? formatInTimeZone(lastSync, timezone) : connected ? "Not synced yet" : MISSING_VALUE}
            </dd>
          </div>
        </dl>

        {connected ? (
          <details className="text-sm">
            <summary className="cursor-pointer rounded-control text-xs font-medium text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              What this connection can do
            </summary>
            {summary ? (
              <div className="flex flex-col gap-2 pt-2 text-xs text-muted">
                {summary.supported.length > 0 ? (
                  <p>
                    <span className="font-medium text-text">Allowed: </span>
                    {summary.supported.join("; ")}.
                  </p>
                ) : null}
                {summary.notSupported.length > 0 ? (
                  <p>
                    <span className="font-medium text-text">Not available: </span>
                    {summary.notSupported.join("; ")}.
                  </p>
                ) : null}
                <p>
                  {account.grantedScopes.length === 0
                    ? "The platform did not report which permissions were granted."
                    : `${account.grantedScopes.length} ${account.grantedScopes.length === 1 ? "permission" : "permissions"} granted at ${platformName}.`}
                </p>
              </div>
            ) : (
              <p className="pt-2 text-xs text-muted">
                Not known for this account. Reconnect it to read its permissions again.
              </p>
            )}
          </details>
        ) : null}
      </CardContent>

      {canConnect || (canDisconnect && connected) ? (
        <CardFooter>
          <AccountActions
            workspaceSlug={workspaceSlug}
            accountId={account.id}
            platform={account.platform}
            platformName={platformName}
            displayName={account.displayName}
            showReconnect={account.platformEnabled && account.status !== "active"}
            canConnect={canConnect}
            canDisconnect={canDisconnect && connected}
          />
        </CardFooter>
      ) : null}
    </Card>
  );
}
