import { Share2 } from "lucide-react";
import type { Metadata } from "next";

import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { AccountsGrid } from "@/features/accounts/components/accounts-grid";
import { ConnectAccountDialog } from "@/features/accounts/components/connect-account-dialog";
import { ConnectResultNotice } from "@/features/accounts/components/connect-result-notice";
import {
  listAutoRenewPlatforms,
  listConnectablePlatforms,
  listSocialAccounts,
} from "@/features/accounts/queries";
import { getLimitUsage } from "@/features/billing/limits";
import { can } from "@/lib/dal/permissions";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Accounts" };

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Connected social accounts. Every member can see the list; connecting, renaming,
 * reconnecting and disconnecting are shown to owners and admins only, and each Server
 * Action checks the role again.
 */
export default async function AccountsPage({
  params,
  searchParams,
}: PageProps<"/w/[workspaceSlug]/accounts">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  const ctx = await requireWorkspacePermission(workspaceSlug, "accounts.read");
  const query = await searchParams;
  const canConnect = can(ctx.role, "accounts.connect");
  const canDisconnect = can(ctx.role, "accounts.disconnect");

  const [accounts, platforms, usage] = await Promise.all([
    listSocialAccounts(ctx.workspace.slug),
    listConnectablePlatforms(ctx.workspace.slug),
    canConnect ? getLimitUsage(ctx, "social_accounts") : Promise.resolve(null),
  ]);

  const limitReached = usage !== null && usage.limit !== null && usage.used >= usage.limit;
  const connectButton =
    canConnect && platforms.length > 0 ? (
      <ConnectAccountDialog workspaceSlug={ctx.workspace.slug} platforms={platforms} />
    ) : null;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Accounts"
        description={
          canConnect
            ? "Connect the social accounts this workspace publishes to, and keep their connections healthy."
            : "The social accounts this workspace publishes to. Owners and admins connect and disconnect accounts."
        }
        className="pb-0"
        actions={connectButton}
      />

      <ConnectResultNotice
        workspaceSlug={ctx.workspace.slug}
        connected={firstValue(query.connected)}
        error={firstValue(query.error)}
      />

      {usage && usage.limit !== null ? (
        <p
          role={limitReached ? "status" : undefined}
          className={
            limitReached
              ? "rounded-control border border-warning bg-warning-soft px-3 py-2 text-sm text-text"
              : "text-sm text-muted"
          }
        >
          {limitReached
            ? `This workspace uses all ${usage.limit} connected accounts of the ${usage.planName} plan. Disconnect an account or upgrade the plan to connect another one. Reconnecting an existing account still works.`
            : `${usage.used} of ${usage.limit} connected accounts used on the ${usage.planName} plan.`}
        </p>
      ) : null}

      {canConnect && platforms.length === 0 ? (
        <p className="rounded-control border border-border bg-surface-2 px-3 py-2 text-sm text-muted">
          No platform is enabled in this environment, so accounts cannot be connected yet.
        </p>
      ) : null}

      {accounts.length > 0 ? (
        <section aria-labelledby="connected-accounts-heading" className="flex flex-col gap-3">
          <h2 id="connected-accounts-heading" className="sr-only">
            Connected accounts
          </h2>
          <AccountsGrid
            workspaceSlug={ctx.workspace.slug}
            timezone={ctx.workspace.timezone}
            accounts={accounts}
            autoRenewPlatforms={listAutoRenewPlatforms()}
            canConnect={canConnect}
            canDisconnect={canDisconnect}
          />
        </section>
      ) : (
        <EmptyState
          icon={<Share2 />}
          title="No accounts connected yet"
          description={
            canConnect
              ? "Connect a Page, channel or profile to start scheduling posts for it."
              : "A workspace owner or admin can connect accounts. They will appear here."
          }
          action={
            canConnect && platforms.length > 0 ? (
              <ConnectAccountDialog
                workspaceSlug={ctx.workspace.slug}
                platforms={platforms}
                label="Connect your first account"
              />
            ) : undefined
          }
        />
      )}
    </div>
  );
}
