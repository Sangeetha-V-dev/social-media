import { Share2 } from "lucide-react";
import Link from "next/link";

import { PlatformIcon } from "@/components/shared/platform-icon";
import { StatusBadge } from "@/components/shared/status-badge";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { routes } from "@/lib/constants/routes";
import { can } from "@/lib/dal/permissions";
import { requireWorkspace } from "@/lib/dal/workspace";
import { formatRelativeTime } from "@/lib/utils/format";

import { listAccountHealth } from "../queries";
import type { AccountHealthDto } from "../types";
import { WidgetCard, WidgetEmpty } from "./widget-card";

function HealthBadge({ status }: { status: AccountHealthDto["status"] }) {
  // `error` is a connection fault that is not about the token; the shared status map has no entry for it.
  if (status === "error") return <Badge variant="danger">Error</Badge>;
  return <StatusBadge domain="social_account" status={status} />;
}

function healthNote(account: AccountHealthDto, now: Date): string {
  if (account.status === "needs_reauth") return "Reconnect this account to publish and sync again.";
  if (account.status === "error") return "The last sync failed. Open the account for details.";
  if (account.status === "expiring_soon" && account.tokenExpiresAt) {
    return `Access expires ${formatRelativeTime(account.tokenExpiresAt, now)}.`;
  }
  return account.lastSyncedAt
    ? `Last synced ${formatRelativeTime(account.lastSyncedAt, now)}.`
    : "Not synced yet.";
}

/** Connection status of every connected account, the ones needing action first. */
export async function AccountHealth({ workspaceSlug }: { workspaceSlug: string }) {
  const { workspace, role } = await requireWorkspace(workspaceSlug);
  const accounts = await listAccountHealth(workspaceSlug);
  const accountsHref = routes.workspace(workspace.slug).accounts();
  const now = new Date();

  return (
    <WidgetCard
      title="Account health"
      action={
        <Link href={accountsHref} className={buttonVariants({ variant: "link" })}>
          Open accounts
        </Link>
      }
    >
      {accounts.length === 0 ? (
        <WidgetEmpty
          icon={<Share2 />}
          title="No accounts connected"
          description={
            can(role, "accounts.connect")
              ? "Connect a social account to publish and to collect analytics."
              : "A workspace owner or admin connects social accounts."
          }
        />
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {accounts.map((account) => (
            <li key={account.id} className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex min-w-0 items-center gap-2 text-sm font-medium text-text">
                  {account.platform ? <PlatformIcon platform={account.platform} size="sm" /> : null}
                  <span className="truncate" title={account.displayName}>
                    {account.displayName}
                  </span>
                </span>
                <HealthBadge status={account.status} />
              </div>
              <p className="text-xs text-muted">{healthNote(account, now)}</p>
            </li>
          ))}
        </ul>
      )}
    </WidgetCard>
  );
}
