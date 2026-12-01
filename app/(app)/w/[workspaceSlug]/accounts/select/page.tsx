import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/shared/page-header";
import { getPlatform } from "@/config/platforms";
import { AccountSelectionForm } from "@/features/accounts/components/account-selection-form";
import { getPendingSelection } from "@/features/accounts/queries";
import { routes } from "@/lib/constants/routes";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Choose accounts" };

/**
 * Shown after a platform returned several Pages or channels. The list is read from the
 * encrypted pending record of this user and workspace; nothing is connected until the
 * person confirms. An expired or unknown record goes back to the accounts page.
 */
export default async function SelectAccountsPage({
  params,
  searchParams,
}: PageProps<"/w/[workspaceSlug]/accounts/select">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles that cannot connect accounts.
  const ctx = await requireWorkspacePermission(workspaceSlug, "accounts.connect");
  const { state } = await searchParams;
  const stateId = Array.isArray(state) ? state[0] : state;

  const pending = stateId ? await getPendingSelection(ctx.workspace.slug, stateId) : null;
  if (!pending) {
    redirect(routes.workspace(ctx.workspace.slug).accounts({ error: "selection_expired" }));
  }

  const platformName = getPlatform(pending.platform).displayName;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <PageHeader
        title={`Choose ${platformName} accounts`}
        description={`${platformName} returned more than one account for this login. Tick the ones to connect to ${ctx.workspace.name}. This list is kept for 10 minutes.`}
        className="pb-0"
      />
      <AccountSelectionForm
        workspaceSlug={ctx.workspace.slug}
        stateId={pending.stateId}
        platformName={platformName}
        accounts={pending.accounts}
      />
    </div>
  );
}
